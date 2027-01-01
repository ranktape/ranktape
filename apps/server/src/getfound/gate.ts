import { atOnce } from '../lib/gently';
import { keyOf } from './paths';

export interface PageFacts {
  path: string;
  words: number;
  runs: number[];
  links: string[];
  about: string[];
}

const RUN = 5;
const EIGHTH = 2 ** 32 / 8;
const MOST_RUNS = 400;

function numberOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const plain = (html: string): string =>
  html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, ' ');
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}\p{N}]+/gu) ?? [];

const COMMON = new Set(
  'a an and are as at be best by can do for from get has have how i in is it its more my new no not of on or our out page so that the their this to top up us use vs was we what when where which who why will with you your'.split(
    ' ',
  ),
);

export function factsOf(path: string, html: string, links: string[]): PageFacts {
  const words = wordsOf(plain(html));
  const runs = new Set<number>();
  for (let i = 0; i + RUN <= words.length; i++) {
    const n = numberOf(words.slice(i, i + RUN).join(' '));
    if (n < EIGHTH) runs.add(n);
  }
  const heads = [...html.matchAll(/<(title|h1|h2)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
    .slice(0, 12)
    .map((m) => plain(m[2]!))
    .join(' ');
  const about = new Set(
    [...wordsOf(path.replace(/[-_/.]/g, ' ')), ...wordsOf(heads)].filter(
      (w) => w.length > 1 && !COMMON.has(w) && !/^\d+$/.test(w),
    ),
  );
  return {
    path,
    words: words.length,
    runs: [...runs].sort((a, b) => a - b).slice(0, MOST_RUNS),
    links: links.slice(0, 500),
    about: [...about].slice(0, 40),
  };
}

export interface Measured {
  path: string;
  links: number;
  own: number | null;
  words: number;
  near: number | null;
  twin: { path: string; share: number } | null;
}

const FRAME = 0.4;
const RUNS_NEEDED = 6;

export const measure = (pages: PageFacts[]): Map<string, Measured> => atOnce(measuring(pages));

export function* measuring(pages: PageFacts[]): Generator<undefined, Map<string, Measured>, undefined> {
  const here = new Map(pages.map((p) => [keyOf(p.path), p]));
  const on = new Map<number, number>();
  for (const p of pages) {
    for (const r of p.runs) on.set(r, (on.get(r) ?? 0) + 1);
    yield;
  }
  const frame = Math.max(3, Math.ceil(pages.length * FRAME));
  const own = (p: PageFacts) => p.runs.filter((r) => on.get(r)! < frame);

  const linked = new Map<string, Set<string>>();
  for (const p of pages)
    for (const l of p.links) {
      const to = keyOf(l);
      if (to !== keyOf(p.path)) (linked.get(to) ?? linked.set(to, new Set()).get(to)!).add(keyOf(p.path));
    }
  const near = new Map<string, number>([['/', 0]]);
  for (let ring = ['/'], n = 1; ring.length; n++) {
    const further: string[] = [];
    for (const k of ring)
      for (const l of here.get(k)?.links ?? []) {
        const to = keyOf(l);
        if (near.has(to)) continue;
        near.set(to, n);
        further.push(to);
      }
    ring = further;
  }

  const rims = pages
    .filter((p) => p.runs.length >= RUNS_NEEDED)
    .map((p) => p.words * (1 - own(p).length / p.runs.length))
    .sort((a, b) => a - b);
  const around = Math.round(rims[rims.length >> 1] ?? 0);

  const at = new Map<number, number[]>();
  for (const [i, p] of pages.entries()) {
    for (const r of own(p)) if (on.get(r)! > 1) (at.get(r) ?? at.set(r, []).get(r)!).push(i);
    yield;
  }
  const bundles: number[][] = [];
  const named = new Map<string, number>();
  const bundleOf = new Map<number, number>();
  for (const [r, list] of at) {
    const name = list.join();
    const known = named.get(name) ?? named.set(name, bundles.push(list) - 1).get(name)!;
    bundleOf.set(r, known);
    yield;
  }
  const shared = new Int32Array(pages.length);
  const out = new Map<string, Measured>();
  for (const [key, p] of here) {
    yield;
    const mine = own(p);
    const mineIn = new Map<number, number>();
    for (const r of mine) {
      const b = bundleOf.get(r);
      if (b !== undefined) mineIn.set(b, (mineIn.get(b) ?? 0) + 1);
    }
    const met: number[] = [];
    for (const [b, times] of mineIn)
      for (const i of bundles[b]!) {
        if (!shared[i]) met.push(i);
        shared[i]! += times;
      }
    let most: { path: string; runs: number } | null = null;
    for (const i of met) {
      const other = pages[i]!.path;
      if (other !== p.path && (!most || shared[i]! > most.runs)) most = { path: other, runs: shared[i]! };
    }
    for (const i of met) shared[i] = 0;
    out.set(key, {
      path: p.path,
      links: linked.get(key)?.size ?? 0,
      own:
        mine.length >= RUNS_NEEDED
          ? Math.round((mine.filter((r) => on.get(r) === 1).length / mine.length) * 100)
          : null,
      words: Math.max(0, p.words - around),
      near: near.get(key) ?? null,
      twin:
        most && mine.length >= RUNS_NEEDED
          ? { path: most.path, share: Math.round((most.runs / mine.length) * 100) }
          : null,
    });
  }
  return out;
}

const facts = [0];
const lnFact = (n: number): number => {
  for (let i = facts.length; i <= n; i++) facts.push(facts[i - 1]! + Math.log(i));
  return facts[n]!;
};
export function byChance(goodKept: number, good: number, kept: number, all: number): number {
  const c = (n: number, k: number) => lnFact(n) - lnFact(k) - lnFact(n - k);
  let p = 0;
  for (let k = goodKept; k <= Math.min(good, kept); k++)
    if (good - k <= all - kept) p += Math.exp(c(kept, k) + c(all - kept, good - k) - c(all, good));
  return Math.min(1, p);
}

export type What = 'links' | 'own' | 'words' | 'near';
export interface Gate {
  what: What;
  at: number;
  with: { kept: number; of: number };
  without: { kept: number; of: number };
}

export interface Judged extends Measured {
  kept: boolean;
}

const LINES: Record<What, number[]> = {
  links: [1, 2, 3, 4, 5, 8, 10, 15, 20, 30, 50],
  own: [10, 20, 30, 40, 50, 60, 70, 80, 90],
  words: [50, 100, 150, 200, 300, 400, 500, 700, 1000, 1500, 2000],
  near: [1, 2, 3, 4, 5, 6],
};
const PAGES_NEEDED = 12;
const EACH_NEEDED = 4;
const APART = 0.4;
const SURE = 0.05;

const passes = (what: What, line: number, m: Measured): boolean | null => {
  const v = m[what];
  if (what === 'near') return v !== null && v <= line;
  return v === null ? null : v >= line;
};

export function gateOf(pages: Judged[]): Gate | null {
  const kept = pages.filter((p) => p.kept).length;
  if (pages.length < PAGES_NEEDED || kept < EACH_NEEDED || pages.length - kept < EACH_NEEDED) return null;
  const tried: Array<Gate & { p: number }> = [];
  for (const what of Object.keys(LINES) as What[]) {
    const sides = new Set<string>();
    for (const at of LINES[what]) {
      const judged = pages.map((p) => ({ p, good: passes(what, at, p) })).filter((x) => x.good !== null);
      const good = judged.filter((x) => x.good);
      const bad = judged.filter((x) => !x.good);
      if (good.length < EACH_NEEDED || bad.length < EACH_NEEDED) continue;
      const side = good.map((x) => x.p.path).join('\n');
      if (sides.has(side)) continue;
      sides.add(side);
      const [g, b] = [good.filter((x) => x.p.kept).length, bad.filter((x) => x.p.kept).length];
      tried.push({
        what,
        at,
        with: { kept: g, of: good.length },
        without: { kept: b, of: bad.length },
        p: byChance(g, good.length, g + b, judged.length),
      });
    }
  }
  const best = tried
    .filter((t) => t.with.kept / t.with.of - t.without.kept / t.without.of >= APART)
    .sort((a, b) => a.p - b.p || b.with.kept / b.with.of - a.with.kept / a.with.of)[0];
  if (!best || best.p * tried.length > SURE) return null;
  const { p: _, ...gate } = best;
  return gate;
}

export function linkFrom(path: string, pages: PageFacts[], good: Set<string>, most = 3): string[] {
  const me = pages.find((p) => keyOf(p.path) === keyOf(path));
  if (!me) return [];
  const seen = new Map<string, number>();
  for (const p of pages) for (const w of p.about) seen.set(w, (seen.get(w) ?? 0) + 1);
  const mine = new Set(me.about);
  return pages
    .filter((p) => p !== me && good.has(keyOf(p.path)) && !p.links.some((l) => keyOf(l) === keyOf(path)))
    .map((p) => ({
      path: p.path,
      near: p.about.reduce((a, w) => a + (mine.has(w) ? Math.log(pages.length / seen.get(w)!) : 0), 0),
    }))
    .filter((p) => p.near > 0.5)
    .sort((a, b) => b.near - a.near || a.path.localeCompare(b.path))
    .slice(0, most)
    .map((p) => p.path);
}

export interface GateView extends Gate {
  says: string;
  sides: [string, string];
  pages: Array<{ path: string; has: number | null; from?: string[]; twin?: { path: string; share: number } }>;
}

const count = (n: number, one: string, more: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const SIDES: Record<What, (at: number) => [string, string]> = {
  links: (at) => [`${count(at, 'link', 'links')} or more`, at === 1 ? 'No link' : 'Fewer'],
  own: (at) => [`${at}% or more said nowhere else`, 'Less of its own'],
  words: (at) => [`${count(at, 'word', 'words')} or more`, 'Shorter'],
  near: (at) => [`${count(at, 'click', 'clicks')} from home${at === 1 ? '' : ', or closer'}`, 'Further away'],
};
const SAYS: Record<What, string> = {
  links: 'Google keeps the pages your other pages link to',
  own: 'Google keeps the pages that say something new',
  words: 'Google keeps the pages that say enough',
  near: 'Google keeps the pages near your home page',
};

export function gateView(gate: Gate | null, judged: Judged[], pages: PageFacts[]): GateView | null {
  if (!gate) return null;
  const good = new Set(judged.filter((p) => p.kept).map((p) => keyOf(p.path)));
  const wrong = judged.filter((p) => !p.kept && passes(gate.what, gate.at, p) === false).slice(0, 40);
  return {
    ...gate,
    says: SAYS[gate.what],
    sides: SIDES[gate.what](gate.at),
    pages: wrong.map((p) => ({
      path: p.path,
      has: p[gate.what],
      ...(gate.what === 'links' || gate.what === 'near' ? { from: linkFrom(p.path, pages, good) } : {}),
      ...(gate.what === 'own' && p.twin ? { twin: p.twin } : {}),
    })),
  };
}

export function gatePrompt(domain: string, g: GateView): string {
  const [a, b] = g.sides;
  const how: Record<What, string> = {
    links:
      'Link to each page below from the pages named beside it, inside a sentence where a reader would want it, with words that say what the page is about. No link lists and no footers.',
    near: 'Bring each page below closer to the home page: link to it from the pages named beside it, or from a page the menu already shows.',
    own: 'Give each page below something no other page of the site says: its own numbers, example, picture or answer. Where two pages say the same thing and one is enough, keep the better one and send the other to it (301).',
    words:
      'Give each page below a full answer to what someone who lands on it wants to know. No filler: real detail, steps, examples and numbers.',
  };
  return [
    `Google keeps some pages of ${domain} and puts others aside. What parts them on this site: "${a}": ${g.with.kept} of ${g.with.of} kept. "${b}": ${g.without.kept} of ${g.without.of} kept. That is what its pages show so far, not a rule of Google's.`,
    how[g.what],
    g.pages
      .map(
        (p) =>
          `- ${p.path}${p.from?.length ? ` ← ${p.from.join(', ')}` : ''}${p.twin ? ` (${p.twin.share}% of it is also on ${p.twin.path})` : ''}`,
      )
      .join('\n'),
    "Keep my design as it is. Work on a branch and don't deploy.",
  ].join('\n\n');
}
