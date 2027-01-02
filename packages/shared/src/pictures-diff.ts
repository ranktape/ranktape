/**
 * Where two pictures differ, as a few boxes a person can look at.
 *
 * The pictures are cut into 8-pixel cells. A pixel counts as changed when one of its colours moved by more
 * than TOLERANCE (smoothed edges of letters move by a little between two drawings of the same thing), and a
 * cell counts when at least SPECK of its pixels changed, so one stray pixel never makes a box. Changed cells
 * up to NEAR cells apart become one box: a new line of text is one place, not forty letters.
 *
 * The function has no outside names (only Math and typed arrays) because the check runs it inside the
 * browser, from its source text, where the pixels already are.
 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function changedBoxes(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  w: number,
  h: number,
): { changed: number; boxes: Box[] } {
  const CELL = 8;
  const TOLERANCE = 40;
  const SPECK = 3;
  const NEAR = 2;
  const cw = Math.ceil(w / CELL);
  const ch = Math.ceil(h / CELL);
  const hot = new Uint16Array(cw * ch);
  let changed = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (
        Math.abs(a[i]! - b[i]!) > TOLERANCE ||
        Math.abs(a[i + 1]! - b[i + 1]!) > TOLERANCE ||
        Math.abs(a[i + 2]! - b[i + 2]!) > TOLERANCE
      ) {
        changed++;
        hot[((y / CELL) | 0) * cw + ((x / CELL) | 0)]!++;
      }
    }
  }
  const seen = new Uint8Array(cw * ch);
  const boxes: Box[] = [];
  for (let start = 0; start < hot.length; start++) {
    if (seen[start] || hot[start]! < SPECK) continue;
    let x0 = cw;
    let y0 = ch;
    let x1 = -1;
    let y1 = -1;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % cw;
      const cy = (c / cw) | 0;
      if (cx < x0) x0 = cx;
      if (cx > x1) x1 = cx;
      if (cy < y0) y0 = cy;
      if (cy > y1) y1 = cy;
      for (let dy = -NEAR; dy <= NEAR; dy++) {
        for (let dx = -NEAR; dx <= NEAR; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const n = ny * cw + nx;
          if (!seen[n] && hot[n]! >= SPECK) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    boxes.push({
      x: x0 * CELL,
      y: y0 * CELL,
      w: Math.min(w, (x1 + 1) * CELL) - x0 * CELL,
      h: Math.min(h, (y1 + 1) * CELL) - y0 * CELL,
    });
  }
  return { changed, boxes };
}

/** Whether two boxes share any pixel. */
export const overlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether `outer` holds all of `inner`, give or take `slack` pixels (a box is drawn on whole cells). */
export const holds = (outer: Box, inner: Box, slack = 0): boolean =>
  outer.x <= inner.x + slack &&
  outer.y <= inner.y + slack &&
  outer.x + outer.w >= inner.x + inner.w - slack &&
  outer.y + outer.h >= inner.y + inner.h - slack;
