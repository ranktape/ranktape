/**
 * Where each growth ring sits (components/RingsCard.tsx). Pure, so the picture's rules are tested without a
 * browser.
 *
 * Rings go from the oldest month at the centre to this month at the edge, like a tree's. A ring's thickness
 * is its share of all the people in the picture (with a floor, so a quiet month is still a ring you can point
 * at). Its arc runs clockwise from the top over the days of the month it covers: a whole month is a full
 * circle, the first month starts on the day of the first visit, and this month stops at today.
 */

interface RingIn {
  people: number;
  days: number;
  fromDay: number;
  toDay: number;
}

export interface RingGeo {
  inner: number;
  outer: number;
  mid: number;
  width: number;
  /** where the arc starts and ends, as a share of a full turn from the top, clockwise */
  a0: number;
  a1: number;
}

interface RingOpts {
  /** the radius of the core (the site's first day) */
  core: number;
  /** the outside of the newest ring */
  edge: number;
  /** the gap between two rings, in the card's colour */
  gap: number;
  /** the thinnest a ring gets */
  floor: number;
}

export const RING_OPTS: RingOpts = { core: 14, edge: 150, gap: 1.5, floor: 2.5 };

export function ringLayout(rings: RingIn[], o: RingOpts = RING_OPTS): RingGeo[] {
  const n = rings.length;
  if (!n) return [];
  const room = o.edge - o.core - o.gap * n;
  const floor = Math.min(o.floor, room / n);
  const extra = Math.max(0, room - floor * n);
  const total = rings.reduce((s, r) => s + Math.max(0, r.people), 0);
  let r = o.core;
  return rings.map((x) => {
    const width = floor + (total > 0 ? (extra * Math.max(0, x.people)) / total : extra / n);
    const inner = r + o.gap;
    const outer = inner + width;
    r = outer;
    return { inner, outer, mid: (inner + outer) / 2, width, a0: (x.fromDay - 1) / x.days, a1: x.toDay / x.days };
  });
}

/** The middle of a day of the month, as a share of a full turn from the top. */
export const dayAngle = (day: number, days: number): number => (day - 0.5) / days;

/** A point at radius r and a share of a turn from the top, clockwise, around (cx, cy). */
export function polar(cx: number, cy: number, r: number, turn: number): [number, number] {
  const a = turn * 2 * Math.PI;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** Which ring a point at distance d from the centre is on (a point in a gap belongs to the ring outside it). */
export function ringAt(geo: RingGeo[], d: number): number | null {
  if (!geo.length || d > geo[geo.length - 1]!.outer + 6) return null;
  for (let i = 0; i < geo.length; i++) if (d <= geo[i]!.outer) return i;
  return geo.length - 1;
}

/**
 * A sale day's dot: bigger with more sales, at most 4.5, and on a thin ring no wider than the ring (or they
 * pile up).
 */
export const saleDot = (n: number, width: number): number =>
  Math.min(4.5, 2.5 + Math.log2(Math.max(1, n)) * 0.7, Math.max(1.5, width * 0.45));
