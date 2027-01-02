/**
 * Where the chart's faint name goes: the widest stretch of empty sky near the top, from one x to another, so
 * no line, face or logo stands on it. `tops` are the highest things drawn at each x (smaller y is higher);
 * anything above `floor` is in the way.
 */
export function clearSky(
  tops: Array<{ x: number; y: number }>,
  left: number,
  right: number,
  floor: number,
): [number, number] {
  const xs = [...new Set(tops.map((t) => t.x))].sort((a, b) => a - b);
  const step = xs.length > 1 ? (xs[xs.length - 1]! - xs[0]!) / (xs.length - 1) : 0;
  // A tall day takes the room half way to its neighbours, and never less than a face's width.
  const reach = Math.max(step / 2, 16);
  let from = left;
  let best: [number, number] = [left, left];
  const keep = (a: number, b: number) => {
    if (b - a > best[1] - best[0]) best = [a, b];
  };
  for (const t of tops.filter((x) => x.y < floor).sort((a, b) => a.x - b.x)) {
    keep(from, Math.min(t.x - reach, right));
    from = Math.max(from, t.x + reach);
  }
  keep(from, right);
  return best;
}
