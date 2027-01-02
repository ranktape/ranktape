/** What stands over the tape measure of the web (Tape.tsx), and how much of it is on the table. */

/**
 * How much of the tape is on the table: far enough for everybody who matters here, never less than 40 nor
 * more than 100.
 */
export function reach(strengths: number[]): number {
  const far = Math.max(0, ...strengths);
  return Math.min(100, Math.max(40, Math.ceil((far + 4) / 10) * 10));
}

export interface Box {
  key: string;
  /** where its stem stands, in pixels */
  x: number;
  /** how far it reaches to the left and to the right of its stem */
  left: number;
  right: number;
}

/**
 * Rows of names over the tape, so that none lies on another and none runs off the end. The ones given first
 * take the lowest row they fit in; row 0 lies on the tape.
 */
export function rows(boxes: Box[], width: number, gap = 14): Map<string, { row: number; shift: number }> {
  const taken: Array<Array<[number, number]>> = [];
  const out = new Map<string, { row: number; shift: number }>();
  for (const b of boxes) {
    const over = b.x + b.right - width;
    const shift = over > 0 ? -Math.min(over, b.x - b.left) : Math.max(0, b.left - b.x);
    const from = b.x - b.left + shift - gap / 2;
    const to = b.x + b.right + shift + gap / 2;
    let row = 0;
    while (taken[row]?.some(([a, z]) => from < z && to > a)) row++;
    (taken[row] ??= []).push([from, to]);
    out.set(b.key, { row, shift });
  }
  return out;
}
