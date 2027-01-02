import { createGunzip } from 'node:zlib';
import { pipeline, Readable } from 'node:stream';

export interface Ask {
  /** Whatever the caller calls this site. */
  id: string;
  own: string;
  rivals: string[];
}

export interface Place {
  host: string;
  /** Its place among all sites by how well connected it is; 1 is the best. */
  rank: number;
  /**
   * How many different sites it links to. A list of tools links to hundreds; a machine-made list to hundreds
   * of thousands.
   */
  gives: number;
  /** The rivals it links to. */
  rivals: string[];
  /**
   * Thousands link to it and the map sees it link to next to nobody: it hides its links, or never lets the
   * map's reader in.
   */
  quiet?: boolean;
}

export interface Answer {
  id: string;
  /** Sites that link to each host, own first. Null: the map has never met that host. */
  links: Record<string, number | null>;
  /**
   * Sites that link to a rival and not to you / to a rival and to you / only to you. You and they aren't
   * counted.
   */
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
  /** Places kept for each site. */
  most?: number;
  /** How many of the best-connected sites are known by name. */
  known?: number;
  fetcher?: typeof fetch;
  agent?: string;
  /** where the files are, when it isn't Common Crawl itself */
  from?: string;
  signal?: AbortSignal;
  /** the wait after the line drops, longer each time in a row */
  pauseMs?: number;
  progress?: (what: string, share: number) => void;
}

/** "www.shop.example.co.uk" reads backwards on the map: "uk.co.example.shop". */
export const backwards = (host: string): string => host.toLowerCase().split('.').reverse().join('.');

// a long file over a shaky line

/**
 * The bytes of a file, picked up where they stopped when the line drops. A file that changed halfway is an
 * error.
 */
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
      // "Not there" and "not for you" stay so: asking again only bothers them. "Too many" and their own
      // trouble pass.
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

/** The unpacked bytes. A file cut short on purpose (`upTo`) ends where its last whole piece does. */
export async function* unpacked(url: string, o: Options, upTo = Infinity): AsyncGenerator<Uint8Array> {
  // pipeline, not pipe: pipe keeps a failed download to itself, and the reading would wait forever.
  const gz = pipeline(Readable.from(bytesOf(url, o, upTo)), createGunzip({ chunkSize: 1 << 20 }), () => {});
  try {
    for await (const piece of gz) yield piece as Uint8Array;
  } catch (e) {
    if (upTo === Infinity || (e as { code?: string }).code !== 'Z_BUF_ERROR') throw e;
  }
}

// the sites known by name

const TAB = 9;
const LINE = 10;

/** Names in one block of memory, found again by their bytes: millions of names, without millions of strings. */
class Names {
  private bytes: Uint8Array;
  private starts: Uint32Array;
  private slots: Int32Array;
  private mask: number;
  count = 0;

  constructor(most: number) {
    this.bytes = new Uint8Array(most * 20 + 1024);
    this.starts = new Uint32Array(most + 1);
    this.slots = new Int32Array(2 ** Math.ceil(Math.log2(most * 1.6 + 16))).fill(-1);
    this.mask = this.slots.length - 1;
  }

  /** Where this name is, or would go. */
  private slot(b: Uint8Array, from: number, to: number): number {
    let h = 0x811c9dc5;
    for (let i = from; i < to; i++) h = Math.imul(h ^ b[i]!, 0x01000193);
    h ^= h >>> 15;
    for (let s = h & this.mask; ; s = (s + 1) & this.mask) {
      const n = this.slots[s]!;
      if (n < 0) return s;
      const start = this.starts[n]!;
      if (this.starts[n + 1]! - start !== to - from) continue;
      let i = 0;
      while (from + i < to && this.bytes[start + i] === b[from + i]) i++;
      if (from + i === to) return s;
    }
  }

  find(b: Uint8Array, from: number, to: number): number {
    return this.slots[this.slot(b, from, to)]!;
  }

  add(b: Uint8Array, from: number, to: number): number {
    const s = this.slot(b, from, to);
    if (this.slots[s]! >= 0) return this.slots[s]!;
    if (this.count + 1 >= this.starts.length) throw new Error('more names than were asked for');
    const start = this.starts[this.count]!;
    if (start + to - from > this.bytes.length) {
      const bigger = new Uint8Array(Math.ceil((start + to - from) * 1.25));
      bigger.set(this.bytes);
      this.bytes = bigger;
    }
    this.bytes.set(b.subarray(from, to), start);
    this.starts[this.count + 1] = start + to - from;
    this.slots[s] = this.count;
    return this.count++;
  }

  name(n: number): string {
    return backwards(new TextDecoder().decode(this.bytes.subarray(this.starts[n], this.starts[n + 1])));
  }
}

/** Whole lines, a block at a time. */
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

// one reading

/**
 * Links to more sites than this and it is a machine's list or a giant like Google, not a place that chose
 * somebody.
 */
export const TOO_MANY = 100_000;

/**
 * How likely a website is to link to a product too, when it links to others of its kind already. It holds on
 * markets it was not shown: where it says 10.8 in a hundred it was 10.8, where it says 20.9 it was 20.0. What
 * counts, in that order: how many rivals it links to, how small they are (a link to a giant says nothing),
 * how many websites it links to at all, and how many links the product has.
 */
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

/** One of the three files of a map. */
export const fileOf = (map: string, what: 'vertices' | 'ranks' | 'edges', o: Pick<Options, 'from'>): string =>
  `${o.from ?? DATA}/${map}/domain/${map}-domain-${what}.txt.gz`;

/** The newest map there is. */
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

export async function readLinkMap(map: string, asks: Ask[], o: Options = {}): Promise<Reading> {
  const most = o.most ?? 200;
  const known = o.known ?? 5_000_000;
  const file = (what: string) => `${o.from ?? DATA}/${map}/domain/${map}-domain-${what}.txt.gz`;
  const say = o.progress ?? (() => {});

  // Every host anybody asks about, once.
  const hosts = [...new Set(asks.flatMap((a) => [a.own, ...a.rivals]))];
  const names = new Names(known + hosts.length + 1);

  // 1. The best-connected sites, in order. About 20 packed bytes a line, so the end of the file is never fetched.
  let row = 0;
  for await (const b of lines(
    unpacked(file('ranks'), o, known === Infinity ? Infinity : Math.max(200_000, known * 26)),
  )) {
    for (let i = 0; i < b.length && row < known; i++) {
      const start = i;
      let tabs = 0;
      let from = 0;
      let to = 0;
      for (; b[i] !== LINE; i++) {
        if (b[i] !== TAB) continue;
        tabs++;
        if (tabs === 4) from = i + 1;
        if (tabs === 5) to = i;
      }
      if (b[start] === 35 || !to) continue;
      names.add(b, from, to);
      row++;
    }
    if (row >= known) break;
  }
  const ranked = names.count;
  if (!ranked) throw new Error('the list of the best-connected sites came empty');
  say('ranks', 1);

  // 2. Their numbers, and the numbers of the hosts asked about.
  const enc = new TextEncoder();
  const wantedAt = new Map<number, number>();
  hosts.forEach((h, w) => {
    const b = enc.encode(backwards(h));
    wantedAt.set(names.add(b, 0, b.length), w);
  });
  const ids = new Uint32Array(names.count);
  const who = new Uint32Array(names.count);
  const wantedId = new Map<number, number>();
  let met = 0;
  let sites = 0;
  for await (const b of lines(unpacked(file('vertices'), o))) {
    for (let i = 0; i < b.length; i++) {
      let id = 0;
      for (; b[i] !== TAB; i++) id = id * 10 + b[i]! - 48;
      const from = ++i;
      while (b[i] !== TAB && b[i] !== LINE) i++;
      const n = names.find(b, from, i);
      while (b[i] !== LINE) i++;
      sites++;
      if (n < 0) continue;
      const w = wantedAt.get(n);
      if (w !== undefined) wantedId.set(id, w);
      if (n < ranked) {
        ids[met] = id;
        who[met++] = n;
      }
    }
  }
  if (met < ranked * 0.9)
    throw new Error(
      `only ${met} of ${ranked} well-connected sites were found by name: the files don't belong together`,
    );
  say('vertices', 1);

  // 3. Every link. `isWanted` answers most of them with one look.
  const isWanted = new Uint8Array(Math.ceil((sites + 1) / 8) + 1);
  for (const id of wantedId.keys()) isWanted[id >> 3]! |= 1 << (id & 7);
  const askedBy: Array<Array<{ a: number; own: boolean }>> = hosts.map(() => []);
  const at = new Map(hosts.map((h, w) => [h, w]));
  asks.forEach((a, n) => {
    askedBy[at.get(a.own)!]!.push({ a: n, own: true });
    for (const r of new Set(a.rivals)) if (r !== a.own) askedBy[at.get(r)!]!.push({ a: n, own: false });
  });
  const linked = new Uint32Array(hosts.length);
  type Kept = { n: number; gives: number; to: number[] };
  const tally = asks.map(() => ({ theirs: 0, both: 0, yours: 0, kept: [] as Kept[] }));
  // What a rival gets is only known at the end. Halfway, what it got so far puts the same list in the same
  // order.
  const best = (list: Kept[], keep: number): Kept[] => {
    const at = new Map(
      list.map((k) => [
        k,
        chance(
          { rank: k.n + 1, gives: k.gives },
          k.to.map((w) => linked[w]!),
        ),
      ]),
    );
    return list.sort((x, y) => at.get(y)! - at.get(x)! || x.n - y.n).slice(0, keep);
  };

  let given = 0;
  let p = 0;
  let hits: number[] = [];
  /** One site's links have all passed by. */
  const settle = (from: number, gives: number) => {
    while (p < met && ids[p]! < from) p++;
    const n = p < met && ids[p] === from ? who[p]! : -1;
    const seen = new Map<number, { own: boolean; to: number[] }>();
    for (const w of hits) {
      linked[w]!++;
      for (const { a, own } of askedBy[w]!) {
        const s = seen.get(a) ?? { own: false, to: [] };
        if (own) s.own = true;
        else s.to.push(w);
        seen.set(a, s);
      }
    }
    const self = wantedId.has(from) ? hosts[wantedId.get(from)!]! : '';
    for (const [a, s] of seen) {
      // You and your rivals aren't places. For somebody else they may well be.
      if (self && (asks[a]!.own === self || asks[a]!.rivals.includes(self))) continue;
      const t = tally[a]!;
      if (!s.to.length) t.yours++;
      else if (s.own) t.both++;
      else {
        t.theirs++;
        if (n < 0 || gives > TOO_MANY) continue;
        t.kept.push({ n, gives, to: s.to });
        if (t.kept.length >= most * 8) t.kept = best(t.kept, most * 4);
      }
    }
    hits = [];
  };

  let from = -1;
  let num = 0;
  let source = 0;
  let gives = 0;
  let bytes = 0;
  for await (const b of unpacked(file('edges'), o)) {
    for (let i = 0; i < b.length; i++) {
      const c = b[i]!;
      if (c >= 48) num = num * 10 + c - 48;
      else if (c === TAB) {
        source = num;
        num = 0;
      } else if (c === LINE) {
        if (source !== from) {
          if (hits.length) settle(from, gives);
          if (source < from) throw new Error('the links are not in order, so nobody can be counted');
          from = source;
          gives = 0;
        }
        gives++;
        given++;
        if (isWanted[num >> 3]! & (1 << (num & 7))) hits.push(wantedId.get(num)!);
        num = 0;
      }
    }
    if ((bytes += b.length) > 5e8) {
      bytes = 0;
      say('edges', given);
    }
  }
  if (hits.length) settle(from, gives);

  const onMap = new Set(wantedId.values());
  return {
    map,
    sites,
    given,
    answers: asks.map((a, n) => {
      const t = tally[n]!;
      const count = (h: string) => (onMap.has(at.get(h)!) ? linked[at.get(h)!]! : null);
      return {
        id: a.id,
        links: Object.fromEntries([a.own, ...a.rivals].map((h) => [h, count(h)])),
        theirs: t.theirs,
        both: t.both,
        yours: t.yours,
        places: best(t.kept, most).map((k) => ({
          host: names.name(k.n),
          rank: k.n + 1,
          gives: k.gives,
          rivals: k.to.map((w) => hosts[w]!),
        })),
      };
    }),
  };
}
