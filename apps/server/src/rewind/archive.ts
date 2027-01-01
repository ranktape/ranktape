import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { USER_AGENT } from '../growth/safe-fetch';
import { gently } from '../lib/gently';
import type { Block } from './catalogue';
import { readFront, type Front } from './front';
import { pageOf, type Page } from './kinds';

const HOME = 'https://data.commoncrawl.org';
const RUSH = 60;
const A_SECOND = 4;
const AT_ONCE = 6;
const REST_MS = 60_000;

const gunzipped = promisify(gunzip);
const unzip = (b: Uint8Array) => gunzipped(b, { maxOutputLength: 32e6 });

export class ArchiveBusy extends Error {
  constructor(public again: number) {
    super('The library of old copies asked us to wait a moment. Try again in a minute.');
  }
}

let turns = RUSH;
let filled = Date.now();
let resting = 0;
let out = 0;
const line: Array<() => void> = [];

function left(now: number): number {
  turns = Math.min(RUSH, turns + (Math.max(0, now - filled) / 1000) * A_SECOND);
  filled = now;
  return turns;
}

async function turn(signal?: AbortSignal): Promise<void> {
  for (;;) {
    signal?.throwIfAborted();
    const now = Date.now();
    if (resting > now) throw new ArchiveBusy(resting - now);
    if (out < AT_ONCE && left(now) >= 1) {
      turns--;
      out++;
      return;
    }
    await new Promise<void>((go) => {
      const t = setTimeout(go, out < AT_ONCE ? Math.max(20, ((1 - turns) / A_SECOND) * 1000) : 1_000);
      line.push(() => {
        clearTimeout(t);
        go();
      });
    });
  }
}
function done(): void {
  out--;
  line.shift()?.();
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
let ask: Fetcher = (url, init) => fetch(url, init);

export function archiveForTests(f: Fetcher | null): void {
  ask = f ?? ((url, init) => fetch(url, init));
  turns = RUSH;
  filled = Date.now();
  resting = 0;
}

async function read(path: string, from: number, long: number, signal?: AbortSignal): Promise<Uint8Array> {
  for (let n = 0; ; n++) {
    await turn(signal);
    let why: string;
    try {
      const r = await ask(`${HOME}/${path}`, {
        headers: { 'User-Agent': USER_AGENT, Range: `bytes=${from}-${from + long - 1}` },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      });
      if (r.status === 206) return new Uint8Array(await r.arrayBuffer());
      await r.body?.cancel();
      if (r.status === 403 || r.status === 429 || r.status === 503) {
        resting = Date.now() + REST_MS;
        console.warn(`[rewind] the archive said ${r.status}: nobody asks it anything for a minute`);
        throw new ArchiveBusy(REST_MS);
      }
      why = `it answered ${r.status}`;
    } catch (e) {
      if (e instanceof ArchiveBusy || signal?.aborted) throw e;
      why = (e as Error).message;
    } finally {
      done();
    }
    if (n >= 2) throw new Error(`the archive could not be read: ${why}`);
    await Bun.sleep(400 * 2 ** n);
  }
}

export const turned = (site: string): string => site.toLowerCase().split('.').reverse().join(',');
export const span = (site: string): [string, string] => [`${turned(site)})`, `${turned(site)}-`];

export interface Kept {
  file: string;
  from: number;
  long: number;
}
export interface Found {
  pages: Page[];
  home: (Kept & { at: string }) | null;
}

export async function pagesIn(copy: string, blocks: Block[], site: string, signal?: AbortSignal): Promise<Found> {
  const me = turned(site);
  const pages = new Map<string, Page>();
  let home: Found['home'] = null;
  const packs = await Promise.all(
    blocks.map((b) => read(`cc-index/collections/${copy}/indexes/${b.file}`, b.from, b.long, signal)),
  );
  for (const pack of packs) {
    const text = await unzip(pack);
    let i = text.indexOf(`\n${me}`);
    i = text.subarray(0, me.length).toString('latin1') === me ? 0 : i < 0 ? -1 : i + 1;
    while (i >= 0 && i < text.length) {
      const end = text.indexOf(10, i);
      const l = text.subarray(i, end < 0 ? text.length : end).toString('utf8');
      i = end < 0 ? -1 : end + 1;
      if (!l.startsWith(me)) break;
      if (l[me.length] !== ')' && l[me.length] !== ',') continue;
      const cut = l.indexOf(' {');
      const j = JSON.parse(l.slice(cut + 1)) as {
        url: string;
        status: string;
        mime?: string;
        'mime-detected'?: string;
        filename: string;
        offset: string;
        length: string;
      };
      if (j.status !== '200' || !/html/.test(j['mime-detected'] ?? j.mime ?? '')) continue;
      const p = pageOf(j.url, site);
      if (!p) continue;
      const key = `${p.door}:${p.path.toLowerCase()}`;
      if (!pages.has(key)) pages.set(key, p);
      if (key === ':' && !home)
        home = { file: j.filename, from: Number(j.offset), long: Number(j.length), at: l.slice(cut - 14, cut) };
    }
  }
  return { pages: [...pages.values()], home };
}

async function homePage(k: Kept, signal?: AbortSignal): Promise<string> {
  const raw = Buffer.from(await unzip(await read(k.file, k.from, k.long, signal)));
  const one = raw.indexOf('\r\n\r\n');
  const two = raw.indexOf('\r\n\r\n', one + 4);
  return raw.subarray(two + 4, two + 4 + 2_000_000).toString('utf8');
}
export const frontPage = async (k: Kept, site: string, signal?: AbortSignal): Promise<Front> =>
  gently(readFront(await homePage(k, signal), site));
