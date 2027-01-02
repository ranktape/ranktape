import { db, type Site } from '../db/app';
import { tell } from '../lib/fellback';
import type { AiTaskAnswer } from '../suppliers/dataforseo';

const DAY = 86_400_000;

const hostOf = (url: string): string | null =>
  URL.canParse(url) ? new URL(url).hostname.toLowerCase().replace(/^www\./, '') : null;

/** Whether a link is on this site: the domain itself or any of its subdomains. */
export function onSite(url: string, domain: string): boolean {
  const host = hostOf(url);
  const d = domain.toLowerCase().replace(/^www\./, '');
  return !!host && (host === d || host.endsWith(`.${d}`));
}

/** found and picked for one answer and one site; null where the engine doesn't say what it searched. */
export function placeOf(
  answer: Pick<AiTaskAnswer, 'sources' | 'retrieved'>,
  domain: string,
): { found: boolean | null; picked: boolean | null } {
  if (!answer.retrieved) return { found: null, picked: null };
  const picked = answer.sources.some((s) => onSite(s.url, domain));
  // A cited page counts as found even when it isn't in the search list: DataForSEO's own example cites pages
  // that aren't among its search_results.
  return { found: picked || answer.retrieved.some((r) => onSite(r.url, domain)), picked };
}

// grouping searches by what they ask

const STOP = new Set([
  'a',
  'an',
  'the',
  'of',
  'for',
  'to',
  'in',
  'on',
  'and',
  'or',
  'with',
  'by',
  'at',
  'from',
  'is',
  'are',
  'what',
  'which',
  'how',
  'do',
  'does',
  'vs',
  'versus',
  'i',
  'my',
  'me',
  'you',
  'your',
  'it',
  'its',
  'that',
  'this',
  'be',
  'can',
]);
/**
 * A light stem, enough to put the usual forms of one word together: "invoices", "invoicing" and "invoice" are
 * one, "pricing" and "price", "indian" and "india". Rough on purpose; a missed pair only splits a group in
 * two.
 */
function stem(w: string): string {
  let s = w;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  if (s.length > 5 && s.endsWith('ian')) s = s.slice(0, -1);
  if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** A search as the set of words that carry its meaning: lower case, no filler words, plurals as their one. */
export function wordsOf(search: string): string[] {
  const words =
    search
      .toLowerCase()
      .normalize('NFKC')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => !STOP.has(w)).map(stem))].sort();
}

const overlap = (a: string[], b: string[]) => {
  if (!a.length || !b.length) return 0;
  const set = new Set(a);
  const shared = b.filter((w) => set.has(w)).length;
  return shared / (a.length + b.length - shared);
};

/** Two searches ask the same thing when at least this share of their meaning words is shared (Jaccard). */
const SAME_INTENT = 0.5;
const MOST_SEARCHES = 2000;

interface SearchGroup {
  /** the wording seen most often (ties: the shortest, then A to Z) */
  label: string;
  /** the different wordings, most seen first, at most 5 */
  searches: string[];
  /** how many times ChatGPT ran a search of this group */
  times: number;
  /** on how many different days */
  days: number;
  returning: boolean;
}

/**
 * Searches grouped by what they ask, with no AI: the research found only 13% of ChatGPT's searches recur word
 * for word, so "best crm for startups" and "top CRMs for a startup" must land together. Single-link groups
 * over the Jaccard overlap of meaning words; the result doesn't depend on the order the searches came in.
 * Takes plain searches with no site attached: pooling across sites later can feed it many sites' searches.
 */
export function groupSearches(items: Array<{ search: string; day: string }>): SearchGroup[] {
  const list = items
    .slice(0, MOST_SEARCHES)
    .map((x) => ({ ...x, words: wordsOf(x.search) }))
    .filter((x) => x.words.length);
  const parent = list.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      if (root(i) !== root(j) && overlap(list[i]!.words, list[j]!.words) >= SAME_INTENT)
        parent[Math.max(root(i), root(j))] = Math.min(root(i), root(j));
    }
  const groups = new Map<number, typeof list>();
  list.forEach((x, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), x]));
  return [...groups.values()]
    .map((members) => {
      const counts = new Map<string, number>();
      for (const m of members) {
        const shown = m.search.replace(/\s+/g, ' ').trim();
        counts.set(shown.toLowerCase(), (counts.get(shown.toLowerCase()) ?? 0) + 1);
      }
      const wordings = [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
        .map(([w]) => w);
      const days = new Set(members.map((m) => m.day)).size;
      return { label: wordings[0]!, searches: wordings.slice(0, 5), times: members.length, days, returning: days > 1 };
    })
    .sort((a, b) => b.days - a.days || b.times - a.times || a.label.localeCompare(b.label));
}

/**
 * How much of what ChatGPT searches for these questions has been seen: the chance that its next search falls
 * in a group already seen (sample coverage, Chao and Jost 2012: 1 - f1/n x (n-1)f1 / ((n-1)f1 + 2 f2), where
 * f1 and f2 are the groups seen once and twice). null under 40 searches: its natural miss is about ±0.09 at
 * 30.
 */
export function coverageOf(groups: Array<{ times: number }>): number | null {
  const n = groups.reduce((a, g) => a + g.times, 0);
  if (n < 40) return null;
  const f1 = groups.filter((g) => g.times === 1).length;
  const f2 = groups.filter((g) => g.times === 2).length;
  if (!f1) return 1;
  return Math.max(0, 1 - (f1 / n) * (((n - 1) * f1) / ((n - 1) * f1 + 2 * f2)));
}

// shares with honest bands

/** Two-sided 95% t values by degrees of freedom; past 30, the normal 1.96. */
const T95: Array<[number, number]> = [
  [1, 12.71],
  [2, 4.3],
  [3, 3.18],
  [4, 2.78],
  [5, 2.57],
  [6, 2.45],
  [7, 2.36],
  [8, 2.31],
  [9, 2.26],
  [10, 2.23],
  [12, 2.18],
  [15, 2.13],
  [20, 2.09],
  [30, 2.04],
];
const t95 = (df: number) => (df > 30 ? 1.96 : ([...T95].reverse().find(([d]) => d <= df)?.[1] ?? 12.71));

/** Wider than this either side, the screen says how long until the band narrows. */
export const WIDE = 0.15;

export interface Share {
  /** answers counted, and how many of them said yes */
  answers: number;
  yes: number;
  /** how many different questions and days they came from; days are the band's units */
  questions: number;
  days: number;
  rate: number | null;
  /** the 95% band, from 0 to 1; null before a second day of answers (no honest band exists) */
  low: number | null;
  high: number | null;
  /** a suggestion only, never a purchase: about how many more answers would bring the band within ±15 points */
  more_answers: number | null;
}

type Answer = { question: string; day: string; yes: boolean };

/** The share, and the parts its band is made of: each day's total distance from its questions' own rates. */
function partsOf(rows: Answer[]) {
  const byQuestion = new Map<string, { n: number; s: number }>();
  for (const r of rows) {
    const c = byQuestion.get(r.question) ?? { n: 0, s: 0 };
    c.n++;
    if (r.yes) c.s++;
    byQuestion.set(r.question, c);
  }
  const byDay = new Map<string, number>();
  for (const r of rows) {
    const c = byQuestion.get(r.question)!;
    byDay.set(r.day, (byDay.get(r.day) ?? 0) + (r.yes ? 1 : 0) - c.s / c.n);
  }
  const n = rows.length;
  const yes = rows.filter((r) => r.yes).length;
  return { n, yes, k: byQuestion.size, byQuestion, byDay };
}

/**
 * A share of answers, with a 95% band for what the same questions will give in later weeks. Never narrower
 * than if every answer were independent (Wilson), so a run of identical answers can't promise certainty.
 */
export function shareOf(rows: Answer[]): Share {
  const { n, yes, k, byDay } = partsOf(rows);
  const days = byDay.size;
  if (!n) return { answers: 0, yes: 0, questions: 0, days: 0, rate: null, low: null, high: null, more_answers: null };
  const p = yes / n;
  if (days < 2) return { answers: n, yes, questions: k, days, rate: p, low: null, high: null, more_answers: null };
  let sum = 0;
  for (const u of byDay.values()) sum += u * u;
  // Each question's own rate is estimated from the same answers, which shrinks the spread a little: (n −
  // 1)/(n − k).
  const se = Math.sqrt((days / (days - 1)) * (n > k ? (n - 1) / (n - k) : 1) * sum) / n;
  const half = t95(days - 1) * se;
  const [wl, wh] = wilson(p, n);
  const low = Math.max(0, Math.min(p - half, wl));
  const high = Math.min(1, Math.max(p + half, wh));
  return {
    answers: n,
    yes,
    questions: k,
    days,
    rate: p,
    low,
    high,
    more_answers: Math.max(half, (wh - wl) / 2) > WIDE ? moreFor(n, days, se, p) : null,
  };
}

const Z = 1.96;
/** The Wilson 95% interval for a share p of n. */
function wilson(p: number, n: number): [number, number] {
  const z2 = Z * Z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * About how many more answers would bring both parts of the band within ±15 points, if they keep coming at
 * today's pace (more days, each like these): the day part shrinks with the square root of the answers, its t
 * value falls as the days grow, and the Wilson floor narrows on its own.
 */
function moreFor(n: number, days: number, se: number, p: number): number | null {
  for (let m = n + 1; m <= 20 * n + 2000; m++) {
    const [wl, wh] = wilson(p, m);
    if (t95((days * m) / n - 1) * se * Math.sqrt(n / m) <= WIDE && (wh - wl) / 2 <= WIDE) return m - n;
  }
  return null;
}

export interface Change {
  /**
   * the share over the same questions in the last 7 days and in the days before; null when a side has no
   * answers
   */
  before: number | null;
  now: number | null;
  /**
   * 'up' or 'down' only when the move is bigger than day-to-day noise (95%); otherwise null, and the screen
   * says nothing
   */
  clear: 'up' | 'down' | null;
}

/**
 * Did the share move in the last 7 days? Compared question by question (only questions asked on both sides,
 * each weighted by its answers on both), with days as units on each side, so a week where nothing changed
 * says "up" or "down" at most about 5% of the time, and adding a new question can't fake a move.
 */
export function changeOf(rows: Answer[], since: string): Change {
  const before = partsOf(rows.filter((r) => r.day < since));
  const now = partsOf(rows.filter((r) => r.day >= since));
  const rate = (x: { n: number; yes: number }) => (x.n ? x.yes / x.n : null);
  const none: Change = { before: rate(before), now: rate(now), clear: null };
  if (before.byDay.size < 2 || now.byDay.size < 2) return none;
  const shared = [...now.byQuestion.keys()].filter((q) => before.byQuestion.has(q));
  if (!shared.length) return none;
  const w = new Map(
    shared.map((q) => {
      const a = now.byQuestion.get(q)!.n,
        b = before.byQuestion.get(q)!.n;
      return [q, (a * b) / (a + b)];
    }),
  );
  const W = [...w.values()].reduce((x, y) => x + y, 0);
  let diff = 0;
  for (const q of shared)
    diff +=
      (w.get(q)! / W) *
      (now.byQuestion.get(q)!.s / now.byQuestion.get(q)!.n - before.byQuestion.get(q)!.s / before.byQuestion.get(q)!.n);
  const side = (part: typeof now, sign: number) => {
    const u = new Map<string, number>();
    for (const r of rows) {
      if ((r.day >= since ? 1 : -1) !== sign || !w.has(r.question)) continue;
      const c = part.byQuestion.get(r.question)!;
      u.set(r.day, (u.get(r.day) ?? 0) + ((w.get(r.question)! / W) * ((r.yes ? 1 : 0) - c.s / c.n)) / c.n);
    }
    const d = u.size;
    let sum = 0;
    for (const v of u.values()) sum += v * v;
    return { v: d > 1 ? (d / (d - 1)) * sum : 0, d };
  };
  const a = side(now, 1),
    b = side(before, -1);
  // Never less spread than if every answer were independent (two shares of the pooled rate).
  const na = shared.reduce((x, q) => x + now.byQuestion.get(q)!.n, 0),
    nb = shared.reduce((x, q) => x + before.byQuestion.get(q)!.n, 0);
  const pooled = shared.reduce((x, q) => x + now.byQuestion.get(q)!.s + before.byQuestion.get(q)!.s, 0) / (na + nb);
  const se = Math.sqrt(Math.max(a.v + b.v, pooled * (1 - pooled) * (1 / na + 1 / nb)));
  const clear = se > 0 && Math.abs(diff) > t95(Math.min(a.d, b.d) - 1) * se ? (diff > 0 ? 'up' : 'down') : null;
  return { ...none, clear };
}

// one site's atlas

export interface Atlas {
  days: number;
  /** answers read for this site in those days, and how many came from an AI that says what it searched */
  answers: number;
  measured: number;
  found: Share;
  picked: Share;
  knew: Share;
  /** the same three over the last 7 days against the days before, on the questions asked in both */
  lately: { found: Change; picked: Change; knew: Change };
  /** what ChatGPT searched in the answers where none of the site's pages came back, grouped, most days first */
  missed: SearchGroup[];
  /** the chance ChatGPT's next search for these questions is one already seen here (coverageOf); null: too few */
  coverage: number | null;
  /** which questions those came from, for the owner to read */
  questions: Array<{ question: string; found: number; asked: number }>;
}

const parseList = (raw: string | null, site: Site): string[] => {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch (e) {
    tell('[atlas] reading the searches kept with an answer', site.domain, e);
    return [];
  }
};

export async function aiAtlas(site: Site, now = Date.now(), days = 28): Promise<Atlas> {
  const rows = await db.all<{
    question_id: string;
    question: string;
    day: string;
    named: boolean | number;
    found: boolean | number | null;
    picked: boolean | number | null;
    searches: string | null;
  }>(
    `SELECT r.question_id, q.question, r.day, r.named, r.found, r.picked, a.searches
     FROM ai_readings r
     JOIN ai_questions q ON q.id = r.question_id
     LEFT JOIN ai_answers a ON a.question_id = r.question_id AND a.day = r.day
     WHERE r.site_id = ? AND r.day >= ?`,
    site.id,
    new Date(now - (days - 1) * DAY).toISOString().slice(0, 10),
  );
  const measured = rows.filter((r) => r.found !== null);
  const asFound = measured.map((r) => ({ question: r.question_id, day: r.day, yes: !!r.found }));
  const asPicked = measured
    .filter((r) => r.found)
    .map((r) => ({ question: r.question_id, day: r.day, yes: !!r.picked }));
  const asKnew = measured.map((r) => ({ question: r.question_id, day: r.day, yes: !!r.named && !r.found }));
  const since = new Date(now - 6 * DAY).toISOString().slice(0, 10);
  const missed = groupSearches(
    measured
      .filter((r) => !r.found)
      .flatMap((r) => parseList(r.searches, site).map((search) => ({ search, day: r.day }))),
  );
  const coverage = coverageOf(
    groupSearches(measured.flatMap((r) => parseList(r.searches, site).map((search) => ({ search, day: r.day })))),
  );
  const byQuestion = new Map<string, { question: string; found: number; asked: number }>();
  for (const r of measured) {
    const q = byQuestion.get(r.question_id) ?? { question: r.question, found: 0, asked: 0 };
    q.asked++;
    if (r.found) q.found++;
    byQuestion.set(r.question_id, q);
  }
  return {
    days,
    answers: rows.length,
    measured: measured.length,
    found: shareOf(asFound),
    picked: shareOf(asPicked),
    knew: shareOf(asKnew),
    lately: { found: changeOf(asFound, since), picked: changeOf(asPicked, since), knew: changeOf(asKnew, since) },
    missed: missed.slice(0, 12),
    coverage,
    questions: [...byQuestion.values()].sort((a, b) => a.found / a.asked - b.found / b.asked || b.asked - a.asked),
  };
}
