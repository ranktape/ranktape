import { NORMAL_MIN, type NormalLike, type NormalWord } from '@ranktape/shared';

const DAY = 86_400_000;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function stripsFit(period: string, from?: string, to?: string): boolean {
  if (period === 'today' || period === 'yesterday' || period === '24h' || period === '7d') return true;
  if (period !== 'custom' || !from || !to) return false;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a && (b - a) / DAY + 1 <= 7;
}

interface StripLayout {
  dots: number[];
  order: number[];
  now: number | null;
  band: [number, number] | null;
}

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

function comparedWith(like: NormalLike, weekday: number | null, n: number): string {
  if (like === 'day' && weekday !== null) return `the last ${n} ${WEEKDAYS[weekday]}${n === 1 ? '' : 's'}`;
  if (like === '24h') return `the same 24 hours of the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
  if (like === 'week') return `the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
  return `the same days of the last ${n} ${n === 1 ? 'week' : 'weeks'}`;
}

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
