/**
 * People coming and going, on the dashboard's Earth. Somebody arrives: a rock from space burns in and strikes
 * exactly where they are; a shockwave runs over the ground and sparks fly. Somebody leaves: their light goes
 * back up into space.
 *
 * Everything stands in the planet's own space, not on the screen: the rock really comes closer, the wave
 * bends over the ground, and both stay on their place while the planet turns under them. Drawn with plain
 * WebGL, no pictures, no library.
 */

type V3 = [number, number, number];
interface ImpactView {
  /** the box in CSS px, and device px per CSS px */
  w: number;
  h: number;
  dpr: number;
  /** the planet's own directions to the world's (column-major), and the world to the screen */
  model: Float32Array;
  pv: Float32Array;
  /** how far the camera stands from the planet's middle, in planet radii */
  dist: number;
  /** the planet's radius on screen, CSS px */
  r: number;
  now: number;
}
export interface EarthImpacts {
  /** what goes on behind the planet: before it is drawn */
  under(v: ImpactView): void;
  /** what goes on in front of it: after it */
  over(v: ImpactView): void;
  /** the wave alone, for a computer that can't keep up */
  light: boolean;
  /** something is moving: keep drawing */
  busy(): boolean;
  /**
   * a rock that sets out in `wait` ms and strikes this place (its direction from the planet's middle) `ms`
   * later
   */
  strike(at: V3, wait: number, ms: number, struck: () => void): void;
  /** a light that leaves from this place */
  leave(at: V3): void;
  /** a ring on the ground: a sale (green), or anything smaller (white) */
  ring(at: V3, kind: 'money' | 'click'): void;
  dispose(): void;
}
export type ImpactMaker = (gl: WebGLRenderingContext, wake: () => void) => EarthImpacts;

/** The wave, the sparks and the last glow on the ground. */
const AFTER_MS = 1900;
const LEAVE_MS = 950;
const BURN_OUT_MS = 320;
const RING_MS = 1300;
/**
 * Rocks in the air at once. More than that is a crowd: the rest arrive with their wave only, and past that
 * they simply arrive.
 */
const MOST_ROCKS = 6;
const MOST_WAVES = 18;
const SPARKS = 44;
/** Where a rock is first seen, in planet radii from the ground. */
const SKY = 1.55;

const NOISE = `
float h2(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { return n2(p) * 0.55 + n2(p * 2.03 + 7.1) * 0.29 + n2(p * 4.11 + 3.7) * 0.16; }
// as hot as things get, from a dull ember to white
vec3 heat(float h) {
  vec3 c = mix(vec3(0.42, 0.07, 0.05), vec3(1.0, 0.35, 0.12), smoothstep(0.02, 0.38, h));
  c = mix(c, vec3(1.0, 0.72, 0.48), smoothstep(0.34, 0.72, h));
  return mix(c, vec3(1.0, 0.98, 0.95), smoothstep(0.66, 1.05, h));
}
// a light that is only light: the colour of our own air
vec3 cool(float h) {
  vec3 c = mix(vec3(0.16, 0.34, 0.86), vec3(0.45, 0.7, 1.0), smoothstep(0.02, 0.45, h));
  return mix(c, vec3(1.0), smoothstep(0.45, 1.0, h));
}`;

/** The burning air: a strip from the end of the tail to just before the head, in steps of its own half width. */
const FIRE_VS = `
attribute vec2 aP;
uniform vec2 uHead; uniform vec2 uTail; uniform vec2 uSize; uniform float uWide;
varying vec2 vP;
void main() {
  vec2 along = uHead - uTail;
  float len = max(1.0, length(along));
  vec2 dir = along / len;
  float x = mix(-len - uWide * 0.4, uWide * 1.1, aP.x);
  vP = vec2(x / uWide, aP.y);
  vec2 at = uHead + dir * x + vec2(-dir.y, dir.x) * aP.y * uWide;
  gl_Position = vec4(at / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;
const FIRE_FS = `
precision highp float;
uniform float uT; uniform float uLen; uniform float uA; uniform float uWarm;
varying vec2 vP;
${NOISE}
void main() {
  float back = clamp(-vP.x / uLen, 0.0, 1.0);
  float behind = smoothstep(0.35, -0.15, vP.x);
  // the flames run backwards along the tail, and lick outwards the further they are from the rock
  float n = fbm(vec2(vP.x * 0.62 + uT * 11.0, vP.y * 2.3 + uT * 0.7));
  float lick = (n - 0.5) * mix(0.16, 0.62, back) * uWarm;
  float y = abs(vP.y + lick);
  float w = mix(0.34, 0.1, pow(back, 0.6));
  float fade = pow(1.0 - back, 1.7);
  float flame = smoothstep(w, 0.0, y) * fade * behind * mix(1.0, 0.45 + 1.1 * n, uWarm);
  float core = exp(-vP.y * vP.y * mix(46.0, 150.0, back)) * pow(1.0 - back, 2.6) * behind;
  float d = length(vP);
  // the air pressed together in front of it glows brightest
  float bow = exp(-pow((d - 0.36) / 0.1, 2.0)) * smoothstep(-0.1, 0.8, vP.x / max(d, 0.001)) * uWarm * uA * uA * uA;
  float head = exp(-d * d * mix(34.0, 12.0, uWarm));
  float h = flame * 0.72 + core * 0.62 + bow * 0.8 + head * 0.85;
  float halo = exp(-d * d * 2.6) * 0.32 + exp(-vP.y * vP.y * 5.0) * fade * 0.16 * behind;
  halo *= 1.0 - smoothstep(0.72, 1.0, abs(vP.y));
  halo *= 1.0 - smoothstep(0.7, 1.08, vP.x);
  float a = clamp(h * 1.25, 0.0, 1.0) * uA;
  vec3 c = mix(cool(h), heat(h), uWarm) * a + mix(vec3(0.3, 0.5, 1.0), vec3(1.0, 0.42, 0.2), uWarm * 0.75) * halo * uA;
  gl_FragColor = vec4(c, a * 0.92);
}`;

/** The rock: solid, uneven, turning, lit by the sun on one side and glowing where it meets the air. */
const ROCK_VS = `
attribute vec2 aP;
uniform vec2 uAt; uniform vec2 uSize; uniform float uR;
varying vec2 vP;
void main() { vP = aP; gl_Position = vec4((uAt + aP * uR) / uSize * 2.0 - 1.0, 0.0, 1.0); }`;
const ROCK_FS = `
precision highp float;
uniform float uT; uniform float uSeed; uniform vec3 uGo; uniform float uA; uniform float uPx;
varying vec2 vP;
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
vec3 turned(vec3 p) {
  float a = uT * 3.1 + uSeed, b = uT * 1.7 + uSeed * 2.0;
  p.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xz;
  p.yz = mat2(cos(b), sin(b), -sin(b), cos(b)) * p.yz;
  return p;
}
float shape(vec3 p) {
  p = turned(p);
  return (length(p * vec3(1.0, 1.24, 0.9)) - 0.72 + (n3(p * 2.3 + uSeed) - 0.5) * 0.42 + (n3(p * 5.7 + uSeed) - 0.5) * 0.13) * 0.62;
}
void main() {
  vec3 at = vec3(vP, 1.15);
  float near = 1.0;
  float d = 1.0;
  for (int i = 0; i < 20; i++) {
    d = shape(at);
    near = min(near, d);
    if (d < 0.012 || at.z < -1.0) break;
    at.z -= max(d, 0.012);
  }
  float edge = 1.0 - smoothstep(0.0, uPx, near - 0.012);
  if (edge < 0.01) discard;
  vec2 e = vec2(0.05, 0.0);
  vec3 n = normalize(vec3(shape(at + e.xyy) - shape(at - e.xyy), shape(at + e.yxy) - shape(at - e.yxy), shape(at + e.yyx) - shape(at - e.yyx)));
  vec3 p = turned(at);
  float grain = n3(p * 7.0 + 4.0);
  float sun = max(0.0, dot(n, normalize(vec3(-0.5, 0.7, 0.6))));
  vec3 c = vec3(0.2, 0.17, 0.16) * (0.55 + 0.75 * grain) * (0.22 + 1.5 * sun);
  // where it meets the air it glows, and through the cracks
  float front = smoothstep(-0.35, 1.0, dot(n, uGo));
  float crack = smoothstep(0.075, 0.0, abs(n3(p * 3.4 + 9.0) - 0.5)) * (0.35 + 0.65 * front);
  c += vec3(1.0, 0.33, 0.1) * (front * 1.05 + crack * 1.1) + vec3(1.0, 0.72, 0.5) * pow(front, 3.0) * 0.95;
  gl_FragColor = vec4(min(c, vec3(1.0)), 1.0) * edge * uA;
}`;

/** The ground around a place: a round sheet that bends with the planet. */
const WAVE_VS = `
attribute vec2 aAt;
uniform mat4 uModel; uniform mat4 uPv; uniform vec3 uN; uniform vec3 uS; uniform vec3 uE; uniform float uReach; uniform float uDist;
varying vec2 vQ; varying float vFace;
void main() {
  vec3 side = uS * cos(aAt.y) + uE * sin(aAt.y);
  float far = aAt.x * uReach;
  vec3 p = uN * cos(far) + side * sin(far);
  vec4 w = uModel * vec4(p, 1.0);
  vFace = dot(w.xyz, normalize(vec3(0.0, 0.0, uDist) - w.xyz));
  vQ = aAt.x * vec2(cos(aAt.y), sin(aAt.y));
  gl_Position = uPv * vec4(w.xyz * 1.003, 1.0);
}`;
const WAVE_FS = `
precision highp float;
uniform float uAge; uniform float uKind; uniform float uSeed;
varying vec2 vQ; varying float vFace;
${NOISE}
void main() {
  float a = length(vQ);
  float n = fbm(vQ * 5.0 + uSeed);
  float seen = smoothstep(0.0, 0.16, vFace);
  vec3 c = vec3(0.0);
  float cover = 0.0;
  if (uKind < 0.5) {
    // a strike. The first wave leaves at once and slows down; a second, softer one follows.
    float f1 = 0.96 * (1.0 - exp(-uAge * 3.6));
    float k1 = pow(clamp(1.0 - uAge / 1.15, 0.0, 1.0), 1.6);
    float r1 = exp(-pow((a - f1 + (n - 0.5) * 0.045) / mix(0.022, 0.05, min(1.0, uAge)), 2.0)) * k1;
    float t2 = max(0.0, uAge - 0.13);
    float f2 = 0.62 * (1.0 - exp(-t2 * 3.0));
    float r2 = exp(-pow((a - f2) / 0.03, 2.0)) * pow(clamp(1.0 - t2 / 0.95, 0.0, 1.0), 2.0) * 0.55 * step(0.001, t2);
    // the air pushed out ahead of it, still lit
    float dust = smoothstep(f1, f1 * 0.45, a) * smoothstep(0.0, f1, a) * k1 * 0.3 * (0.5 + n);
    // the ground itself: white, then an ember, then gone
    float cold = 1.0 - exp(-uAge * 2.1);
    float hot = exp(-a * a * mix(130.0, 420.0, cold)) * (1.0 - smoothstep(0.75, 1.85, uAge)) * mix(1.25, 0.5 + 0.55 * n, cold);
    float veins = smoothstep(0.09, 0.0, abs(n - 0.5)) * exp(-a * a * 60.0) * (1.0 - smoothstep(0.4, 1.5, uAge)) * 0.85;
    float flash = min(1.0, exp(-a * a * 13.0) * exp(-uAge * 12.0) * 1.25);
    float h = hot + veins;
    c = heat(h) * clamp(h * 1.3, 0.0, 1.0) + vec3(1.0, 0.9, 0.82) * (r1 + r2) + vec3(1.0, 0.62, 0.42) * dust + vec3(1.0, 0.86, 0.74) * flash;
    cover = clamp(h * 1.2 + r1 * 0.7 + r2 * 0.6 + dust * 0.3 + flash * 0.9, 0.0, 1.0);
  } else if (uKind < 1.5) {
    // somebody goes: the ground gives its light back, inwards
    float k = clamp(uAge / 0.42, 0.0, 1.0);
    float f = 0.5 * (1.0 - k * k);
    float r = exp(-pow((a - f) / 0.03, 2.0)) * (0.25 + 0.75 * k) * (1.0 - smoothstep(0.42, 0.7, uAge));
    float g = exp(-a * a * 90.0) * smoothstep(0.1, 0.4, uAge) * (1.0 - smoothstep(0.42, 0.85, uAge));
    c = vec3(0.72, 0.86, 1.0) * r + vec3(0.9, 0.96, 1.0) * g;
    cover = (r + g) * 0.6;
  } else {
    // a sale (two rings, ours: green) or a press on a link (one, white)
    bool sale = uKind < 2.5;
    float f = 0.7 * (1.0 - exp(-uAge * 3.0));
    float k = pow(clamp(1.0 - uAge / 1.2, 0.0, 1.0), 1.4);
    float r = exp(-pow((a - f) / 0.028, 2.0)) * k;
    float late = max(0.0, uAge - 0.18);
    if (sale) r += exp(-pow((a - 0.7 * (1.0 - exp(-late * 3.0))) / 0.024, 2.0)) * k * 0.7 * step(0.001, late);
    c = (sale ? vec3(0.36, 1.0, 0.62) : vec3(0.92, 0.96, 1.0)) * r;
    cover = r * 0.7;
  }
  gl_FragColor = vec4(c, cover) * seen;
}`;

/** What is thrown up: each spark flies its own way, falls back, and cools. */
const SPARK_VS = `
attribute vec4 aLot; attribute vec2 aP;
uniform mat4 uModel; uniform mat4 uPv; uniform vec3 uN; uniform vec3 uS; uniform vec3 uE; uniform vec2 uSize; uniform float uAge; uniform float uThick; uniform float uScale;
varying float vHot; varying float vX;
vec3 fly(float t) {
  vec3 side = uS * cos(aLot.x) + uE * sin(aLot.x);
  float slow = (1.0 - exp(-t * 2.4)) / 2.4;
  float up = (0.42 + 0.8 * aLot.z) * slow - 0.42 * t * t;
  return uN * (1.0 + max(0.0, up) * uScale) + side * (0.12 + 0.62 * aLot.y) * slow * uScale;
}
void main() {
  float life = 0.45 + 0.75 * aLot.w;
  float k = uAge / life;
  vec4 a = uPv * vec4((uModel * vec4(fly(max(0.0, uAge - 0.055)), 1.0)).xyz, 1.0);
  vec4 b = uPv * vec4((uModel * vec4(fly(uAge), 1.0)).xyz, 1.0);
  vec2 sa = a.xy / a.w * uSize * 0.5, sb = b.xy / b.w * uSize * 0.5;
  vec2 d = sb - sa; float len = length(d);
  d = len > 0.01 ? d / len : vec2(0.0, 1.0);
  vec4 at = aP.x < 0.5 ? a : b;
  vec2 off = vec2(-d.y, d.x) * aP.y * uThick * (0.6 + 0.8 * aLot.w) + d * (aP.x < 0.5 ? -0.5 : 0.5) * uThick;
  at.xy += off / (uSize * 0.5) * at.w;
  vHot = k < 1.0 ? 1.0 - k : 0.0;
  vX = aP.y;
  gl_Position = k < 1.0 ? at : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const SPARK_FS = `
precision highp float;
varying float vHot; varying float vX;
${NOISE}
void main() {
  float a = (1.0 - vX * vX) * min(1.0, vHot * 2.2);
  gl_FragColor = vec4(heat(0.08 + vHot * 0.8) * a, a * 0.95);
}`;

interface Program {
  p: WebGLProgram;
  a: Record<string, number>;
  u: Record<string, WebGLUniformLocation | null>;
}
interface Rock {
  at: V3;
  t0: number;
  ms: number;
  /** where it comes from: chosen when it is first seen, in the world's directions */
  from: V3 | null;
  seed: number;
  /** null once it has struck: its tail still burns out */
  struck: (() => void) | null;
}
interface Light {
  at: V3;
  t0: number;
  to: V3 | null;
}
interface Wave {
  at: V3;
  t0: number;
  kind: 0 | 1 | 2 | 3;
  ms: number;
  seed: number;
}

const turn = (m: Float32Array, v: V3): V3 => [
  m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
  m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
  m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];
const unit = (v: V3): V3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Two directions along the ground at a place, square to each other. */
export function ground(n: V3): [V3, V3] {
  const s = unit(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n));
  return [s, cross(n, s)];
}
/** How far a rock still has to go, of the whole way (1) to the ground (0): it is fastest when it strikes. */
export const left = (k: number): number => 1 - Math.min(1, Math.max(0, k)) ** 1.45;

/** Pass it to the Earth as `impacts`. */
export const impacts: ImpactMaker = (gl, wake) => {
  let rocks: Rock[] = [];
  let lights: Light[] = [];
  let waves: Wave[] = [];

  const program = (vs: string, fs: string): Program => {
    const p = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error('Impact shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error('Impact program: ' + gl.getProgramInfoLog(p));
    const names = (kind: string, src: string) =>
      [...src.matchAll(new RegExp(`${kind} \\w+ (\\w+);`, 'g'))].map((m) => m[1]!);
    return {
      p,
      a: Object.fromEntries(names('attribute', vs).map((n) => [n, gl.getAttribLocation(p, n)])),
      u: Object.fromEntries(names('uniform', vs + fs).map((n) => [n, gl.getUniformLocation(p, n)])),
    };
  };
  const fire = program(FIRE_VS, FIRE_FS);
  const rock = program(ROCK_VS, ROCK_FS);
  const wave = program(WAVE_VS, WAVE_FS);
  const spark = program(SPARK_VS, SPARK_FS);

  const buffer = (data: Float32Array | Uint16Array, target: number = gl.ARRAY_BUFFER) => {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data as BufferSource, gl.STATIC_DRAW);
    return b;
  };
  const strip = buffer(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]));
  const box = buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
  const RINGS = 22,
    SLICES = 48;
  const sheet: number[] = [];
  const order: number[] = [];
  for (let i = 0; i <= RINGS; i++) for (let j = 0; j <= SLICES; j++) sheet.push(i / RINGS, (j / SLICES) * Math.PI * 2);
  for (let i = 0; i < RINGS; i++)
    for (let j = 0; j < SLICES; j++) {
      const a = i * (SLICES + 1) + j,
        b = a + SLICES + 1;
      order.push(a, b, a + 1, a + 1, b, b + 1);
    }
  const sheetAt = buffer(new Float32Array(sheet));
  const sheetOrder = buffer(new Uint16Array(order), gl.ELEMENT_ARRAY_BUFFER);
  const lots: number[] = [];
  for (let i = 0; i < SPARKS; i++) {
    const lot = [((i + Math.random()) / SPARKS) * Math.PI * 2, Math.random(), Math.random(), Math.random()];
    for (const [x, y] of [
      [0, -1],
      [0, 1],
      [1, -1],
      [1, -1],
      [0, 1],
      [1, 1],
    ])
      lots.push(...lot, x!, y!);
  }
  const sparkAt = buffer(new Float32Array(lots));

  const read = (loc: number, b: WebGLBuffer | null, size: number, stride = 0, at = 0) => {
    if (loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, at);
  };
  const off = (P: Program) => Object.values(P.a).forEach((loc) => loc >= 0 && gl.disableVertexAttribArray(loc));
  /**
   * A point of the world on the screen: device px from the bottom left, and how many of them one planet
   * radius is there.
   */
  const see = (v: ImpactView, p: V3) => {
    const m = v.pv;
    const X = m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!;
    const Y = m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!;
    const W = Math.max(0.05, m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!);
    return {
      x: ((X / W + 1) / 2) * v.w * v.dpr,
      y: ((Y / W + 1) / 2) * v.h * v.dpr,
      one: (m[5]! * v.h * v.dpr) / 2 / W,
    };
  };
  const facing = (v: ImpactView, p: V3) => {
    const c = unit([-p[0], -p[1], v.dist - p[2]]);
    return p[0] * c[0] + p[1] * c[1] + p[2] * c[2];
  };
  const away = (p: V3, d: V3, far: number): V3 => [p[0] + d[0] * far, p[1] + d[1] * far, p[2] + d[2] * far];

  const burn = (
    v: ImpactView,
    head: { x: number; y: number },
    tail: { x: number; y: number },
    wide: number,
    a: number,
    warm: number,
    t: number,
  ) => {
    gl.useProgram(fire.p);
    gl.uniform2f(fire.u.uSize!, v.w * v.dpr, v.h * v.dpr);
    gl.uniform2f(fire.u.uHead!, head.x, head.y);
    gl.uniform2f(fire.u.uTail!, tail.x, tail.y);
    gl.uniform1f(fire.u.uWide!, wide);
    gl.uniform1f(fire.u.uLen!, Math.max(0.6, Math.hypot(head.x - tail.x, head.y - tail.y) / wide));
    gl.uniform1f(fire.u.uA!, a);
    gl.uniform1f(fire.u.uWarm!, warm);
    gl.uniform1f(fire.u.uT!, t);
    read(fire.a.aP!, strip, 2);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    off(fire);
  };

  const flying = (v: ImpactView, front: boolean) => {
    for (const r of rocks) {
      const age = v.now - r.t0;
      const k = Math.min(1, age / r.ms);
      const out = Math.max(0, age - r.ms) / BURN_OUT_MS;
      if (k < 0 || out >= 1) continue;
      const to = turn(v.model, r.at);
      if (facing(v, to) > 0.03 !== front) continue;
      // Down through the air at a slant, a little towards us, from the side with more sky.
      r.from ??= unit([to[0] * 0.6 + (to[0] < 0 ? -1 : 1) * 0.62, to[1] * 0.5 + 0.85, to[2] * 0.6 + 0.22]);
      const far = SKY * left(k);
      const at = away(to, r.from, far + 0.012);
      const head = see(v, at);
      const tail = see(v, away(to, r.from, far + 0.85 * Math.min(1, k * 3.2) * (1 - out)));
      const size = Math.max(7 * v.dpr, head.one * 0.036);
      const a = Math.min(1, k * 7) * (1 - out) ** 1.5;
      const t = (age / 1000 + r.seed) % 60;
      burn(v, head, tail, size * 3.1, a, 1, t);
      if (light || k === 1) continue;
      const len = Math.hypot(head.x - tail.x, head.y - tail.y) || 1;
      gl.useProgram(rock.p);
      gl.uniform2f(rock.u.uSize!, v.w * v.dpr, v.h * v.dpr);
      gl.uniform2f(rock.u.uAt!, head.x, head.y);
      gl.uniform1f(rock.u.uR!, size);
      gl.uniform1f(rock.u.uPx!, 1.6 / size);
      gl.uniform1f(rock.u.uT!, t);
      gl.uniform1f(rock.u.uSeed!, r.seed);
      gl.uniform1f(rock.u.uA!, a);
      const go = unit([(head.x - tail.x) / len, (head.y - tail.y) / len, -0.25]);
      gl.uniform3f(rock.u.uGo!, go[0], go[1], go[2]);
      read(rock.a.aP!, box, 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      off(rock);
    }
    for (const l of lights) {
      const k = (v.now - l.t0) / LEAVE_MS;
      if (k < 0 || k >= 1) continue;
      const from = turn(v.model, l.at);
      if (facing(v, from) > 0.03 !== front) continue;
      l.to ??= unit([from[0] * 1.1 + (from[0] < 0 ? -0.25 : 0.25), from[1] * 0.8 + 0.7, from[2] * 0.5 + 0.1]);
      const far = 2.6 * k ** 2.3;
      const head = see(v, away(from, l.to, far + 0.01));
      const tail = see(v, away(from, l.to, 2.6 * Math.max(0, k - 0.3) ** 2.3));
      burn(v, head, tail, Math.max(13 * v.dpr, head.one * 0.062), Math.min(1, k * 8) * (1 - k ** 5), 0, 0);
    }
  };

  let light = false;
  const place = (P: Program, v: ImpactView, n: V3) => {
    const [s, e] = ground(n);
    gl.uniformMatrix4fv(P.u.uModel!, false, v.model);
    gl.uniformMatrix4fv(P.u.uPv!, false, v.pv);
    gl.uniform3fv(P.u.uN!, n);
    gl.uniform3fv(P.u.uS!, s);
    gl.uniform3fv(P.u.uE!, e);
  };

  return {
    get light() {
      return light;
    },
    set light(on) {
      light = on;
    },
    under: (v) => flying(v, false),
    over(v) {
      for (const r of rocks) {
        if (v.now - r.t0 < r.ms || !r.struck) continue;
        const { struck } = r;
        r.struck = null;
        // The wave starts the moment it strikes, not when the next picture happens to be drawn.
        waves.push({ at: r.at, t0: r.t0 + r.ms, kind: 0, ms: AFTER_MS, seed: r.seed });
        struck();
      }
      rocks = rocks.filter((r) => v.now - r.t0 < r.ms + BURN_OUT_MS);
      lights = lights.filter((l) => v.now - l.t0 < LEAVE_MS);
      waves = waves.filter((w) => v.now - w.t0 < w.ms);
      for (const w of waves) {
        if (facing(v, turn(v.model, w.at)) < -0.12) continue;
        // As wide on a small planet as on a big one, and never more than a country or two.
        const px = w.kind === 0 ? 118 : w.kind === 1 ? 64 : 84;
        const reach = Math.min(0.42, Math.max(0.07, px / v.r));
        const age = (v.now - w.t0) / 1000;
        gl.useProgram(wave.p);
        place(wave, v, w.at);
        gl.uniform1f(wave.u.uReach!, reach);
        gl.uniform1f(wave.u.uDist!, v.dist);
        gl.uniform1f(wave.u.uAge!, age);
        gl.uniform1f(wave.u.uKind!, w.kind);
        gl.uniform1f(wave.u.uSeed!, w.seed);
        read(wave.a.aAt!, sheetAt, 2);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sheetOrder);
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        gl.drawElements(gl.TRIANGLES, RINGS * SLICES * 6, gl.UNSIGNED_SHORT, 0);
        gl.disable(gl.CULL_FACE);
        off(wave);
        if (w.kind !== 0 || light || age > 1.25) continue;
        gl.useProgram(spark.p);
        place(spark, v, w.at);
        gl.uniform2f(spark.u.uSize!, v.w * v.dpr, v.h * v.dpr);
        gl.uniform1f(spark.u.uAge!, age);
        gl.uniform1f(spark.u.uThick!, 1.35 * v.dpr);
        gl.uniform1f(spark.u.uScale!, Math.min(1.5, Math.max(0.5, 300 / v.r)));
        read(spark.a.aLot!, sparkAt, 4, 24, 0);
        read(spark.a.aP!, sparkAt, 2, 24, 16);
        gl.drawArrays(gl.TRIANGLES, 0, SPARKS * 6);
        off(spark);
      }
      flying(v, true);
    },
    busy: () => rocks.length + lights.length + waves.length > 0,
    strike(at, wait, ms, struck) {
      if (rocks.filter((r) => r.struck).length >= MOST_ROCKS) {
        if (waves.length < MOST_WAVES)
          waves.push({ at, t0: performance.now(), kind: 0, ms: AFTER_MS, seed: Math.random() * 40 });
        struck();
      } else rocks.push({ at, t0: performance.now() + wait, ms, from: null, seed: Math.random() * 40, struck });
      wake();
    },
    leave(at) {
      if (waves.length >= MOST_WAVES) return;
      const now = performance.now();
      waves.push({ at, t0: now, kind: 1, ms: 900, seed: 0 });
      // The ring runs in first; then the light goes.
      lights.push({ at, t0: now + 240, to: null });
      wake();
    },
    ring(at, kind) {
      if (waves.length >= MOST_WAVES) return;
      waves.push({ at, t0: performance.now(), kind: kind === 'money' ? 2 : 3, ms: RING_MS, seed: 0 });
      wake();
    },
    dispose() {
      if (gl.isContextLost()) return;
      for (const b of [strip, box, sheetAt, sheetOrder, sparkAt]) gl.deleteBuffer(b);
      for (const P of [fire, rock, wave, spark]) gl.deleteProgram(P.p);
    },
  };
};
