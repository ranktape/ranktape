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

export const monthOf = (last: string, back: number): string =>
  MONTHS[(((Number(last.slice(5, 7)) - 1 - back) % 12) + 12) % 12]!;

export function busiest(months: number[], last: string | null): string | null {
  if (!last || months.length < 12) return null;
  const max = Math.max(...months);
  const mean = months.reduce((a, b) => a + b, 0) / months.length;
  if (!mean || max < mean * 1.33) return null;
  return monthOf(last, months.length - 1 - months.indexOf(max));
}
