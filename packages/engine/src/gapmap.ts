import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { orElse } from './fellback';
import { canBeNamed, customerKey, pageKey, rootsOf } from './gapwords';
import type { Suggester } from './suggest';

export interface WebMap {
  crawl: string;
  read: number;
  pages: number;
  bits: number;
  start: Uint32Array;
  block: (b: number) => Uint8Array;
}

export const STEPS = [3, 4, 5, 6, 7, 8, 10, 13, 17, 25, 40, 70, 120, 250, 600, 1500] as const;
export const stepOf = (n: number): number => {
  let i = STEPS.length - 1;
  while (i > 0 && STEPS[i]! > n) i--;
  return i;
};
export const LEAST = STEPS[0];

const MAGIC = 'RTMAP2\n';
const BLOCK = 256;
export const placeOf = (key: string, bits: number): number =>
  Math.floor(createHash('md5').update(key).digest().readUIntBE(0, 6) / 2 ** (48 - bits));
const blocksIn = (pages: number): number => Math.max(1, 2 ** Math.round(Math.log2(pages / BLOCK)));

export function writeMap(m: {
  crawl: string;
  read: number;
  bits: number;
  places: ArrayLike<number>;
  steps: ArrayLike<number>;
}): Uint8Array {
  const pages = m.places.length;
  const blocks = blocksIn(pages);
  const wide = 2 ** m.bits / blocks;
  const head = new TextEncoder().encode(
    `${MAGIC}${JSON.stringify({ crawl: m.crawl, read: m.read, pages, bits: m.bits })}\n`,
  );
  const start = new Uint32Array(blocks + 1);
  let body = new Uint8Array(pages * 3 + 16);
  let at = 0;
  let k = 0;
  for (let b = 0; b < blocks; b++) {
    start[b] = at;
    let last = b * wide;
    for (; k < pages && m.places[k]! < (b + 1) * wide; k++) {
      let x = (m.places[k]! - last) * 16 + m.steps[k]!;
      last = m.places[k]!;
      if (at + 8 > body.length) body = grown(body);
      for (; x > 127; x = Math.floor(x / 128)) body[at++] = x % 128 | 128;
      body[at++] = x;
    }
  }
  start[blocks] = at;
  const long = new Uint8Array(blocks * 2);
  for (let b = 0; b < blocks; b++) new DataView(long.buffer).setUint16(b * 2, start[b + 1]! - start[b]!, true);
  const out = new Uint8Array(head.length + long.length + at);
  out.set(head);
  out.set(long, head.length);
  out.set(body.subarray(0, at), head.length + long.length);
  return out;
}
const grown = (b: Uint8Array): Uint8Array<ArrayBuffer> => {
  const more = new Uint8Array(b.length * 2);
  more.set(b);
  return more;
};

function headOf(file: Uint8Array): { head: Pick<WebMap, 'crawl' | 'read' | 'pages' | 'bits'>; at: number } {
  const text = new TextDecoder();
  if (text.decode(file.subarray(0, MAGIC.length)) !== MAGIC) throw new Error('This is not a map.');
  const end = file.indexOf(10, MAGIC.length);
  return {
    head: JSON.parse(text.decode(file.subarray(MAGIC.length, end))) as Pick<
      WebMap,
      'crawl' | 'read' | 'pages' | 'bits'
    >,
    at: end + 1,
  };
}
function startsOf(long: Uint8Array): Uint32Array {
  const start = new Uint32Array(long.length / 2 + 1);
  for (let b = 0; b + 1 < start.length; b++) start[b + 1] = start[b]! + long[b * 2]! + long[b * 2 + 1]! * 256;
  return start;
}
const whole = (start: Uint32Array, bytes: number) => {
  if (start.at(-1) !== bytes) throw new Error('The map is cut off. Fetch it again.');
};

export function readMap(file: Uint8Array): WebMap {
  const { head, at } = headOf(file);
  const body = at + blocksIn(head.pages) * 2;
  if (file.length < body) throw new Error('The map is cut off. Fetch it again.');
  const start = startsOf(file.subarray(at, body));
  whole(start, file.length - body);
  return { ...head, start, block: (b) => file.subarray(body + start[b]!, body + start[b + 1]!) };
}

export function openMap(path: string): WebMap & { close: () => void } {
  const fd = openSync(path, 'r');
  try {
    const part = (from: number, long: number): Uint8Array => {
      const b = new Uint8Array(long);
      let got = 0;
      while (got < long) {
        const n = readSync(fd, b, got, long - got, from + got);
        if (!n) throw new Error('The map is cut off. Fetch it again.');
        got += n;
      }
      return b;
    };
    const size = statSync(path).size;
    const { head, at } = headOf(part(0, Math.min(size, 512)));
    const body = at + blocksIn(head.pages) * 2;
    const start = startsOf(part(at, body - at));
    whole(start, size - body);
    return {
      ...head,
      start,
      block: (b) => part(body + start[b]!, start[b + 1]! - start[b]!),
      close: () => closeSync(fd),
    };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

function find(m: WebMap, key: string): number | null {
  const place = placeOf(key, m.bits);
  const wide = 2 ** m.bits / (m.start.length - 1);
  const b = Math.floor(place / wide);
  const block = m.block(b);
  let last = b * wide;
  for (let p = 0; p < block.length; ) {
    let x = 0;
    for (let by = 1; ; by *= 128) {
      const v = block[p++]!;
      x += (v & 127) * by;
      if (v < 128) break;
    }
    last += Math.floor(x / 16);
    if (last === place) return STEPS[x % 16]!;
    if (last > place) return null;
  }
  return null;
}

export const wordKey = (root: string): string => `=${root}`;

export function websitesWith(m: WebMap, search: string): number | null {
  const roots = rootsOf(search);
  const key = pageKey(search);
  if (!key.length || key.length > (/ for /i.test(search) ? 5 : 4)) return null;
  const n = find(m, key.join(' '));
  if (n !== null) return n;
  return roots.every((r) => r === 'app' || find(m, wordKey(r)) !== null) ? 0 : null;
}

export const saidCount = (n: number | null): string =>
  n === null ? '?' : n === 0 ? `0–${LEAST - 1}` : n < 8 ? String(n) : `${n.toLocaleString('en-US')}+`;

export interface Typed {
  search: string;
  often: Often;
}
export type Often = 0 | 1 | 2 | 3 | null;
const JOINS = ['with', 'without', 'that'];
export const questionsFor = (thing: string): string[] =>
  ['', ...'abcdefghijklmnopqrstuvwxyz']
    .map((l) => `${thing} for ${l}`.trimEnd())
    .concat(JOINS.map((j) => `${thing} ${j}`));

export function stepsOf(search: string): Array<{ ask: string; often: 1 | 2 | 3 }> {
  const s = search.toLowerCase().replace(/\s+/g, ' ').trim();
  const cut = / for (?=[^ ])(?!.* for )/.exec(s)?.index;
  const at = cut === undefined ? s.lastIndexOf(' ') : cut + 4;
  if (at < 1) return [{ ask: s, often: 1 }];
  return [
    { ask: s.slice(0, at), often: 3 },
    { ask: s.slice(0, at + 2), often: 2 },
    { ask: s, often: 1 },
  ];
}

export function whatIsTyped(thing: string, answers: ReadonlyMap<string, string[]>): Typed[] {
  const own = pageKey(thing).join(' ');
  const seen = new Map<string, { search: string; often: 1 | 2 | 3; first: boolean; at: number }>();
  for (const q of questionsFor(thing)) {
    const typed = q === `${thing} for` ? 3 : 2;
    const joined = q.slice(thing.length + 1).split(' ')[0]!;
    let first = true;
    for (const said of answers.get(q) ?? []) {
      const search = said
        .toLowerCase()
        .replace(/[^\p{L}\p{N}'’&+#-]+/gu, ' ')
        .trim();
      const key = pageKey(search).join(' ');
      if (!key || key === own || !startsWith(search, thing) || !worthAPage(search)) continue;
      const asked = search.split(' ').includes(joined);
      const had = seen.get(key);
      if (!had) seen.set(key, { search, often: asked ? typed : 1, first: first && asked, at: seen.size });
      else if (asked && search.length < had.search.length) had.search = search;
      if (asked) first = false;
    }
  }
  return [...seen.values()]
    .sort((a, b) => b.often - a.often || Number(b.first) - Number(a.first) || a.at - b.at)
    .map(({ search, often }) => ({ search, often }));
}

function startsWith(search: string, thing: string): boolean {
  const does = (w: string) => /(?:er|or)s?$/.test(w);
  const words = search.split(' ');
  while (words.length && !rootsOf(words[0]!).length) words.shift();
  return thing
    .toLowerCase()
    .split(/\s+/)
    .every((t, i) => {
      const w = words[i] ?? '';
      return w === t || (does(w) === does(t) && rootsOf(w).join() === rootsOf(t).join());
    });
}

const ASIDE = new Set(
  'reddit quora youtube facebook tiktok amazon download downloads crack cracked apk mod sale near nearby me pdf wiki wikipedia meaning definition login price prices cost review reviews'.split(
    ' ',
  ),
);
const DEVICE = new Set(
  rootsOf(
    'iphone ipad ios android windows mac macbook macos laptop pc desktop computer phone tablet mobile chromebook linux apple samsung galaxy watch',
  ),
);
function worthAPage(search: string): boolean {
  if (search.split(' ').some((w) => ASIDE.has(w))) return false;
  const who = / for (.+)$/.exec(search)?.[1];
  if (who === undefined) return true;
  const roots = rootsOf(who);
  return !roots.every((r) => DEVICE.has(r)) && canBeNamed(customerKey(roots) || roots.join(' '));
}

export const isTyped = (search: string, finished: string[]): boolean => {
  const key = pageKey(search).join(' ');
  return Boolean(key) && finished.some((f) => pageKey(f).join(' ') === key);
};

type Step = (question: string, at: number, of: number) => void;
export async function askTyped(thing: string, suggest: Suggester, step: Step = () => {}): Promise<Typed[] | null> {
  const got = new Map<string, string[]>();
  const all = questionsFor(thing);
  for (const [i, q] of all.entries()) {
    step(q, i + 1, all.length);
    const list = await suggest(q, 'google').catch(orElse(null, '[gaps] asking Google’s box', q));
    if (list) got.set(q, list);
  }
  return got.size < all.length / 2 ? null : whatIsTyped(thing, got);
}

export async function checkTyped(
  searches: string[],
  suggest: Suggester,
  step: Step = () => {},
): Promise<Typed[] | null> {
  const out: Typed[] = [];
  for (const [i, search] of searches.entries()) {
    step(search, i + 1, searches.length);
    let often: Often = 0;
    for (const s of stepsOf(search)) {
      const got = await suggest(s.ask, 'google').catch(orElse(null, '[gaps] asking Google’s box', s.ask));
      if (got && isTyped(search, got)) {
        often = s.often;
        break;
      }
      if (!got) often = null;
    }
    out.push({ search, often });
  }
  return out.filter((t) => t.often === null).length > out.length / 2 ? null : out;
}

export const FEW = 10;

export interface Gap extends Typed {
  sites: number | null;
  also?: string[];
}
export interface Gaps {
  open: Gap[];
  crowded: Gap[];
  unknown: Gap[];
  untyped: Gap[];
}

export function gapsOf(m: WebMap, typed: Typed[], opts: { has?: string[]; fold?: boolean } = {}): Gaps {
  const has = opts.has ?? [];
  const mine = new Set(has.map((h) => customerKey(rootsOf(h))).filter(Boolean));
  const all = typed
    .filter((t) => !mine.has(customerKey(rootsOf(/ for (.+)$/.exec(t.search)?.[1] ?? ''))))
    .map((t): Gap => ({ ...t, sites: websitesWith(m, t.search) }));
  const said = all.filter((g) => g.often !== 0);
  const often = (g: Gap) => g.often ?? 0;
  const open = said
    .filter((g) => g.sites !== null && g.sites < FEW)
    .sort((a, b) => often(b) - often(a) || Number(b.sites! > 0) - Number(a.sites! > 0));
  return {
    open: opts.fold ? folded(open) : open,
    crowded: said
      .filter((g) => g.sites !== null && g.sites >= FEW)
      .sort((a, b) => often(b) - often(a) || a.sites! - b.sites!),
    unknown: said.filter((g) => g.sites === null),
    untyped: all.filter((g) => g.often === 0),
  };
}

function folded(list: Gap[]): Gap[] {
  const out: Array<{ g: Gap; key: string[] }> = [];
  const wide = new Map(list.map((g) => [g, pageKey(g.search)] as const));
  const tops = [...wide].sort((a, b) => a[1].length - b[1].length);
  for (const [g, key] of tops) {
    const under = out.find((o) => o.key.every((w) => key.includes(w)));
    if (under) (under.g.also ??= []).push(g.search);
    else out.push({ g, key });
  }
  const kept = new Set(out.map((o) => o.g));
  return list.filter((g) => kept.has(g));
}

export function customerIn(url: string): string | null {
  const path = decodeURIComponent(URL.canParse(url) ? new URL(url).pathname : url).toLowerCase();
  const said =
    /(?:^|[-_/])for[-_/]([a-z0-9-]+?)\/?$/.exec(path)?.[1] ??
    /\/(?:industries|industry|solutions|use-cases|who-its-for)\/([a-z0-9-]+?)\/?$/.exec(path)?.[1];
  return said ? said.replace(/-/g, ' ') : null;
}

export const LATEST_MAP = {
  file: 'web-2026-12.map',
  url: 'https://github.com/ranktape/seo-brain/releases/download/map-2026-12/web-2026-12.map',
  bytes: 24_018_866,
  sha256: '8a092c2e84acc88fd7ced3b049bd1b0c06ed2c8d8f6bd890e2310fe75a0fbbc4',
};
