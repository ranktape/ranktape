import { breath } from './http';
import type { PageFacts } from './types';

export interface MadeInput {
  url: string;
  title: string;
  text: string;
}

export interface MadePage {
  url: string;
  title: string;
  swap: string;
}

export interface MadeGroup {
  shared: string;
  same: number;
  pages: MadePage[];
}

export interface MadeReport {
  read: number;
  thin: number;
  groups: MadeGroup[];
  copies: number;
  verdict: 'fine' | 'look' | 'mass' | 'too few';
}

const RUN = 4;
const ALIKE = 0.75;
const LEAST_WORDS = 40;
const LEAST_PAGES = 3;
const MOST_PAGES = 2_000;
const MOST_WORDS = 3_000;
const MOST_LOOKS = 200_000;

const wordsOf = (s: string): string[] =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? [];

const SMALL = new Set(
  'the and for with from your you our are not can how what why who when where all any one two best top free get buy near this that into over'.split(
    ' ',
  ),
);

function nameWords(pages: MadeInput[]): Array<Set<string>> {
  const named = pages.map(
    (p) => new Set(wordsOf(`${p.title} ${slug(p.url)}`).filter((w) => w.length > 2 && !SMALL.has(w))),
  );
  const on = new Map<string, number>();
  for (const n of named) for (const w of n) on.set(w, (on.get(w) ?? 0) + 1);
  return named.map((n) => new Set([...n].filter((w) => on.get(w)! <= Math.max(1, pages.length * 0.2))));
}

function withGaps(words: string[], names: Set<string>): string[] {
  const out: string[] = [];
  for (const w of words) {
    const gap = names.has(w);
    if (!gap) out.push(w);
    else if (out.at(-1) !== '_') out.push('_');
  }
  return out;
}

function hash(words: string[], from: number): number {
  let h = 0x811c9dc5;
  for (let i = from; i < from + RUN; i++) {
    const w = words[i]!;
    for (let k = 0; k < w.length; k++) h = Math.imul(h ^ w.charCodeAt(k), 0x01000193);
    h = Math.imul(h ^ 32, 0x01000193);
  }
  return h >>> 0;
}

type Runs = Uint32Array;

function runsOf(words: string[]): Runs {
  const all = new Uint32Array(Math.max(0, words.length - RUN + 1));
  for (let i = 0; i < all.length; i++) all[i] = hash(words, i);
  all.sort();
  let n = 0;
  for (let i = 0; i < all.length; i++) if (!i || all[i] !== all[i - 1]) all[n++] = all[i]!;
  return all.slice(0, n);
}

function overlap(a: Runs, b: Runs): number {
  let i = 0;
  let k = 0;
  let both = 0;
  while (i < a.length && k < b.length) {
    const d = a[i]! - b[k]!;
    if (!d) both++;
    if (d <= 0) i++;
    if (d >= 0) k++;
  }
  return both / (a.length + b.length - both || 1);
}

function gapIn(titles: string[]): { shared: string; swaps: string[] } {
  const parts = titles.map((t) => t.trim().split(/\s+/).filter(Boolean));
  const same = (i: number, from: 'start' | 'end') => {
    const at = (p: string[]) => (from === 'start' ? p[i] : p[p.length - 1 - i])?.toLowerCase();
    const first = at(parts[0]!);
    return first !== undefined && parts.every((p) => at(p) === first);
  };
  const least = Math.min(...parts.map((p) => p.length));
  let head = 0;
  while (head < least && same(head, 'start')) head++;
  let tail = 0;
  while (tail < least - head && same(tail, 'end')) tail++;
  const before = parts[0]!.slice(0, head).join(' ');
  const after = parts[0]!.slice(parts[0]!.length - tail).join(' ');
  const swaps = parts.map((p) =>
    p
      .slice(head, p.length - tail)
      .join(' ')
      .replace(/^[|:,–—-]+|[|:,–—-]+$/g, '')
      .trim(),
  );
  if (swaps.every((s) => !s)) return { shared: before || after, swaps };
  return { shared: [before, '___', after].filter(Boolean).join(' '), swaps };
}

const slug = (url: string): string => {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).at(-1) ?? u.host;
    return decodeURIComponent(last).replace(/[-_]+/g, ' ').slice(0, 60);
  } catch {
    return url.slice(0, 60);
  }
};

export function madeCheck(input: MadeInput[]): MadeReport {
  const work = steps(input);
  for (;;) {
    const s = work.next();
    if (s.done) return s.value;
  }
}

export async function madeCheckGently(input: MadeInput[], everyMs = 8): Promise<MadeReport> {
  const work = steps(input);
  for (let since = performance.now(); ; ) {
    const s = work.next();
    if (s.done) return s.value;
    if (performance.now() - since < everyMs) continue;
    await breath();
    since = performance.now();
  }
}

function* steps(input: MadeInput[]): Generator<void, MadeReport, void> {
  const seen = new Set<string>();
  const all = input.filter((p) => !seen.has(p.url) && Boolean(seen.add(p.url))).slice(0, MOST_PAGES);
  const names = nameWords(all);
  yield;
  const own: Runs[] = [];
  for (const [i, p] of all.entries()) {
    own.push(runsOf(withGaps(wordsOf(p.text).slice(0, MOST_WORDS), names[i]!)));
    yield;
  }
  const frame = all.length >= 5 ? yield* frameOf(own) : new Set<number>();
  if (frame.size) {
    for (let i = 0; i < own.length; i++) {
      own[i] = own[i]!.filter((x) => !frame.has(x));
      yield;
    }
  }

  const enough = own.map((r, i) => i).filter((i) => own[i]!.length >= LEAST_WORDS - RUN + 1);
  const thin = all.length - enough.length;

  const total = enough.reduce((a, i) => a + own[i]!.length, 0);
  const step = total > 400_000 ? 16 : total > 100_000 ? 4 : 1;
  const meet = new Map<number, number[]>();
  for (const i of enough) {
    for (const x of own[i]!) {
      if (x % step) continue;
      const list = meet.get(x);
      if (list) list.push(i);
      else meet.set(x, [i]);
    }
    yield;
  }
  const boss = new Map<number, number>(enough.map((i) => [i, i]));
  const root = (i: number): number => {
    let r = i;
    while (boss.get(r) !== r) r = boss.get(r)!;
    for (let k = i; boss.get(k) !== r; ) {
      const up = boss.get(k)!;
      boss.set(k, r);
      k = up;
    }
    return r;
  };
  const asked = new Set<number>();
  for (const list of meet.values()) {
    for (let k = 1; k < list.length && asked.size < MOST_LOOKS; k++) {
      const j = list[k]!;
      for (const i of k > 1 ? [list[0]!, list[k - 1]!] : [list[0]!]) {
        const key = i * MOST_PAGES + j;
        if (asked.has(key) || root(i) === root(j)) continue;
        asked.add(key);
        if (overlap(own[i]!, own[j]!) >= ALIKE) boss.set(root(j), root(i));
        yield;
      }
    }
  }

  const byRoot = new Map<number, number[]>();
  for (const i of enough) byRoot.set(root(i), [...(byRoot.get(root(i)) ?? []), i]);
  const groups = [...byRoot.values()]
    .filter((g) => g.length >= LEAST_PAGES)
    .map((g): MadeGroup => {
      const { shared, swaps } = gapIn(g.map((i) => all[i]!.title || slug(all[i]!.url)));
      const middle = g[Math.floor(g.length / 2)]!;
      const rest = g.filter((i) => i !== middle);
      const same = rest.reduce((a, i) => a + overlap(own[i]!, own[middle]!), 0) / rest.length;
      return {
        shared,
        same: Math.round(same * 100) / 100,
        pages: g.map((i, k) => ({ url: all[i]!.url, title: all[i]!.title, swap: swaps[k] || slug(all[i]!.url) })),
      };
    })
    .sort((a, b) => b.pages.length - a.pages.length || b.same - a.same);

  const copies = groups.reduce((a, g) => a + g.pages.length, 0);
  const verdict: MadeReport['verdict'] =
    enough.length < LEAST_PAGES
      ? 'too few'
      : !groups.length
        ? 'fine'
        : copies >= 10 && copies >= enough.length * 0.3
          ? 'mass'
          : 'look';
  return { read: enough.length, thin, groups, copies, verdict };
}

function* frameOf(runs: Runs[]): Generator<void, Set<number>, void> {
  const row = new Uint32Array(runs.reduce((a, r) => a + r.length, 0));
  let at = 0;
  for (const r of runs) {
    row.set(r, at);
    at += r.length;
  }
  yield;
  row.sort();
  yield;
  const common = new Set<number>();
  for (let i = 0; i < row.length; ) {
    let k = i + 1;
    while (k < row.length && row[k] === row[i]) k++;
    if (k - i > runs.length / 2) common.add(row[i]!);
    i = k;
  }
  if (!common.size) return common;
  yield;
  const on = new Map<number, number>();
  let different = 0;
  for (const r of runs) {
    let mine = 0;
    for (const x of r) if (!common.has(x)) mine++;
    if (mine < r.length * 0.25) continue;
    different++;
    for (const x of r) if (common.has(x)) on.set(x, (on.get(x) ?? 0) + 1);
    yield;
  }
  return new Set([...common].filter((x) => different > 0 && (on.get(x) ?? 0) >= different / 2));
}

export function madeInput(pages: PageFacts[]): MadeInput[] {
  const same = (a: string, b: string) =>
    a.replace(/^https?:\/\/(www\.)?|[/#?]+$/g, '') === b.replace(/^https?:\/\/(www\.)?|[/#?]+$/g, '');
  return pages
    .filter(
      (p) =>
        p.status === 200 &&
        !p.unseen &&
        !/noindex/i.test(`${p.robots} ${p.xRobots}`) &&
        (!p.canonical || same(new URL(p.canonical, p.finalUrl).toString(), p.finalUrl)),
    )
    .map((p) => ({ url: p.finalUrl || p.url, title: p.title, text: p.own ?? p.text }));
}

export function madeWords(r: MadeReport): string[] {
  if (r.verdict === 'too few')
    return [
      `Only ${r.read} ${r.read === 1 ? 'page has' : 'pages have'} enough words to compare, so there is nothing to say yet.`,
    ];
  if (r.verdict === 'fine') return [`No copies. ${r.read} pages compared, and each says something of its own.`];
  const out = [
    r.verdict === 'mass'
      ? `${r.copies} of ${r.read} pages are copies with a word swapped. Google calls pages like these scaled content or doorways, and takes them out of its results.`
      : `${r.copies} of ${r.read} pages are copies with a word swapped.`,
  ];
  for (const g of r.groups.slice(0, 8)) {
    const names = g.pages.map((p) => p.swap);
    out.push(
      `${g.pages.length} pages: "${g.shared}". ${Math.round(g.same * 100)}% the same. In the gap: ${names.slice(0, 6).join(', ')}${names.length > 6 ? `, and ${names.length - 6} more` : ''}.`,
    );
  }
  out.push(
    'Two ways out: give each page something only it has (a price, a photo, a case from that place), or keep the best one and send the others to it.',
  );
  out.push(
    "This finds copies by their words. The same idea told again in new words isn't found, and it is our count, not Google's verdict.",
  );
  return out;
}
