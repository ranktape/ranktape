/**
 * Where the names go on a chart of dots: beside their own dot, and never on another one, on another name or
 * over the edge.
 */
export interface Dot {
  key: string;
  x: number;
  y: number;
}
export interface Label {
  key: string;
  text: string;
  x: number;
  y: number;
  anchor: 'middle' | 'start' | 'end';
}

const LETTER = 8.4;
const UP = 13;
const DOT = 7;
const SHORT = 30;

/**
 * `wanted` is in order of importance. A name that fits nowhere is left out: the dot says it when it is
 * pointed at.
 */
export function placeLabels(wanted: Dot[], dots: Dot[], edge: { left: number; right: number }, most = 3): Label[] {
  const out: Label[] = [];
  const taken: Array<[number, number, number, number]> = [];
  for (const d of wanted) {
    if (out.length >= most) break;
    const text = d.key.length > SHORT ? `${d.key.slice(0, SHORT - 1)}…` : d.key;
    const wide = text.length * LETTER;
    const spots: Array<Omit<Label, 'key' | 'text'>> = [
      { x: d.x, y: d.y - UP, anchor: 'middle' },
      { x: d.x + 12, y: d.y + 5, anchor: 'start' },
      { x: d.x - 12, y: d.y + 5, anchor: 'end' },
      { x: d.x, y: d.y + UP + 12, anchor: 'middle' },
    ];
    for (const s of spots) {
      const from = s.anchor === 'middle' ? s.x - wide / 2 : s.anchor === 'start' ? s.x : s.x - wide;
      const box: [number, number, number, number] = [from, s.y - 13, from + wide, s.y + 4];
      if (box[0] < edge.left || box[2] > edge.right) continue;
      if (
        dots.some(
          (o) =>
            o.key !== d.key && o.x > box[0] - DOT && o.x < box[2] + DOT && o.y > box[1] - DOT && o.y < box[3] + DOT,
        )
      )
        continue;
      if (taken.some((t) => box[0] < t[2] + 10 && box[2] > t[0] - 10 && box[1] < t[3] + 4 && box[3] > t[1] - 4))
        continue;
      taken.push(box);
      out.push({ key: d.key, text, ...s });
      break;
    }
  }
  return out;
}
