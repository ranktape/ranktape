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
  a0: number;
  a1: number;
}

interface RingOpts {
  core: number;
  edge: number;
  gap: number;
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

export const dayAngle = (day: number, days: number): number => (day - 0.5) / days;

export function polar(cx: number, cy: number, r: number, turn: number): [number, number] {
  const a = turn * 2 * Math.PI;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

export function ringAt(geo: RingGeo[], d: number): number | null {
  if (!geo.length || d > geo[geo.length - 1]!.outer + 6) return null;
  for (let i = 0; i < geo.length; i++) if (d <= geo[i]!.outer) return i;
  return geo.length - 1;
}

export const saleDot = (n: number, width: number): number =>
  Math.min(4.5, 2.5 + Math.log2(Math.max(1, n)) * 0.7, Math.max(1.5, width * 0.45));
