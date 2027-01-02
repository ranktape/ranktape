import type { Climb, Dot, StepId } from './standing';

export const ROAD: Array<{ id: StepId; from: number; to: number; share: number; rise: number }> = [
  { id: 'back', from: 40, to: 20.5, share: 0.13, rise: 0.22 },
  { id: 'two', from: 20.5, to: 10.5, share: 0.24, rise: 0.33 },
  { id: 'one', from: 10.5, to: 3.5, share: 0.29, rise: 0.45 },
  { id: 'three', from: 3.5, to: 1.5, share: 0.18, rise: 0.57 },
  { id: 'first', from: 1.5, to: 1, share: 0.16, rise: 0.69 },
];

interface Stair {
  id: StepId;
  x: number;
  w: number;
  /** the top of the step, from the top of the picture */
  y: number;
}

export function stairs(width: number, height: number): Stair[] {
  let x = 0;
  return ROAD.map((s) => {
    const stair = { id: s.id, x, w: s.share * width, y: height * (1 - s.rise) };
    x += stair.w;
    return stair;
  });
}

/** Where a place stands along the road. */
export function along(place: number, all: Stair[]): { x: number; stair: Stair } {
  const i = Math.max(
    0,
    ROAD.findIndex((s) => place >= s.to && (place < s.from || s.id === 'back')),
  );
  const s = ROAD[i]!;
  const stair = all[i]!;
  const t = Math.min(1, Math.max(0, (s.from - place) / (s.from - s.to)));
  // First place is one place: its own spot on the step, clear of the flag at the far end.
  return { x: stair.x + (s.id === 'first' ? 0.22 + t * 0.16 : t) * stair.w, stair };
}

interface Ball extends Dot {
  x: number;
  y: number;
  r: number;
  /** where it stood in the period before, for the move on opening */
  fromX: number;
  fromY: number;
  move: 'up' | 'down' | 'same' | 'new';
}

/** Half a place is Google's daily wobble, not a move. */
export const moveOf = (d: Pick<Dot, 'place' | 'was'>): Ball['move'] =>
  d.was === null ? 'new' : d.was - d.place >= 0.5 ? 'up' : d.place - d.was >= 0.5 ? 'down' : 'same';

/**
 * Every search a ball on its step, bigger the more often Google showed it, the biggest at the bottom. They
 * never cover each other: a ball with no room beside its neighbours stands on top of them, and when a step is
 * full to the top, all of them shrink a little until everyone fits. `sky` is the room kept free above the two
 * lowest steps, for the words.
 */
export function balls(dots: Dot[], width: number, height: number, biggest: number, sky = 0): Ball[] {
  for (let size = biggest; ; size *= 0.88) {
    const out = pile(dots, width, height, size, sky);
    if (out.fits || size < 6) return out.balls;
  }
}

function pile(
  dots: Dot[],
  width: number,
  height: number,
  biggest: number,
  sky: number,
): { balls: Ball[]; fits: boolean } {
  const all = stairs(width, height);
  let fits = true;
  const most = Math.max(1, ...dots.map((d) => d.shown));
  const out: Ball[] = [];
  for (const d of [...dots].sort((a, b) => b.shown - a.shown)) {
    const r = Math.max(Math.min(5, biggest * 0.45), Math.sqrt(d.shown / most) * biggest);
    const { x: want, stair } = along(d.place, all);
    const lo = stair.x + r + 3;
    const hi = stair.x + stair.w - r - 3;
    const x = hi > lo ? Math.min(hi, Math.max(lo, want)) : stair.x + stair.w / 2;
    const near = out.filter((o) => Math.abs(o.x - x) < o.r + r + 2);
    let y = stair.y - r - 3;
    // Up until nothing touches it.
    for (;;) {
      const hit = near.find((o) => (o.x - x) ** 2 + (o.y - y) ** 2 < (o.r + r + 2) ** 2);
      if (!hit) break;
      y = hit.y - Math.sqrt(Math.max(0, (hit.r + r + 2.2) ** 2 - (hit.x - x) ** 2));
    }
    if (y < r + 2 + (stair.id === 'back' || stair.id === 'two' ? sky : 0)) fits = false;
    const was = along(d.was ?? d.place, all);
    out.push({
      ...d,
      x,
      y,
      r,
      fromX: Math.min(width - r, Math.max(r, was.x)),
      fromY: was.stair.y - r - 3,
      move: moveOf(d),
    });
  }
  return { balls: out, fits };
}

export interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}

/**
 * The names that fit: the biggest searches first, each over its ball, never over another ball, a name or what
 * is `kept`.
 */
export function names(
  all: Ball[],
  width: number,
  letter = 7.4,
  most = 5,
  kept: Box[] = [],
): Array<{ q: string; x: number; y: number }> {
  const taken: Box[] = [...kept, ...all.map((b) => ({ l: b.x - b.r, r: b.x + b.r, t: b.y - b.r, b: b.y + b.r }))];
  const out: Array<{ q: string; x: number; y: number }> = [];
  for (const b of all) {
    if (out.length >= most) break;
    const half = (b.q.length * letter) / 2 + 2;
    const x = Math.min(width - half, Math.max(half, b.x));
    const box = { l: x - half, r: x + half, t: b.y - b.r - 21, b: b.y - b.r - 3 };
    if (
      box.t < 0 ||
      box.r - box.l > width * 0.6 ||
      taken.some((o) => o.l < box.r && o.r > box.l && o.t < box.b && o.b > box.t)
    )
      continue;
    taken.push(box);
    out.push({ q: b.q, x, y: b.y - b.r - 8 });
  }
  return out;
}

/** The one search to work on now, in words a beginner can act on. */
export function nextWords(c: Climb): { q: string; title: string; line: string; to: number } | null {
  const n = c.next;
  if (!n) return null;
  const into = { one: 'page one', three: 'the top three', first: 'first place', two: 'page two', back: '' }[n.into];
  const edge = { one: 10, three: 3, first: 1, two: 20, back: 0 }[n.into];
  const left = Math.max(1, Math.round(n.place) - edge);
  return {
    q: n.q,
    to: edge,
    title: `Closest to ${into}`,
    line: left === 1 ? 'One place to go' : `${left} places to go`,
  };
}
