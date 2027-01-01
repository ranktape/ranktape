export const WEBSITES = 126_131_366;
const CURVE = [
  6.62, 6.58, 6.51, 6.34, 6.27, 6.2, 6.08, 5.73, 5.57, 5.41, 5.27, 5.06, 4.9, 4.64, 4.47, 4.29, 4.09, 3.93, 3.82, 3.62,
  3.45, 3.29, 3.14, 3.03, 2.92, 2.79, 2.58, 2.37, 2.17, 2.0, 1.81, 1.63, 1.46, 1.3, 1.16, 1.02, 0.91, 0.77, 0.61, 0.46,
  0.34, 0.26, 0.15, 0.09, 0.05, 0.02, 0.0, 0.0, 0.0,
];

export const depth = (place: number): number =>
  Math.min(1, Math.max(0, Math.log(Math.max(1, place)) / Math.log(WEBSITES)));

export function strength(at: number): number {
  const x = Math.min(1, Math.max(0, at)) * (CURVE.length - 1);
  const i = Math.min(CURVE.length - 2, Math.floor(x));
  return CURVE[i]! + (CURVE[i + 1]! - CURVE[i]!) * (x - i);
}

const smooth = (t: number) => t * t * (3 - 2 * t);
function corner(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x: number, y: number): number {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [smooth(x - ix), smooth(y - iy)];
  const top = corner(ix, iy) + (corner(ix + 1, iy) - corner(ix, iy)) * fx;
  const low = corner(ix, iy + 1) + (corner(ix + 1, iy + 1) - corner(ix, iy + 1)) * fx;
  return top + (low - top) * fy;
}
function ridges(x: number, y: number, times: number): number {
  let [sum, size, all] = [0, 1, 0];
  for (let i = 0; i < times; i++) {
    const n = 1 - Math.abs(noise(x, y) * 2 - 1);
    sum += n * n * size;
    all += size;
    size *= 0.5;
    [x, y] = [x * 2.03 + 17.1, y * 2.03 + 9.7];
  }
  return sum / all;
}

export interface Spot {
  x: number;
  z: number;
  h: number;
}

export interface Shape {
  readonly wide: number;
  readonly deep: number;
  readonly apart: number;
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float32Array;
  readonly top: number;
  readonly mine?: Uint8Array;
  cell(x: number, z: number): [number, number];
  high(x: number, z: number): number;
}

export class Terrain implements Shape {
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float32Array;
  readonly top: number;
  constructor(
    readonly wide: number,
    readonly deep: number,
    readonly apart: number,
    private reach: readonly [number, number],
    tall: number,
    private cut = 0.62,
    private middle: readonly [number, number] = [0, 0],
  ) {
    this.cols = Math.ceil(wide / apart / 2) * 2;
    this.rows = Math.ceil(deep / (apart * 0.8660254) / 2) * 2;
    this.heights = new Float32Array(this.cols * this.rows);
    let top = 0;
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) {
        const [x, z] = this.spotOf(c, r);
        const edge = Math.min(1, Math.min(wide / 2 - Math.abs(x), deep / 2 - Math.abs(z)) / 15);
        if (edge <= 0) continue;
        const dot = corner(c + 7, r + 3) < edge * edge * 0.9 ? 0.1 : 0;
        const own = 1 + (corner(c + 91, r + 17) - 0.5) * 0.026;
        const up = strength(this.depthAt(x, z)) * tall * smooth(edge) * own;
        const h = up < 0.2 ? dot : up;
        this.heights[r * this.cols + c] = h;
        if (h > top) top = h;
      }
    this.top = top;
  }
  private depthAt(x: number, z: number): number {
    const [dx, dz] = [(x - this.middle[0]) / this.reach[0], (z - this.middle[1]) / this.reach[1]];
    const r = Math.hypot(dx, dz);
    const a = r > 1e-6 ? [dx / r, dz / r] : [1, 0];
    const ridge = ridges(a[0]! * 0.9 + dx * 1.9 + 40, a[1]! * 0.9 + dz * 1.9 + 40, 5);
    const bend = 1 + (0.42 - ridge) * this.cut;
    return r * (1 + (bend - 1) * smooth(Math.min(1, r * 3.2)));
  }
  private spotOf(c: number, r: number): [number, number] {
    const [i, j] = [c - this.cols / 2, r - this.rows / 2];
    return [(i + (Math.abs(j) % 2) * 0.5) * this.apart, j * this.apart * 0.8660254];
  }
  cell(x: number, z: number): [number, number] {
    const j = Math.round(z / (this.apart * 0.8660254));
    return [Math.round(x / this.apart - (Math.abs(j) % 2) * 0.5) + this.cols / 2, j + this.rows / 2];
  }
  high(x: number, z: number): number {
    const [c, r] = this.cell(x, z);
    return c < 0 || r < 0 || c >= this.cols || r >= this.rows ? 0 : this.heights[r * this.cols + c]!;
  }
  near(x: number, z: number): Spot {
    const [c, r] = this.cell(x, z);
    const [nx, nz] = this.spotOf(c, r);
    return { x: nx, z: nz, h: this.high(nx, nz) };
  }
  spot(place: number | null): Spot {
    if (place === null) return this.near(-this.wide * 0.3, this.deep * 0.34);
    const want = depth(place);
    const [cx, cz] = this.middle;
    let best = { x: cx, z: cz, off: 9 };
    for (let z = cz; z < this.deep / 2 - 3; z += 0.8)
      for (let x = -this.wide / 2 + 3; x < this.wide / 2 - 3; x += 0.8) {
        const [dx, dz] = [(x - cx) / this.reach[0], (z - cz) / this.reach[1]];
        const off = Math.abs(this.depthAt(x, z) - want) + 0.02 * Math.abs(Math.atan2(dx + 0.32 * dz, dz));
        if (off < best.off) best = { x, z, off };
      }
    return this.near(best.x, best.z);
  }
}

export const theMountain = (phone: boolean, apart = phone ? 0.6 : 0.52): Terrain =>
  phone
    ? new Terrain(96, 92, apart, [38, 40], 5.8, 0.62, [0, -2])
    : new Terrain(150, 118, apart, [62, 50], 6.9, 0.62, [0, -4]);
