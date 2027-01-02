/**
 * The sieve's picture, as sums only: where a search sits, how it falls, and where it comes to rest. Sieve.tsx
 * draws it.
 *
 * Every grain is moved by what it is doing now (held, falling, lying, rising), never by a timeline, so a
 * second press while the first is still falling simply changes its mind in the air.
 */

export interface Pit {
  left: number;
  right: number;
  /** the heap may not grow higher than this */
  top: number;
  floor: number;
}

export interface Grain {
  /** its place when it stays */
  hx: number;
  hy: number;
  /** its place in the heap when it doesn't */
  rx: number;
  ry: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  stays: boolean;
  /** seconds before it lets go */
  wait: number;
  /** crossed the mesh on this fall */
  through: boolean;
  lying: boolean;
}

/** The place a grain never goes past on the right: Google's list goes on, but nobody reads it there. */
const LAST_PLACE = 90;
/**
 * Where each stretch of places begins, and how much of the width lies before it. On a phone the far ones need
 * room for their names.
 */
const EDGE = [1, 3.5, 20.5, 40.5, LAST_PLACE];
const WIDE = [0, 0.27, 0.665, 0.83, 1];
const NARROW = [0, 0.23, 0.6, 0.81, 1];
/** Places stretched so that the first ones, where a step means most, have most of the room. 0 to 1. */
export function across(place: number, narrow = false): number {
  const p = Math.max(1, Math.min(LAST_PLACE, place));
  const i = p >= EDGE[3]! ? 3 : p >= EDGE[2]! ? 2 : p >= EDGE[1]! ? 1 : 0;
  const at = narrow ? NARROW : WIDE;
  return at[i]! + (Math.log(p / EDGE[i]!) / Math.log(EDGE[i + 1]! / EDGE[i]!)) * (at[i + 1]! - at[i]!);
}
/**
 * Times shown, 0 at `least` and 1 at `most`, each step ten times the last: one search shown very often must
 * not flatten all the others.
 */
export const upward = (shown: number, least: number, most: number): number => {
  const [from, to] = [Math.log(Math.max(1, least)), Math.log(Math.max(10, least * 4, most))];
  return Math.max(0, Math.min(1, (Math.log(Math.max(1, shown)) - from) / (to - from)));
};

/**
 * The same small nudge for the same search every time, -1 to 1: searches shown once or twice would sit on one
 * another.
 */
export function nudge(q: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < q.length; i++) h = Math.imul(h ^ q.charCodeAt(i), 16777619);
  return ((h >>> 0) % 2001) / 1000 - 1;
}

const PITCH = 8;

/** One row lies in the hollows of the row under it, so it takes a little less height than width. */
const ROW = 0.87;

/**
 * Where fallen grains lie: each drops into the heap under it and rolls down while its neighbour is lower, the
 * way sand does. The more there are the smaller they are drawn, so however many fall, the heap keeps inside
 * its pit.
 */
export function pile(from: number[], pit: Pit): { pitch: number; at: Array<[x: number, y: number]> } {
  const w = Math.max(1, pit.right - pit.left);
  const h = Math.max(1, pit.floor - pit.top);
  const n = from.length;
  let pitch = Math.min(PITCH, h);
  // Half a grain is kept free at the side, for the rows that lie between two others.
  const colsAt = (p: number) => Math.max(1, Math.floor(w / p - 0.5));
  const rowsAt = (p: number) => Math.max(1, Math.floor((h / p - 1) / ROW) + 1);
  while (colsAt(pitch) * rowsAt(pitch) < n && pitch > 0.5) pitch *= 0.94;
  const cols = colsAt(pitch);
  const rows = rowsAt(pitch);
  const high = new Int32Array(cols);
  const side = (w - (cols + 0.5) * pitch) / 2;
  const at = from.map((x, i): [number, number] => {
    let c = Math.max(0, Math.min(cols - 1, Math.floor((x - pit.left - side) / pitch)));
    for (;;) {
      const l = c > 0 ? high[c - 1]! : Infinity;
      const r = c < cols - 1 ? high[c + 1]! : Infinity;
      const low = Math.min(l, r);
      if (low >= high[c]! && high[c]! < rows) break;
      if (low < high[c]!) {
        // Rolls to the lower side; when both are as low, one way and then the other.
        c += l < r || (l === r && i % 2) ? -1 : 1;
        continue;
      }
      // Full here and on both sides: the nearest column with room.
      let far = 1;
      while (!((high[c - far] ?? rows) < rows) && !((high[c + far] ?? rows) < rows) && far < cols) far++;
      if (far >= cols) break;
      c += (high[c - far] ?? rows) < rows ? -far : far;
      break;
    }
    const row = Math.min(high[c]!, rows - 1);
    high[c]!++;
    return [pit.left + side + (c + 0.5 + (row % 2) / 2) * pitch, pit.floor - (0.5 + row * ROW) * pitch];
  });
  return { pitch, at };
}

const GRAVITY = 2600;
const SPRING = 200;
const DAMP = 2 * Math.sqrt(SPRING);
const near = (a: number, b: number, by = 0.25) => Math.abs(a - b) < by;

export interface Look {
  /** the line grains fall through */
  mesh: number;
  /** how big one is in its place, and in the heap */
  big: number;
  small: number;
}

/**
 * One moment for one grain. True while it still has somewhere to go. `pluck` hears where it went through the
 * mesh.
 */
export function step(g: Grain, dt: number, look: Look, pluck?: (x: number) => void): boolean {
  if (g.wait > 0) {
    g.wait -= dt;
    return true;
  }
  const size = !g.stays && g.y > look.mesh ? look.small : look.big;
  g.r += (size - g.r) * Math.min(1, dt * 18);
  if (g.stays) {
    g.lying = false;
    g.through = false;
    g.vx += (SPRING * (g.hx - g.x) - DAMP * g.vx) * dt;
    g.vy += (SPRING * (g.hy - g.y) - DAMP * g.vy) * dt;
    g.x += g.vx * dt;
    g.y += g.vy * dt;
    if (near(g.x, g.hx) && near(g.y, g.hy) && near(g.vx, 0, 4) && near(g.vy, 0, 4) && near(g.r, size, 0.1)) {
      [g.x, g.y, g.vx, g.vy, g.r] = [g.hx, g.hy, 0, 0, size];
      return false;
    }
    return true;
  }
  if (!g.lying) {
    g.vy += GRAVITY * dt;
    g.y += g.vy * dt;
    if (!g.through && g.y >= look.mesh) {
      g.through = true;
      pluck?.(g.x);
    }
    if (g.y >= g.ry && g.through) {
      g.y = g.ry;
      // One small hop, then it lies still.
      g.vy = g.vy > 260 ? -g.vy * 0.16 : 0;
      if (!g.vy) g.lying = true;
    }
  } else g.y += (g.ry - g.y) * Math.min(1, dt * 14);
  if (g.through) g.x += (g.rx - g.x) * Math.min(1, dt * 11);
  if (g.lying && near(g.x, g.rx) && near(g.y, g.ry) && near(g.r, size, 0.1)) {
    [g.x, g.y, g.vx, g.vy, g.r] = [g.rx, g.ry, 0, 0, size];
    return false;
  }
  return true;
}

/**
 * Straight to where it belongs: for a person who asked for less motion, and for a picture that changed its
 * size.
 */
export function jump(g: Grain, look: Look): void {
  [g.x, g.y] = g.stays ? [g.hx, g.hy] : [g.rx, g.ry];
  [g.vx, g.vy, g.wait] = [0, 0, 0];
  g.r = g.stays ? look.big : look.small;
  g.through = g.lying = !g.stays;
}

/** The searches the server marked, from its bits: one for each dot, in their order. */
export function marked(on: string, n: number): boolean[] {
  const b = atob(on);
  return Array.from({ length: n }, (_, i) => Boolean((b.charCodeAt(i >> 3) || 0) & (1 << (i & 7))));
}
