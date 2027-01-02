/** Where a camera stands, and which point of the world is where on the screen. */
export interface Camera {
  /** the point it looks at: across, up, towards us */
  at: readonly [number, number, number];
  /** how far away, how high it looks down (degrees, 90 is straight down), and from which side (degrees) */
  far: number;
  down: number;
  side: number;
  /** the angle it takes in, in degrees */
  wide: number;
  /** moves the picture on the screen, in parts of its width and height */
  shift?: readonly [number, number];
}

export const rad = (d: number) => (d * Math.PI) / 180;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** Slow, fast, slow. */
export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));
export const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);

export type M4 = Float32Array;
function times(a: M4, b: M4): M4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[c * 4 + r] =
        a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  return out;
}
export function eye(c: Camera): [number, number, number] {
  const [d, s] = [rad(c.down), rad(c.side)];
  return [
    c.at[0] + c.far * Math.cos(d) * Math.sin(s),
    c.at[1] + c.far * Math.sin(d),
    c.at[2] + c.far * Math.cos(d) * Math.cos(s),
  ];
}
export function view(c: Camera, ratio: number): M4 {
  const e = eye(c);
  const [d, s] = [rad(c.down), rad(c.side)];
  const [zx, zy, zz] = [Math.cos(d) * Math.sin(s), Math.sin(d), Math.cos(d) * Math.cos(s)];
  const [xx, xz] = [Math.cos(s), -Math.sin(s)];
  const [yx, yy, yz] = [zy * xz, zz * xx - zx * xz, -zy * xx];
  const look = new Float32Array([
    xx,
    yx,
    zx,
    0,
    0,
    yy,
    zy,
    0,
    xz,
    yz,
    zz,
    0,
    -(xx * e[0] + xz * e[2]),
    -(yx * e[0] + yy * e[1] + yz * e[2]),
    -(zx * e[0] + zy * e[1] + zz * e[2]),
    1,
  ]);
  const f = 1 / Math.tan(rad(c.wide) / 2);
  const [near, far] = [c.far * 0.06, c.far * 5];
  const [sx, sy] = c.shift ?? [0, 0];
  const lens = new Float32Array([
    f / ratio,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    -sx * 2,
    -sy * 2,
    (far + near) / (near - far),
    -1,
    0,
    0,
    (2 * far * near) / (near - far),
    0,
  ]);
  return times(lens, look);
}
/** Where a camera sees this spot, in the pixels of a picture this big. */
export function seenAt(
  from: Camera,
  [w, h]: readonly [number, number],
  [x, y, z]: readonly [number, number, number],
): [number, number] {
  const m = view(from, w / h);
  const c = (r: number) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!;
  return [((c(0) / c(3) + 1) / 2) * w, ((1 - c(1) / c(3)) / 2) * h];
}
/** Which spot of the ground (or of a plane this high over it) a camera sees here. */
export function spotAt(
  from: Camera,
  [w, h]: readonly [number, number],
  px: number,
  py: number,
  high = 0,
): [number, number] | null {
  const [d, s] = [rad(from.down), rad(from.side)];
  const [zx, zy, zz] = [Math.cos(d) * Math.sin(s), Math.sin(d), Math.cos(d) * Math.cos(s)];
  const [xx, xz] = [Math.cos(s), -Math.sin(s)];
  const [yx, yy, yz] = [zy * xz, zz * xx - zx * xz, -zy * xx];
  const t = Math.tan(rad(from.wide) / 2);
  const [sx, sy] = from.shift ?? [0, 0];
  const a = ((px / w) * 2 - 1 - sx * 2) * t * (w / h);
  const b = (1 - (py / h) * 2 - sy * 2) * t;
  const [dx, dy, dz] = [xx * a + yx * b - zx, yy * b - zy, xz * a + yz * b - zz];
  if (dy > -1e-4) return null;
  const e = eye(from);
  const k = (high - e[1]) / dy;
  return k > 0 ? [e[0] + dx * k, e[2] + dz * k] : null;
}
/**
 * Where the line from the eye through this spot of the picture meets the land: `high` says how high it is
 * there. null: it meets the sky.
 */
export function meets(
  from: Camera,
  size: readonly [number, number],
  px: number,
  py: number,
  top: number,
  high: (x: number, z: number) => number,
): [number, number] | null {
  const [a, b] = [spotAt(from, size, px, py, top + 1), spotAt(from, size, px, py, 0)];
  if (!b) return null;
  // A line that comes in from the side of the picture may have crossed the top behind us.
  const start = a ?? b;
  const [dx, dz] = [b[0] - start[0], b[1] - start[1]];
  const steps = Math.min(400, Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.6)));
  const at = (k: number) => ({ x: start[0] + dx * k, z: start[1] + dz * k, y: (top + 1) * (1 - k) });
  const under = (k: number) => {
    const p = at(k);
    return p.y <= high(p.x, p.z);
  };
  for (let i = 1; i <= steps; i++) {
    if (!under(i / steps)) continue;
    let [over, below] = [(i - 1) / steps, i / steps];
    for (let j = 0; j < 5; j++) {
      const middle = (over + below) / 2;
      if (under(middle)) below = middle;
      else over = middle;
    }
    const p = at(below);
    return [p.x, p.z];
  }
  return b;
}
/** Somewhere between two cameras. */
export const between = (a: Camera, b: Camera, t: number): Camera => ({
  at: [mix(a.at[0], b.at[0], t), mix(a.at[1], b.at[1], t), mix(a.at[2], b.at[2], t)],
  far: Math.exp(mix(Math.log(a.far), Math.log(b.far), t)),
  down: mix(a.down, b.down, t),
  side: mix(a.side, b.side, t),
  wide: mix(a.wide, b.wide, t),
  shift: [mix(a.shift?.[0] ?? 0, b.shift?.[0] ?? 0, t), mix(a.shift?.[1] ?? 0, b.shift?.[1] ?? 0, t)],
});
