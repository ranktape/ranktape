export interface Around {
  days: number;
  before: number;
  after: number;
}
const MOST_DAYS = 14;

export function around(
  points: ReadonlyArray<{ bucket: string; visitors: number }>,
  day: string,
  today: string,
  first = 0,
): Around | null {
  const at = points.findIndex((p) => p.bucket === day);
  if (at < 0) return null;
  const end = points.findIndex((p) => p.bucket >= today);
  const after = (end < 0 ? points.length : end) - at - 1;
  const room = Math.min(at - first, after, MOST_DAYS);
  const days = room >= 7 ? room - (room % 7) : room;
  if (days < 1) return null;
  const mean = (from: number) => points.slice(from, from + days).reduce((n, p) => n + p.visitors, 0) / days;
  return { days, before: mean(at - days), after: mean(at + 1) };
}

export const aDay = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K` : n < 10 && n % 1 ? n.toFixed(1) : String(Math.round(n));
