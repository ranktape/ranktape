import { createGunzip } from 'node:zlib';
import { pipeline, Readable } from 'node:stream';

export interface Ask {
  id: string;
  own: string;
  rivals: string[];
}

export interface Place {
  host: string;
  rank: number;
  gives: number;
  rivals: string[];
  quiet?: boolean;
}

export interface Answer {
  id: string;
  links: Record<string, number | null>;
  theirs: number;
  both: number;
  yours: number;
  places: Place[];
}

export interface Reading {
  map: string;
  sites: number;
  given: number;
  answers: Answer[];
}

export interface Options {
  most?: number;
  known?: number;
  fetcher?: typeof fetch;
  agent?: string;
  from?: string;
  signal?: AbortSignal;
  pauseMs?: number;
  progress?: (what: string, share: number) => void;
}

export const backwards = (host: string): string => host.toLowerCase().split('.').reverse().join('.');

export async function* bytesOf(url: string, o: Options, upTo = Infinity): AsyncGenerator<Uint8Array> {
  const get = o.fetcher ?? fetch;
  let at = 0;
  let size = Infinity;
  let tag = '';
  let falls = 0;
  while (at < Math.min(size, upTo)) {
    const from = at;
    try {
      const last = upTo === Infinity ? '' : String(upTo - 1);
      const r = await get(url, {
        headers: {
          range: `bytes=${at}-${last}`,
          'accept-encoding': 'identity',
          ...(o.agent ? { 'user-agent': o.agent } : {}),
        },
        signal: o.signal,
      });
      if (r.status !== 206 && !(r.status === 200 && at === 0))
        throw Object.assign(new Error(`${url} answered ${r.status}`), {
          final: r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429,
        });
      const now = r.headers.get('etag') ?? '';
      if (tag && now !== tag) throw Object.assign(new Error(`${url} changed while it was read`), { final: true });
      tag = now;
      size = Number(r.headers.get('content-range')?.split('/')[1] ?? r.headers.get('content-length')) || Infinity;
      if (!r.body) throw new Error(`${url} sent nothing`);
      for await (const piece of r.body as unknown as AsyncIterable<Uint8Array>) {
        at += piece.length;
        yield piece;
      }
      if (size === Infinity) return;
    } catch (e) {
      if (o.signal?.aborted || (e as { final?: boolean }).final) throw e;
      falls = at > from ? 1 : falls + 1;
      if (falls > 5) throw e;
      console.warn(
        `[linkmap] ${url} stopped at ${Math.round(at / 1e6)} MB, going on from there: ${(e as Error).message}`,
      );
      await Bun.sleep((o.pauseMs ?? 2_000) * falls);
    }
  }
}

export async function* unpacked(url: string, o: Options, upTo = Infinity): AsyncGenerator<Uint8Array> {
  const gz = pipeline(Readable.from(bytesOf(url, o, upTo)), createGunzip({ chunkSize: 1 << 20 }), () => {});
  try {
    for await (const piece of gz) yield piece as Uint8Array;
  } catch (e) {
    if (upTo === Infinity || (e as { code?: string }).code !== 'Z_BUF_ERROR') throw e;
  }
}

const LINE = 10;

export async function* lines(from: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let left = new Uint8Array(0);
  for await (const piece of from) {
    const end = piece.lastIndexOf(LINE);
    if (end < 0) {
      left = Buffer.concat([left, piece]);
      continue;
    }
    yield left.length ? Buffer.concat([left, piece.subarray(0, end + 1)]) : piece.subarray(0, end + 1);
    left = piece.slice(end + 1);
  }
  if (left.length) yield Buffer.concat([left, Uint8Array.of(LINE)]);
}

export const TOO_MANY = 100_000;

export function chance(p: { rank: number; gives: number }, getsEach: number[], has = 20): number {
  if (!getsEach.length) return 0;
  const near = getsEach.reduce((a, gets) => a + Math.sqrt(1_000 / Math.max(1, gets)), 0);
  const z =
    -12.709 +
    1.019 * Math.log(getsEach.length) +
    1.135 * Math.log(near) +
    0.355 * Math.log(Math.max(1, p.gives)) +
    0.087 * Math.log(Math.max(1, p.rank)) +
    0.909 * Math.log(Math.min(1_500, Math.max(20, has)));
  return 1 / (1 + Math.exp(-z));
}

const GRAPHS = 'https://index.commoncrawl.org/graphinfo.json';
const DATA = 'https://data.commoncrawl.org/projects/hyperlinkgraph';

export const fileOf = (map: string, what: 'vertices' | 'ranks' | 'edges', o: Pick<Options, 'from'>): string =>
  `${o.from ?? DATA}/${map}/domain/${map}-domain-${what}.txt.gz`;

export async function newestMap(o: Options = {}): Promise<{ id: string; sites: number; links: number }> {
  const r = await (o.fetcher ?? fetch)(GRAPHS, {
    headers: o.agent ? { 'user-agent': o.agent } : {},
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`the list of link maps answered ${r.status}`);
  const list = (await r.json()) as Array<{ id?: unknown; stats?: { domain?: { nodes?: number; arcs?: number } } }>;
  const first = list.find(
    (g) => typeof g.id === 'string' && /^cc-main-[a-z0-9-]+$/.test(g.id) && g.stats?.domain?.nodes,
  );
  if (!first) throw new Error('the list of link maps has none we can read');
  return { id: first.id as string, sites: first.stats!.domain!.nodes!, links: first.stats!.domain!.arcs ?? 0 };
}
