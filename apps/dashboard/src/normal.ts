import { NORMAL_MIN, type NormalLike, type NormalWord } from '@ranktape/shared';

/**
 * Is today normal? The parts of the strip under each number on Home (components/NormalStrip.tsx) that need no
 * screen: which periods get one, where each dot sits, and the words. The rule itself is
 * packages/shared/src/normal.ts.
 */

const DAY = 86_400_000;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Periods up to a week have comparable past ones (the server's rule, api/normal.ts); longer ones get no
 * strip.
 */
export function stripsFit(period: string, from?: string, to?: string): boolean {
  if (period === 'today' || period === 'yesterday' || period === '24h' || period === '7d') return true;
  if (period !== 'custom' || !from || !to) return false;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a && (b - a) / DAY + 1 <= 7;
}

interface StripLayout {
  /** each past period, 0 (the left end) to 1 (the right end) */
  dots: number[];
  /** the order each dot arrives in: smallest first, so the line fills from left to right */
  order: number[];
  now: number | null;
  band: [number, number] | null;
}

/**
 * On one line from the smallest to the biggest of everything drawn; all the same, everything sits in the
 * middle.
 */
export function stripLayout(
  past: number[],
  value: number | null,
  low: number | null,
  high: number | null,
): StripLayout {
  const band = low !== null && high !== null;
  const all = [...past, ...(value !== null ? [value] : []), ...(band ? [low, high] : [])];
  if (!all.length) return { dots: [], order: [], now: null, band: null };
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const at = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  const rank = past.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const order = new Array<number>(past.length);
  rank.forEach(([, i], r) => (order[i] = r));
  return { dots: past.map(at), order, now: value === null ? null : at(value), band: band ? [at(low), at(high)] : null };
}

/**
 * The word beside the dots: the whole of it where there's room, one word where there isn't. Null: say
 * nothing. A young site gets no word: six numbers in a row that all say "too new to tell" are noise. Its tip
 * still says why.
 */
export function normalWords(
  word: NormalWord,
  like: NormalLike,
  weekday: number | null,
): { short: string; long: string } | null {
  if (word === 'none' || word === 'new') return null;
  if (word === 'usual') return { short: 'usual', long: 'usual' };
  const what =
    like === 'day' && weekday !== null
      ? `a ${WEEKDAYS[weekday]}`
      : like === 'week'
        ? 'a week'
        : like === '24h'
          ? 'a day'
          : 'these days';
  return { short: word, long: `${word} for ${what}` };
}

/** What it was compared with, in words: "the last 28 Tuesdays". */
function comparedWith(like: NormalLike, weekday: number | null, n: number): string {
  if (like === 'day' && weekday !== null) return `the last ${n} ${WEEKDAYS[weekday]}${n === 1 ? '' : 's'}`;
  if (like === '24h') return `the same 24 hours of the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
  if (like === 'week') return `the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
  return `the same days of the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
}

/** The sentence a screen reader hears, and the tip on hover. */
export function normalSentence(
  s: { word: NormalWord; below: number; above: number; past: number; low: number | null; high: number | null },
  like: NormalLike,
  weekday: number | null,
  format: (v: number) => string,
  soFar: boolean,
): string {
  const ref = `${comparedWith(like, weekday, s.past)}${soFar ? ' at this time' : ''}`;
  const usual = s.low !== null && s.high !== null ? ` Usual: ${format(s.low)} to ${format(s.high)}.` : '';
  switch (s.word) {
    case 'new':
      return s.past
        ? `Too new to tell: ${s.past} past ${like === 'day' && weekday !== null ? WEEKDAYS[weekday] : 'week'}${s.past === 1 ? '' : 's'} so far, ${NORMAL_MIN} needed.`
        : 'Too new to tell: nothing to compare with yet.';
    case 'high':
      return `Higher than ${s.below} of ${ref}.${usual}`;
    case 'low':
      return `Lower than ${s.above} of ${ref}.${usual}`;
    case 'usual':
      return s.low !== null && s.high !== null
        ? `Usual for ${ref}: ${format(s.low)} to ${format(s.high)}.`
        : `Usual for ${ref}.`;
    case 'none':
      return `Nothing yet to compare with ${ref}.`;
  }
}
