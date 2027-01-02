/** Where things sit on a race's track, and what twelve months say. Drawn by Race.tsx and by the client report. */

/**
 * Where a place sits on the track, 0 to 100. Page one gets most of the room, because that is where the people
 * are, and between 10 and 11 there is a gap: a search at the top of page two must never look as if it stands
 * on page one.
 */
export function spot(place: number): number {
  const p = Math.max(1, place);
  if (p <= 10) return ((p - 1) / 9) * 68;
  if (p < 11) return 68 + (p - 10) * 8;
  if (p <= 20) return 76 + ((p - 11) / 9) * 13;
  return Math.min(100, 89 + ((p - 20) / 10) * 11);
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The name of the month `back` months before the newest one. */
export const monthOf = (last: string, back: number): string =>
  MONTHS[(((Number(last.slice(5, 7)) - 1 - back) % 12) + 12) % 12]!;

/** The month people search it most, when one month really stands out (a third above the usual). */
export function busiest(months: number[], last: string | null): string | null {
  if (!last || months.length < 12) return null;
  const max = Math.max(...months);
  const mean = months.reduce((a, b) => a + b, 0) / months.length;
  if (!mean || max < mean * 1.33) return null;
  return monthOf(last, months.length - 1 - months.indexOf(max));
}
