import type { EarthImpacts, ImpactMaker } from './impact';
import type { EarthSky, SkyMaker } from './sky';
import { subsolar } from './sun';

export type EarthTheme = 'light' | 'dark';
export interface EarthPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export interface EarthPin {
  lat: number;
  lon: number;
  el: HTMLElement;
  /** pixel offset, to fan out people in the same city */
  dx?: number;
  dy?: number;
  /**
   * The room the pin takes on screen around its spot, in px: [left, top, right, bottom] (e.g. a face with its
   * number to the right: [-16, -16, 48, 16]). Names keep out of it. [-20, -20, 20, 20] by default.
   */
  box?: [number, number, number, number];
  /** hide this pin while it would cover a pin placed before it (pins are placed in the order given) */
  giveWay?: boolean;
  /**
   * keep this far from other pins that ask for it (px between their middles): neighbours gently make room for
   * each other
   */
  apart?: number;
  /** how far it stands aside right now (the engine's own) */
  aside?: { x: number; y: number };
}
export interface EarthDot {
  lat: number;
  lon: number;
  /** 1 = one person; bigger draws a bigger dot */
  w?: number;
  /** on the site right now: pulses */
  live?: boolean;
  /** paid: drawn in the money colour */
  paid?: boolean;
}
export interface EarthOptions {
  theme: EarthTheme;
  lat: number;
  lon: number;
  /** where the map files live, ending in a slash */
  assets: string;
  /**
   * 'full' (dashboard): maps up to 8K and vector borders. 'lite' (websites): one small map with borders drawn
   * in.
   */
  quality?: 'full' | 'lite';
  /** drag to turn the planet */
  drag?: boolean;
  /** pinch, scroll and double-click to lean in */
  zoom?: boolean;
  /** degrees per second of the idle turn (0 stands still) */
  spin?: number;
  /**
   * the real night sky behind the planet (sky.ts). Given from outside, so websites that don't show it never
   * carry it.
   */
  sky?: SkyMaker;
  /**
   * people coming and going (impact.ts): a rock that strikes where they are, a light that leaves. Given from
   * outside, as the sky is.
   */
  impacts?: ImpactMaker;
  /** country, city and sea names on the planet, like a map (dashboard) */
  labels?: boolean;
  /** a finger going up or down scrolls the page (the planet sits in a page that scrolls); sideways turns it */
  pageScroll?: boolean;
  /** server time minus this device's clock, in ms, so the sun is right even when the device clock is off */
  clockSkew?: number;
  maxPixelRatio?: number;
  /**
   * The planet floats in deep space (dashboard), in either theme: a thin blue rim of air, and a soft evening
   * shade where it's night instead of a dark side, so the whole map keeps its colours.
   */
  space?: boolean;
  /**
   * Where the sun stands, seen from the middle of the view: its latitude, and how many degrees to the east.
   * The light then turns along with the view, so a picture is always lit the same. Without it the sun is
   * where it really is.
   */
  sunFrom?: [number, number];
  /** exact device pixels per CSS pixel (e.g. 2 for a sharp picture to download); otherwise the screen's own */
  pixelRatio?: number;
}

type NameKind = 'country' | 'city' | 'sea';
interface NameItem {
  v: [number, number, number];
  text: string;
  kind: NameKind;
  /** how important: smaller shows first and from further away */
  rank: number;
  /** who gets the space when two would touch */
  order: number;
}
interface Names {
  all: NameItem[];
}

const DEG = Math.PI / 180;
const FOV = 26;
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 2.4;
const TAN = Math.tan((FOV / 2) * DEG);

type V3 = [number, number, number];
type M4 = Float32Array;

/** Latitude/longitude to a point on the unit sphere (x towards 0°E, y north, z towards 90°W). */
export function latLonToVec(lat: number, lon: number): V3 {
  const la = lat * DEG;
  const lo = lon * DEG;
  return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)];
}

function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] =
        a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  return o;
}
/** The planet's turn: tilt by the view latitude, spin by the view longitude, so (lat, lon) faces the camera. */
function rotation(lat: number, lon: number): M4 {
  const p = lat * DEG;
  const t = -Math.PI / 2 - lon * DEG;
  const cp = Math.cos(p),
    sp = Math.sin(p),
    ct = Math.cos(t),
    st = Math.sin(t);
  // Rx(p) * Ry(t), column-major
  return new Float32Array([ct, sp * st, -cp * st, 0, 0, cp, sp, 0, st, -sp * ct, cp * ct, 0, 0, 0, 0, 1]);
}
const apply = (m: M4, v: V3): V3 => [
  m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
  m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
  m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];
const applyT = (m: M4, v: V3): V3 => [
  m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2],
  m[4]! * v[0] + m[5]! * v[1] + m[6]! * v[2],
  m[8]! * v[0] + m[9]! * v[1] + m[10]! * v[2],
];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// How heavy the planet feels. It trails the hand a little (a spring, not a rubber band), keeps turning after
// a flick and slows over a second or two, never spins faster than a calm top speed, and settles back upright
// when let go.
const FOLLOW_MS = 80;
const GLIDE_MS = 850;
const TOP_SPEED = 0.075;
const SPIN_RAMP_MS = 2600;
const UPRIGHT: [number, number] = [-38, 52];
/** Somebody arrives: from the edge of space to the ground. */
const STRIKE_MS = 820;
/** The planet turns to somebody who lands where nobody sees it, at most this often. */
const TURN_GAP_MS = 5000;
const LEANING: [number, number] = [-66, 68];

// shaders

const GLOBE_VS = `
attribute vec3 aPos; attribute vec2 aUv;
uniform mat4 uMvp;
varying vec3 vN; varying vec2 vUv;
void main() { vN = aPos; vUv = aUv; gl_Position = uMvp * vec4(aPos, 1.0); }`;

const GLOBE_FS = `
precision highp float;
uniform sampler2D uMap; uniform sampler2D uLights;
uniform vec3 uSun; uniform vec3 uCam;
uniform vec3 uNight; uniform vec3 uNightTone; uniform float uNightMix; uniform vec2 uTerm; uniform float uLightsOn; uniform float uDusk;
uniform vec3 uHaze; uniform float uHazeK; uniform float uHazeSun; uniform float uHasLights; uniform float uGlint;
uniform vec2 uTexel; uniform float uSharp;
varying vec3 vN; varying vec2 vUv;
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(uCam - n);
  float ndl = dot(n, uSun);
  vec3 day = texture2D(uMap, vUv).rgb;
  // twilight is wide and darkens after sunset, like the real thing
  float lit = smoothstep(uTerm.x, uTerm.y, ndl);
  // night: the same map, shaded blue, so coasts, mountains and borders still read up close
  vec3 night = mix(day * uNight, uNightTone, uNightMix);
  vec3 col = mix(night, day, lit);
  // dusk: a soft warm band where day turns to night
  float dusk = exp(-(ndl + 0.02) * (ndl + 0.02) / 0.0045) * uDusk;
  col = mix(col, col * vec3(1.12, 0.92, 0.82) + vec3(0.06, 0.022, 0.0), dusk * 0.5);
  // towns light up after dark. Up close the lights are magnified, so they're sharpened against their
  // neighbours (more the closer you are): cities stay points and streets of light, not a glow.
  float l = texture2D(uLights, vUv).r;
  if (uSharp > 0.0) {
    float around = (texture2D(uLights, vUv + vec2(uTexel.x, 0.0)).r + texture2D(uLights, vUv - vec2(uTexel.x, 0.0)).r
      + texture2D(uLights, vUv + vec2(0.0, uTexel.y)).r + texture2D(uLights, vUv - vec2(0.0, uTexel.y)).r) * 0.25;
    l = clamp(l + (l - around) * uSharp, 0.0, 1.0);
  }
  l = smoothstep(0.03, 0.92, l) * uHasLights;
  col += vec3(1.0, 0.78, 0.47) * (l * l * 1.6 + l * 0.22) * (1.0 - smoothstep(-0.17, 0.015, ndl)) * uLightsOn;
  // the sun's soft shine on open water (the map's blue), only where it's day
  float water = smoothstep(0.1, 0.28, day.b - max(day.r, day.g) * 0.85);
  vec3 hv = normalize(uSun + v);
  col += vec3(1.0, 0.97, 0.9) * pow(max(dot(n, hv), 0.0), 110.0) * water * lit * uGlint;
  // the air: thicker toward the edge (brighter on the day side, or even all round in deep space)
  float f = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.3);
  col = mix(col, uHaze, clamp(f * uHazeK * (1.0 - uHazeSun + uHazeSun * smoothstep(-0.3, 0.3, ndl)), 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`;

const QUAD_VS = `attribute vec2 aP; void main() { gl_Position = vec4(aP, 0.0, 1.0); }`;

const HALO_FS = `
precision highp float;
uniform vec2 uCenter; uniform float uR;
uniform vec3 uColor; uniform float uAlpha; uniform float uReach;
uniform vec2 uSunDir; uniform float uSunSide; uniform float uRim;
void main() {
  vec2 p = gl_FragCoord.xy - uCenter;
  float d = length(p) / uR;
  if (d < 0.97) discard;
  float t = clamp((d - 1.0) / uReach, 0.0, 1.0);
  float g = pow(1.0 - t, 2.4) * step(0.97, d);
  float side = mix(1.0, 0.3 + 0.7 * smoothstep(-0.7, 0.8, dot(p / max(length(p), 1e-3), uSunDir)), uSunSide);
  float rim = exp(-pow((d - 1.0) / 0.014, 2.0)) * uRim;
  float a = clamp(g * uAlpha * side + rim * side, 0.0, 1.0);
  gl_FragColor = vec4(uColor * a, a);
}`;

const LINE_VS = `
attribute vec2 aCorner; attribute vec2 aA; attribute vec2 aB; attribute float aK;
uniform mat4 uMvp; uniform mat4 uModel; uniform vec3 uCamW; uniform vec2 uView;
uniform float uW1; uniform float uW2; uniform float uA1; uniform float uA2; uniform vec3 uSun;
varying float vD; varying float vHalf; varying float vAlpha; varying float vFace; varying float vLit;
vec3 ll(vec2 p) { float c = cos(p.y); return vec3(c * cos(p.x), sin(p.y), -c * sin(p.x)); }
void main() {
  vec3 a = ll(aA), b = ll(aB);
  vec4 ca = uMvp * vec4(a * 1.0005, 1.0), cb = uMvp * vec4(b * 1.0005, 1.0);
  vec2 sa = ca.xy / ca.w * uView * 0.5, sb = cb.xy / cb.w * uView * 0.5;
  vec2 dir = sb - sa; float len = length(dir);
  dir = len > 1e-4 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float half_ = aK < 1.5 ? uW1 : uW2;
  float ext = half_ + 1.0;
  bool atA = aCorner.x < 0.5;
  vec4 c = atA ? ca : cb;
  vec2 off = nrm * aCorner.y * ext + dir * (atA ? -0.5 : 0.5) * half_;
  c.xy += off / (uView * 0.5) * c.w;
  gl_Position = c;
  vD = aCorner.y * ext; vHalf = half_;
  vAlpha = aK < 1.5 ? uA1 : uA2;
  vec3 p = atA ? a : b;
  vec3 pw = (uModel * vec4(p, 1.0)).xyz;
  vFace = dot(pw, normalize(uCamW - pw));
  vLit = dot(p, uSun);
}`;

const LINE_FS = `
precision mediump float;
uniform vec3 uColor; uniform vec3 uNightColor; uniform float uNightA;
varying float vD; varying float vHalf; varying float vAlpha; varying float vFace; varying float vLit;
void main() {
  float cov = clamp(vHalf + 0.5 - abs(vD), 0.0, 1.0);
  float a = cov * vAlpha * smoothstep(0.02, 0.14, vFace);
  if (a <= 0.004) discard;
  float day = smoothstep(-0.08, 0.08, vLit);
  vec3 col = mix(uNightColor, uColor, day);
  a *= mix(uNightA, 1.0, day);
  gl_FragColor = vec4(col * a, a);
}`;

const DOT_VS = `
attribute vec3 aPos; attribute float aSize; attribute float aKind;
uniform mat4 uMvp; uniform mat4 uModel; uniform vec3 uCamW; uniform float uDpr;
varying float vKind; varying float vFace;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vFace = dot(normalize(w.xyz), normalize(uCamW - w.xyz));
  vKind = aKind;
  gl_PointSize = aSize * uDpr;
  gl_Position = uMvp * vec4(aPos * 1.002, 1.0);
}`;

const DOT_FS = `
precision mediump float;
uniform vec3 uLive; uniform vec3 uRecent; uniform vec3 uMoney; uniform float uTime;
varying float vKind; varying float vFace;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (vFace < 0.03 || r > 1.0) discard;
  vec3 c = vKind > 1.5 ? uMoney : (vKind > 0.5 ? uLive : uRecent);
  // a solid core with a white ring, and for people here now, a ring that breathes out
  float core = 1.0 - smoothstep(0.33, 0.4, r);
  float ring = smoothstep(0.33, 0.38, r) * (1.0 - smoothstep(0.45, 0.52, r));
  float ph = fract(uTime * 0.55);
  float pulse = vKind > 0.5 ? (1.0 - smoothstep(0.0, 0.07, abs(r - (0.42 + ph * 0.56)))) * (1.0 - ph) * 0.8 : 0.0;
  vec3 col = c * core + vec3(1.0) * ring + c * pulse;
  float a = max(core, max(ring, pulse)) * smoothstep(0.03, 0.2, vFace);
  gl_FragColor = vec4(col * a, a);
}`;

interface Prog {
  p: WebGLProgram;
  a: Record<string, number>;
  u: Record<string, WebGLUniformLocation | null>;
}

interface View {
  lat: number;
  lon: number;
  zoom: number;
}

interface Look {
  night: number[];
  nightTone: number[];
  nightMix: number;
  /** where day turns to night: the sun's height (dot product) where it starts and ends */
  term: [number, number];
  haze: number[];
  hazeK: number;
  /** how much thicker the air looks on the day side (0: the same all round) */
  hazeSun: number;
  halo: number[];
  haloA: number;
  reach: number;
  rim: number;
  sunSide: number;
  line: number[];
  lineNight: number[];
  /** border alpha (day) */
  lineA: number;
  /** border half-width in px at the whole-planet view */
  lineW: number;
  lights: number;
  dusk: number;
  /** the sun's shine on the sea */
  glint: number;
}

const THEMES: Record<EarthTheme | 'space', Look> = {
  light: {
    night: [0.3, 0.37, 0.58],
    nightTone: [0.07, 0.12, 0.27],
    nightMix: 0.18,
    term: [-0.15, 0.09],
    haze: [0.86, 0.93, 1.0],
    hazeK: 0.62,
    hazeSun: 0.78,
    halo: [0.55, 0.74, 1.0],
    haloA: 0.5,
    reach: 0.24,
    rim: 0.32,
    sunSide: 0.55,
    line: [0.52, 0.42, 0.58],
    lineNight: [0.62, 0.66, 0.84],
    lineA: 0.46,
    lineW: 0.5,
    lights: 0.9,
    dusk: 1,
    glint: 0,
  },
  dark: {
    night: [0.19, 0.235, 0.4],
    nightTone: [0.03, 0.06, 0.15],
    nightMix: 0.18,
    term: [-0.15, 0.09],
    haze: [0.55, 0.75, 1.0],
    hazeK: 0.66,
    hazeSun: 0.78,
    halo: [0.4, 0.62, 1.0],
    haloA: 0.82,
    reach: 0.34,
    rim: 0.55,
    sunSide: 0.7,
    line: [0.42, 0.32, 0.5],
    lineNight: [0.62, 0.66, 0.85],
    lineA: 0.55,
    lineW: 0.5,
    lights: 1,
    dusk: 1,
    glint: 0,
  },
  // The planet in deep space (dashboard and Live): lit evenly all round, so the map keeps its full colours
  // everywhere (the night below shows only when asked for, in a replay). Its edge fades into soft blue air
  // that melts into the navy around it (no bright rim), and borders are fine lilac lines.
  space: {
    night: [0.6, 0.66, 0.84],
    nightTone: [0.1, 0.15, 0.3],
    nightMix: 0,
    term: [-0.2, 0.05],
    haze: [0.36, 0.45, 0.68],
    hazeK: 0.5,
    hazeSun: 0,
    halo: [0.27, 0.39, 0.72],
    haloA: 0.6,
    reach: 0.1,
    rim: 0,
    sunSide: 0,
    line: [0.71, 0.56, 0.79],
    lineNight: [0.74, 0.7, 0.9],
    lineA: 0.5,
    lineW: 0.4,
    lights: 0.8,
    dusk: 0.3,
    glint: 0.1,
  },
};

/** Rows of a map that go to the graphics card in one frame. */
const STRIP = 512;
const AS_IT_IS: ImageBitmapOptions = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };
/** A tab nobody looks at draws no frames: it doesn't wait for one. */
const nextFrame = () =>
  new Promise<void>((go) => {
    const late = setTimeout(go, 120);
    requestAnimationFrame(() => (clearTimeout(late), go()));
  });

/** Picture downloads started before any planet exists, handed to the first planet that asks for the same file. */
const early = new Map<string, Promise<Blob>>();
const getBlob = async (url: string) => {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.blob();
};

/**
 * Start downloading the first map now (when the page opens), so it's already here by the time the planet is
 * built. On a slow connection that is the difference between an empty sky and a planet. Safe to call more
 * than once.
 */
export function warmEarth(assets: string): void {
  const url = `${assets}map-2048.webp`;
  if (early.has(url)) return;
  const p = getBlob(url);
  early.set(url, p);
  p.catch(() => early.get(url) === p && early.delete(url));
}

export class Earth {
  readonly canvas: HTMLCanvasElement;
  /** false when this device can't draw the planet (no WebGL); show a flat map instead */
  readonly ok: boolean;
  private gl!: WebGLRenderingContext;
  private inst: ANGLE_instanced_arrays | null = null;
  private aniso: EXT_texture_filter_anisotropic | null = null;
  /**
   * What this graphics card can do, asked once at the start: a question waits until everything sent before it
   * is done.
   */
  private can = { map: 2048, aniso: 0 };
  private progs!: { globe: Prog; halo: Prog; line: Prog | null; dot: Prog };
  private buf: Record<string, WebGLBuffer | null> = {};
  private globeCount = 0;
  private lineCount = 0;
  private dotCount = 0;
  private tex: { map: WebGLTexture | null; lights: WebGLTexture | null } = { map: null, lights: null };
  private mapSize = 0;
  private hasLights = 0;
  /** width of the lights map in use (it's twice as wide as tall) */
  private lightsSize = 0;
  private opts: Required<Omit<EarthOptions, 'clockSkew' | 'pixelRatio' | 'sunFrom' | 'sky' | 'impacts'>> & {
    clockSkew: number;
    pixelRatio?: number;
    sunFrom?: [number, number];
    sky?: SkyMaker;
    impacts?: ImpactMaker;
  };
  /** resolved when the sharpest map for this size (and the names, if any) are on the planet */
  private sharpWaiters: Array<() => void> = [];
  private namesReady: Promise<void> = Promise.resolve();
  private theme: EarthTheme;
  private view: View;
  private zoomTo = 1;
  private fly: { from: View; to: View; t0: number; ms: number } | null = null;
  private vel = { lat: 0, lon: 0 };
  /** where the hand (or a flick) wants the planet; the view follows it with a little weight */
  private aim: { lat: number; lon: number } | null = null;
  /** 0 → 1 as the idle turn eases in */
  private spinK = 0;
  /** wakes the loop when the idle turn is due again */
  private resumeTimer = 0;
  private drag: {
    id: number;
    x: number;
    y: number;
    geo: { lat: number; lon: number } | null;
    moved: boolean;
    hist: Array<[number, number, number]>;
  } | null = null;
  private pinch: { d: number; zoom: number } | null = null;
  /**
   * while zooming: this place stays under this point of the screen (the pointer, or the middle of two
   * fingers)
   */
  private under: { geo: { lat: number; lon: number }; x: number; y: number } | null = null;
  /** the closest look a sharper map was asked for */
  private lookedAt = 1;
  private touches = new Map<number, { x: number; y: number }>();
  private pad: EarthPadding = { top: 0, right: 0, bottom: 0, left: 0 };
  private padTo: EarthPadding | null = null;
  private fit = 0.46;
  private fitTo = 0.46;
  private frameFixed: { cx: number; cy: number; r: number } | null = null;
  private laidOut = false;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private radiusPx = 1;
  private model: M4 = rotation(0, 0);
  private mvp: M4 = new Float32Array(16);
  private camDist = 4;
  private shift: [number, number] = [0, 0];
  private center: [number, number] = [0, 0];
  private pins = new Map<string, EarthPin>();
  /** how much of the night side shows in deep space (0 lit all round, 1 evening), and where it's heading */
  private nightK = 0;
  private nightTo = 0;
  private sky: EarthSky | null = null;
  private skyTop = 0;
  private impacts: EarthImpacts | null = null;
  private turnedAt = -Infinity;
  /** 0: with words on it. 1: nothing but the planet and its people (a whole screen of it). */
  private calmK = 0;
  private calmTo = 0;
  /** frames in a row that took too long, and how much sharpness was given up for smoothness */
  private slow = 0;
  private softer = 1;
  /** the room people's pins take on screen this frame (left, top, right, bottom), so names keep clear of them */
  private pinBoxes: number[] = [];
  private said = new Set<{ lat: number; lon: number; el: HTMLElement }>();
  private dots: EarthDot[] = [];
  private idleUntil = 0;
  private hovering = false;
  private dirty = true;
  private raf = 0;
  private last = 0;
  private skip = 0;
  private visible = true;
  private lost = false;
  private disposed = false;
  private sunAt = 0;
  private sunLocal: V3 = [0, 0, 1];
  private bordersOn = false;
  private loadSeq = 0;
  private ro: ResizeObserver | null = null;
  private io: IntersectionObserver | null = null;
  private wantSharp = 0;
  /**
   * Settles once the first map is on screen (or failed): borders and sharper maps wait for it, so they never
   * slow it.
   */
  private firstMap: Promise<void> = Promise.resolve();
  private firstMapDone: () => void = () => undefined;
  private mapTries = 0;
  private firstMapWaiting = false;
  private names: Names | null = null;
  private nameCanvas: HTMLCanvasElement | null = null;
  private nameCtx: CanvasRenderingContext2D | null = null;
  private sprites = new Map<string, HTMLCanvasElement>();
  private t0 = performance.now();
  private sunTimer = 0;
  /** the planet's screen centre and radius (CSS px), whenever it moves (for a CSS shadow under it) */
  onFrame: ((cx: number, cy: number, r: number) => void) | null = null;
  /** a tap on the planet or space that didn't drag */
  onTap: (() => void) | null = null;
  /** How long the planet rests after a hand lets go. On a website it should soon be turning again. */
  private get restMs() {
    return this.opts.quality === 'lite' ? 2500 : 9000;
  }
  /** the first map is on screen */
  onReady: (() => void) | null = null;

  constructor(
    private host: HTMLElement,
    private pinLayer: HTMLElement | null,
    opts: EarthOptions,
  ) {
    this.opts = {
      quality: 'full',
      drag: true,
      zoom: true,
      spin: 7.5,
      labels: false,
      pageScroll: false,
      maxPixelRatio: 2,
      space: false,
      ...opts,
      clockSkew: opts.clockSkew ?? 0,
    };
    // The map downloads while the graphics are set up, not after.
    if (this.opts.quality === 'full') warmEarth(this.opts.assets);
    this.theme = opts.theme;
    this.view = { lat: opts.lat, lon: opts.lon, zoom: 1 };
    this.canvas = document.createElement('canvas');
    // On a customer's website a finger going up or down must still scroll their page; only sideways turns the
    // planet.
    this.canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;outline:none;${this.opts.drag ? `touch-action:${this.opts.quality === 'lite' || this.opts.pageScroll ? 'pan-y' : 'none'};cursor:grab;` : ''}`;
    this.canvas.setAttribute('aria-hidden', 'true');
    const gl = this.canvas.getContext('webgl', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: this.opts.quality === 'lite' ? 'low-power' : 'default',
      preserveDrawingBuffer: false,
    }) as WebGLRenderingContext | null;
    this.ok = Boolean(gl);
    if (!gl) return;
    this.gl = gl;
    host.prepend(this.canvas);
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.setupGL();
      this.mapSize = 0;
      this.wantSharp = 0;
      void this.loadMaps();
      this.setupSky();
      this.setupImpacts();
      if (this.bordersOn) void this.loadBorders();
      this.uploadDots();
      this.dirty = true;
    });
    this.setupGL();
    void this.loadMaps();
    this.setupSky();
    this.setupImpacts();
    if (this.opts.quality === 'full' && this.inst) void this.loadBorders();
    if (this.opts.labels) this.namesReady = this.loadNames();
    if (this.opts.drag) this.bindInput();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.io = new IntersectionObserver(([e]) => {
      this.visible = Boolean(e?.isIntersecting);
      if (this.visible) this.kick();
    });
    this.io.observe(host);
    document.addEventListener('visibilitychange', this.onVis);
    // The sun keeps moving even when the planet stands still: redraw now and then.
    this.sunTimer = window.setInterval(() => {
      this.sunAt = 0;
      this.dirty = true;
      this.kick();
    }, 30_000);
    this.resize();
    this.kick();
  }

  // public

  setTheme(theme: EarthTheme) {
    if (theme === this.theme) return;
    this.theme = theme;
    this.dirty = true;
  }

  /**
   * In deep space the planet is lit all round, so the map keeps its colours everywhere. Turn its night side
   * on (a replay where the sun moves over the day) or off again; it fades in and out.
   */
  setNight(on: boolean) {
    const to = on ? 1 : 0;
    if (this.nightTo === to) return;
    this.nightTo = to;
    this.kick();
  }

  /**
   * Nothing but the planet and its people, for a screen left on: the same planet, its names gone and the
   * stars brighter. The page takes its own words and keys away.
   */
  setCalm(on: boolean) {
    this.calmTo = on ? 1 : 0;
    if (!on && this.softer < 1) {
      this.softer = 1;
      this.resize();
    }
    if (reducedMotion()) this.calmK = this.calmTo;
    this.spinK = 0;
    this.idleUntil = performance.now() + 1500;
    this.dirty = true;
    this.kick();
  }

  /**
   * Someone arrives: a rock from space strikes exactly where they are, then `struck`. On the far side the
   * planet first turns to them, if nobody is holding it. For people who asked for less movement, or with
   * nobody looking, they simply arrive.
   */
  arrive(lat: number, lon: number, struck: () => void) {
    if (!this.impacts || !this.awake()) return struck();
    const now = performance.now();
    const alone = !this.drag && !this.pinch && !this.fly && !this.hovering && !this.leaning && now > this.idleUntil;
    let wait = 0;
    if (this.project(lat, lon).facing < 0.45 && alone && now - this.turnedAt > TURN_GAP_MS) {
      this.turnedAt = now;
      const far = Math.abs(((((lon - this.view.lon) % 360) + 540) % 360) - 180);
      const ms = 620 + far * 3.6;
      this.go({ lat: clamp(lat * 0.7, UPRIGHT[0], UPRIGHT[1]), lon, zoom: this.view.zoom }, ms);
      this.idleUntil = now + ms + 2600;
      // It strikes as the planet comes to rest.
      wait = Math.max(0, ms - STRIKE_MS * 0.6);
    }
    this.impacts.strike(latLonToVec(lat, lon), wait, STRIKE_MS, struck);
  }

  /** Someone leaves: their light goes back up from where they were. */
  depart(lat: number, lon: number) {
    if (this.impacts && this.awake()) this.impacts.leave(latLonToVec(lat, lon));
  }

  private awake(): boolean {
    return !reducedMotion() && !document.hidden && this.visible && !this.lost;
  }

  /** Correct the sun for a device clock that's off (server time minus Date.now()). */
  setClockSkew(ms: number) {
    this.opts.clockSkew = ms;
    this.sunAt = 0;
    this.dirty = true;
    this.kick();
  }

  setSpin(degPerSec: number) {
    this.opts.spin = degPerSec;
  }

  /** Room kept clear of floating panels, and how much of what's left the planet fills (0.5 touches the edges). */
  setLayout(pad: EarthPadding, fit: number) {
    this.frameFixed = null;
    if (!this.laidOut || reducedMotion()) {
      this.pad = { ...pad };
      this.fit = this.fitTo = fit;
      this.laidOut = true;
      this.dirty = true;
      return;
    }
    this.padTo = { ...pad };
    this.fitTo = fit;
  }

  /** The sky fades in over this many px from the top of the box, where the page above it is plain. */
  setSkyTop(px: number) {
    this.skyTop = px;
    this.dirty = true;
    this.kick();
  }

  /**
   * Put the planet's centre and radius exactly here (CSS px from the top-left of the box), e.g. a planet
   * rising from an edge.
   */
  setFrame(cx: number, cy: number, r: number) {
    this.frameFixed = { cx, cy, r };
    this.laidOut = true;
    this.dirty = true;
  }

  zoomBy(f: number) {
    this.fly = null;
    this.under = null;
    this.spinK = 0;
    this.zoomTo = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoomTo * f));
    this.idleUntil = performance.now() + 9000;
    this.kick();
  }

  /** Closer than the whole planet, or on its way there. */
  get leaning(): boolean {
    return this.zoomTo > 1.15;
  }

  /** Whole planet, north up, back to turning. */
  reset() {
    this.idleUntil = performance.now() + 1200;
    this.go({ lat: 18, lon: this.view.lon, zoom: 1 }, 1300);
  }

  setPins(pins: Map<string, EarthPin>) {
    this.pins = pins;
    this.dirty = true;
    this.kick();
  }

  setHovering(on: boolean) {
    this.hovering = on;
    if (!on) this.kick();
  }

  /** Glowing dots on the planet (people in the last half hour; live ones pulse). Null clears them. */
  setDots(dots: EarthDot[] | Array<{ lat: number; lon: number; paid: boolean }> | null) {
    this.dots = (dots ?? []) as EarthDot[];
    this.uploadDots();
    this.dirty = true;
    this.kick();
  }

  /** Turn to a place and lean in. */
  flyTo(lat: number, lon: number, zoom = Math.max(this.view.zoom, 1.7)) {
    this.idleUntil = performance.now() + 15_000;
    this.go({ lat: Math.max(-65, Math.min(65, lat)), lon, zoom: Math.min(MAX_ZOOM, zoom) }, 1600);
  }

  /** Back out to the whole planet. */
  overview() {
    this.idleUntil = performance.now() + 2500;
    this.go({ lat: this.view.lat, lon: this.view.lon, zoom: 1 }, 1300);
  }

  /** A ring where something just happened; payments float their amount. */
  ripple(lat: number, lon: number, kind: 'arrive' | 'money' | 'click', label?: string) {
    if (reducedMotion() || !this.pinLayer) return;
    if (this.awake()) this.impacts?.ring(latLonToVec(lat, lon), kind === 'money' ? 'money' : 'click');
    if (!label) return;
    const el = document.createElement('div');
    el.className = 'rt-said';
    const t = document.createElement('span');
    t.className = 'rt-float';
    t.textContent = label;
    el.appendChild(t);
    this.pinLayer.appendChild(el);
    const r = { lat, lon, el };
    this.said.add(r);
    this.dirty = true;
    this.kick();
    window.setTimeout(() => {
      el.remove();
      this.said.delete(r);
    }, 2600);
  }

  /**
   * Where a place is on screen right now (CSS px from the box's top-left), and how squarely it faces us (≤ 0:
   * behind).
   */
  project(lat: number, lon: number): { x: number; y: number; facing: number } {
    const v = latLonToVec(lat, lon);
    const p = apply(this.model, v);
    const toCam = norm([-p[0], -p[1], this.camDist - p[2]]);
    const facing = p[0] * toCam[0] + p[1] * toCam[1] + p[2] * toCam[2];
    const m = this.mvp;
    const X = m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2] + m[12]!;
    const Y = m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2] + m[13]!;
    const W = m[3]! * v[0] + m[7]! * v[1] + m[11]! * v[2] + m[15]!;
    return { x: ((X / W + 1) / 2) * this.w, y: ((1 - Y / W) / 2) * this.h, facing };
  }

  /** The planet's centre and radius on screen (CSS px). */
  disc(): { cx: number; cy: number; r: number } {
    return { cx: this.center[0], cy: this.center[1], r: this.radiusPx };
  }

  /**
   * Resolves once the sharpest map for this size, and the names, are on the planet (or after `ms`, whichever
   * is first).
   */
  sharp(ms = 12_000): Promise<void> {
    const maps = new Promise<void>((done) => {
      if (this.mapSize && this.mapSize >= this.mapFor()) return done();
      this.sharpWaiters.push(done);
      void this.sharpen();
    });
    return Promise.race([
      Promise.all([maps, this.namesReady, this.sky?.ready]).then(() => undefined),
      new Promise<void>((done) => setTimeout(done, ms)),
    ]);
  }

  /**
   * Neighbours have made room for each other at once, not over the next moments: for a picture. Each pin's
   * `aside` says where to.
   */
  settlePins() {
    this.render();
    for (let i = 0; i < 40; i++) this.makeRoom();
  }

  /**
   * The planet as a picture, drawn now: the globe, its air and its names (people's pins are HTML, so not
   * included).
   */
  picture(): HTMLCanvasElement {
    this.render();
    const c = document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext('2d');
    if (g && this.ok && !this.lost) {
      g.drawImage(this.canvas, 0, 0);
      if (this.nameCanvas) g.drawImage(this.nameCanvas, 0, 0);
    }
    return c;
  }

  dispose() {
    this.disposed = true;
    for (const done of this.sharpWaiters) done();
    this.sharpWaiters = [];
    cancelAnimationFrame(this.raf);
    clearInterval(this.sunTimer);
    clearTimeout(this.resumeTimer);
    this.ro?.disconnect();
    this.io?.disconnect();
    document.removeEventListener('visibilitychange', this.onVis);
    for (const r of this.said) r.el.remove();
    if (this.ok && !this.lost) {
      const gl = this.gl;
      this.sky?.dispose();
      this.impacts?.dispose();
      for (const b of Object.values(this.buf)) if (b) gl.deleteBuffer(b);
      for (const t of Object.values(this.tex)) if (t) gl.deleteTexture(t);
      for (const p of Object.values(this.progs)) if (p) gl.deleteProgram(p.p);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.canvas.remove();
    this.nameCanvas?.remove();
    this.sprites.clear();
  }

  // WebGL setup

  private setupGL() {
    const gl = this.gl;
    this.inst = gl.getExtension('ANGLE_instanced_arrays');
    this.aniso =
      gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    this.can = {
      map: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      aniso: this.aniso ? Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) : 0,
    };
    this.progs = {
      globe: this.program(
        GLOBE_VS,
        GLOBE_FS,
        ['aPos', 'aUv'],
        [
          'uMvp',
          'uMap',
          'uLights',
          'uSun',
          'uCam',
          'uNight',
          'uNightTone',
          'uNightMix',
          'uTerm',
          'uLightsOn',
          'uDusk',
          'uHaze',
          'uHazeK',
          'uHazeSun',
          'uHasLights',
          'uGlint',
          'uTexel',
          'uSharp',
        ],
      ),
      halo: this.program(
        QUAD_VS,
        HALO_FS,
        ['aP'],
        ['uCenter', 'uR', 'uColor', 'uAlpha', 'uReach', 'uSunDir', 'uSunSide', 'uRim'],
      ),
      line: this.inst
        ? this.program(
            LINE_VS,
            LINE_FS,
            ['aCorner', 'aA', 'aB', 'aK'],
            [
              'uMvp',
              'uModel',
              'uCamW',
              'uView',
              'uW1',
              'uW2',
              'uA1',
              'uA2',
              'uSun',
              'uColor',
              'uNightColor',
              'uNightA',
            ],
          )
        : null,
      dot: this.program(
        DOT_VS,
        DOT_FS,
        ['aPos', 'aSize', 'aKind'],
        ['uMvp', 'uModel', 'uCamW', 'uDpr', 'uLive', 'uRecent', 'uMoney', 'uTime'],
      ),
    };
    // The sphere: a latitude/longitude grid, with a seam column so the map wraps cleanly.
    const SX = this.opts.quality === 'lite' ? 128 : 224;
    const SY = SX / 2;
    const pos = new Float32Array((SX + 1) * (SY + 1) * 3);
    const uv = new Float32Array((SX + 1) * (SY + 1) * 2);
    let k = 0;
    for (let iy = 0; iy <= SY; iy++) {
      const v = iy / SY;
      for (let ix = 0; ix <= SX; ix++, k++) {
        const u = ix / SX;
        const p = latLonToVec(90 - v * 180, u * 360 - 180);
        pos.set(p, k * 3);
        uv.set([u, v], k * 2);
      }
    }
    const idx = new Uint16Array(SX * SY * 6);
    let j = 0;
    for (let iy = 0; iy < SY; iy++)
      for (let ix = 0; ix < SX; ix++) {
        const a = iy * (SX + 1) + ix,
          b = a + SX + 1;
        idx.set([a, b, a + 1, a + 1, b, b + 1], j);
        j += 6;
      }
    this.globeCount = idx.length;
    this.buf.gPos = this.buffer(pos);
    this.buf.gUv = this.buffer(uv);
    this.buf.gIdx = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buf.gIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.buf.quad = this.buffer(new Float32Array([-1, -1, 3, -1, -1, 3]));
    this.buf.corner = this.buffer(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]));
    // a 1x1 placeholder until the maps arrive, in the sea's colour
    this.tex.map = this.texture(null, [83, 164, 231]);
    this.tex.lights = this.texture(null, [0, 0, 0]);
    this.hasLights = 0;
  }

  /** A graphics card that refuses the sky's programs keeps its planet, in front of plain night. */
  private setupSky() {
    this.sky?.dispose();
    this.sky = null;
    try {
      this.sky =
        this.opts.sky?.(this.gl, {
          assets: this.opts.assets,
          after: this.firstMap,
          still: this.opts.pixelRatio !== undefined || reducedMotion(),
          wake: () => {
            this.dirty = true;
            this.kick();
          },
        }) ?? null;
    } catch (e) {
      console.warn('The sky behind the Earth was left out', e);
    }
  }

  /**
   * Made once the planet stands there, so it never makes it wait. A graphics card that refuses it: people
   * simply arrive.
   */
  private setupImpacts() {
    this.impacts = null;
    const make = this.opts.impacts;
    if (!make) return;
    void this.firstMap.then(() => {
      if (this.disposed || this.lost || this.impacts) return;
      try {
        this.impacts = make(this.gl, () => {
          this.dirty = true;
          this.kick();
        });
      } catch (e) {
        console.warn('People arrive on the Earth without their rock', e);
      }
    });
  }

  private program(vs: string, fs: string, attrs: string[], unis: string[]): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error('Earth shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error('Earth program: ' + gl.getProgramInfoLog(p));
    const a: Record<string, number> = {};
    for (const n of attrs) a[n] = gl.getAttribLocation(p, n);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const n of unis) u[n] = gl.getUniformLocation(p, n);
    return { p, a, u };
  }

  private buffer(data: Float32Array): WebGLBuffer | null {
    const gl = this.gl;
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  }

  private texture(img: TexImageSource | null, rgb?: number[]): WebGLTexture | null {
    const gl = this.gl;
    const t = gl.createTexture();
    this.hold(t);
    if (img) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      this.smooth();
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(rgb ?? [0, 0, 0]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** The next pictures go into this texture, exactly as they are. */
  private hold(t: WebGLTexture | null) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  /** The held texture stays clean when it is drawn small or at a slant. */
  private smooth() {
    const gl = this.gl;
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, this.can.aniso);
  }

  /**
   * A large map goes over in strips, one a frame. In one piece it held the page for a tenth of a second and
   * more.
   */
  private async inStrips(img: ImageBitmap): Promise<WebGLTexture | null> {
    const gl = this.gl;
    const { width, height } = img;
    const t = this.texture(null);
    this.hold(t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
    for (let y = 0; y < height; y += STRIP) {
      const strip = await createImageBitmap(img, 0, y, width, Math.min(STRIP, height - y), AS_IT_IS);
      if (this.disposed || this.lost) {
        strip.close();
        return null;
      }
      this.hold(t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, gl.RGB, gl.UNSIGNED_BYTE, strip);
      strip.close();
      await nextFrame();
    }
    if (this.disposed || this.lost) return null;
    this.hold(t);
    this.smooth();
    return t;
  }

  // maps and borders

  private async image(url: string): Promise<TexImageSource> {
    const head = early.get(url);
    early.delete(url);
    const blob = head ? await head.catch(() => getBlob(url)) : await getBlob(url);
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(blob, AS_IT_IS);
      } catch {}
    }
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(img.src);
    }
    return img;
  }

  /** Which map is right for the planet's size on screen. */
  private mapFor(): number {
    const max = this.can.map;
    const { fit } = this.frame();
    // A planet you can lean into gets the map for how close you are; a picture of it, and one that stays put,
    // for its size.
    const near = this.opts.zoom && !this.frameFixed;
    const px = near
      ? fit * this.ratio() * Math.max(1.25, this.zoomTo) * 1.6
      : (this.frameFixed ? fit : Math.max(this.radiusPx, fit)) * this.ratio() * (this.opts.zoom ? 2 : 1);
    if (this.opts.quality === 'lite') return px > 300 ? 2048 : 1024;
    // The 8K map takes about 170 MB on the graphics chip. Only computers with a mouse and room to spare get
    // it: phones and tablets don't say how much memory they have, and their browsers close tabs that ask for
    // too much.
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const roomy = mem >= 8 && !matchMedia('(pointer: coarse)').matches;
    if (px > 1100 && max >= 8192 && roomy) return 8192;
    if (px > 500 && max >= 4096) return 4096;
    return 2048;
  }

  private async loadMaps() {
    const seq = ++this.loadSeq;
    // One wait for the first map, kept across retries, so borders waiting on it hear when it finally lands.
    if (!this.firstMapWaiting) {
      this.firstMapWaiting = true;
      this.firstMap = new Promise<void>((done) => (this.firstMapDone = () => ((this.firstMapWaiting = false), done())));
    }
    await Promise.resolve();
    const lite = this.opts.quality === 'lite';
    const name = (n: number) => `${this.opts.assets}${lite ? 'emap' : 'map'}-${n}.webp`;
    try {
      // Something on screen fast: the small map alone, with nothing else downloading beside it. City lights,
      // borders and the sharper map follow once the planet is showing (on a slow connection that is seconds
      // sooner).
      const first = lite ? this.mapFor() : 2048;
      const map = await this.image(name(first));
      if (this.disposed || seq !== this.loadSeq || this.lost) return;
      if (!(await this.swap('map', map, seq))) return;
      this.mapSize = first;
      this.dirty = true;
      this.kick();
      this.onReady?.();
      this.firstMapDone();
      // Lit all round on a website card: no night side, so no city lights to fetch.
      const lights =
        lite && this.opts.space
          ? null
          : await this.image(`${this.opts.assets}lights-${lite ? 1024 : 2048}.webp`).catch(() => null);
      if (this.disposed || seq !== this.loadSeq || this.lost) return;
      if (lights && !this.hasLights) {
        if (!(await this.swap('lights', lights, seq))) return;
        this.hasLights = 1;
        this.lightsSize = lite ? 1024 : 2048;
        this.dirty = true;
        this.kick();
      }
      await this.sharpen();
    } catch (e) {
      if (this.disposed || seq !== this.loadSeq) return;
      console.warn('[RankTape Earth] map', e);
      // A dropped connection is usually brief: try again a few times before giving up, so the planet still
      // arrives.
      if (!this.mapSize && this.mapTries < 8) {
        this.mapTries++;
        setTimeout(() => !this.disposed && !this.mapSize && void this.loadMaps(), Math.min(8000, 1000 * this.mapTries));
      } else this.firstMapDone();
    }
  }

  private async sharpen() {
    if (this.opts.quality === 'lite' || this.disposed || this.lost) return this.settle();
    // Not before the first map: loadMaps asks again once it shows, and two maps at once halve the speed of
    // both.
    if (!this.mapSize) return;
    const want = this.mapFor();
    if (want <= this.mapSize) return this.settle();
    if (this.wantSharp >= want) return;
    this.wantSharp = want;
    const seq = this.loadSeq;
    for (const n of [4096, 8192]) {
      if (n > want || n <= this.mapSize) continue;
      try {
        const [img, lights] = await Promise.all([
          this.image(`${this.opts.assets}map-${n}.webp`),
          n === 4096 ? this.image(`${this.opts.assets}lights-4096.webp`).catch(() => null) : null,
        ]);
        if (this.disposed || seq !== this.loadSeq || this.lost) return;
        if (!(await this.swap('map', img, seq))) return;
        if (lights) {
          if (!(await this.swap('lights', lights, seq))) return;
          this.hasLights = 1;
          this.lightsSize = n;
        }
        this.mapSize = n;
        this.dirty = true;
        this.kick();
      } catch {
        break;
      }
    }
    this.settle();
  }

  /** Tell whoever waits for a sharp planet that it's as sharp as it will get. */
  private settle() {
    if (!this.mapSize) return;
    const waiting = this.sharpWaiters;
    this.sharpWaiters = [];
    for (const done of waiting) done();
  }

  /** Puts a new map in the place of the old one. False when the planet has gone meanwhile, or started over. */
  private async swap(which: 'map' | 'lights', img: TexImageSource, seq: number): Promise<boolean> {
    const large = typeof ImageBitmap === 'function' && img instanceof ImageBitmap && img.height > 2 * STRIP;
    const next = large ? await this.inStrips(img as ImageBitmap) : this.texture(img);
    (img as ImageBitmap).close?.();
    if (this.disposed || this.lost) return false;
    if (seq !== this.loadSeq) {
      this.gl.deleteTexture(next);
      return false;
    }
    const old = this.tex[which];
    this.tex[which] = next;
    if (old) this.gl.deleteTexture(old);
    return true;
  }

  /** Country and state borders as sharp lines (they stay crisp at any zoom). */
  private async loadBorders() {
    if (!this.inst) return;
    await this.firstMap;
    try {
      const res = await fetch(`${this.opts.assets}borders.bin`, { mode: 'cors', credentials: 'omit' });
      if (!res.ok) return;
      const b = new Uint8Array(await res.arrayBuffer());
      if (this.disposed || this.lost) return;
      if (String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) !== 'OMB1') return;
      let p = 4;
      const vu = () => {
        let r = 0,
          s = 1,
          c: number;
        do {
          c = b[p++]!;
          r += (c & 127) * s;
          s *= 128;
        } while (c & 128);
        return r;
      };
      const vz = () => {
        const v = vu();
        return v % 2 ? -(v + 1) / 2 : v / 2;
      };
      const seg: number[] = [];
      const R = DEG / 100;
      while (p < b.length) {
        const cls = b[p++]!;
        const n = vu();
        let x = vz(),
          y = vz();
        for (let i = 1; i < n; i++) {
          const nx = x + vz(),
            ny = y + vz();
          seg.push(x * R, y * R, nx * R, ny * R, cls);
          x = nx;
          y = ny;
        }
      }
      const gl = this.gl;
      if (this.buf.lines) gl.deleteBuffer(this.buf.lines);
      this.buf.lines = this.buffer(new Float32Array(seg));
      this.lineCount = seg.length / 5;
      this.bordersOn = true;
      this.dirty = true;
      this.kick();
    } catch {}
  }

  private uploadDots() {
    if (!this.ok || this.lost) return;
    const gl = this.gl;
    const n = this.dots.length;
    const data = new Float32Array(n * 5);
    this.dots.forEach((d, i) => {
      const v = latLonToVec(d.lat, d.lon);
      const size = Math.min(26, 12 + Math.log2(Math.max(1, d.w ?? 1)) * 3.2) * (d.live ? 1.25 : 1);
      data.set([v[0], v[1], v[2], size, d.paid ? 2 : d.live ? 1 : 0], i * 5);
    });
    if (this.buf.dots) gl.deleteBuffer(this.buf.dots);
    this.buf.dots = n ? this.buffer(data) : null;
    this.dotCount = n;
  }

  // layout, picking

  /** Device pixels per CSS pixel: the screen's (up to a limit), or exactly what was asked for (pictures). */
  private ratio(): number {
    return (
      this.opts.pixelRatio ?? Math.max(1, Math.min(this.opts.maxPixelRatio, window.devicePixelRatio || 1) * this.softer)
    );
  }

  private resize() {
    const r = this.host.getBoundingClientRect();
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.dpr = this.ratio();
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    if (this.nameCanvas) {
      this.nameCanvas.width = this.canvas.width;
      this.nameCanvas.height = this.canvas.height;
    }
    this.dirty = true;
    this.render();
    void this.sharpen();
  }

  private frame() {
    if (this.frameFixed) return { cx: this.frameFixed.cx, cy: this.frameFixed.cy, fit: this.frameFixed.r };
    const p = this.pad;
    const fw = Math.max(120, this.w - p.left - p.right);
    const fh = Math.max(120, this.h - p.top - p.bottom);
    return { cx: p.left + fw / 2, cy: p.top + fh / 2, fit: Math.max(60, Math.min(fw, fh) * this.fit) };
  }

  /** The point on the planet under a screen point (world space), or null over space. */
  private hit(clientX: number, clientY: number): V3 | null {
    const r = this.canvas.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1 - this.shift[0];
    const ny = 1 - ((clientY - r.top) / r.height) * 2 - this.shift[1];
    const d = norm([nx * TAN * (this.w / this.h), ny * TAN, -1]);
    const o: V3 = [0, 0, this.camDist];
    const b = o[2] * d[2];
    const disc = b * b - (this.camDist * this.camDist - 1);
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    return [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
  }

  private toGeo(p: V3): { lat: number; lon: number } {
    const q = applyT(this.model, p);
    return { lat: Math.asin(Math.max(-1, Math.min(1, q[1]))) / DEG, lon: Math.atan2(-q[2], q[0]) / DEG };
  }

  /**
   * The view that puts a grabbed place exactly under the finger (closed form: the planet tilts and turns,
   * never rolls).
   */
  private solve(
    geo: { lat: number; lon: number },
    w: V3,
    ref: { lat: number; lon: number } = this.view,
  ): { lat: number; lon: number } | null {
    const gl = geo.lat * DEG;
    const cg = Math.cos(gl);
    if (cg < 1e-3) return null;
    const cx = w[0] / cg;
    if (Math.abs(cx) > 1) return null;
    const base = Math.acos(cx);
    let best: { lat: number; lon: number; cost: number } | null = null;
    for (const lp of [base, -base]) {
      const y1 = Math.sin(gl);
      const z1 = -cg * Math.sin(lp);
      let alpha = Math.atan2(w[2], w[1]) - Math.atan2(z1, y1);
      alpha = Math.atan2(Math.sin(alpha), Math.cos(alpha));
      const lat = alpha / DEG;
      if (Math.abs(lat) > 89) continue;
      let lon = geo.lon - lp / DEG - 90;
      while (lon - ref.lon > 180) lon -= 360;
      while (lon - ref.lon < -180) lon += 360;
      const cost = Math.abs(lat - ref.lat) + Math.abs(lon - ref.lon);
      if (!best || cost < best.cost) best = { lat, lon, cost };
    }
    return best;
  }

  private bindInput() {
    const c = this.canvas;
    const now = () => performance.now();
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.idleUntil = now() + this.restMs;
      this.fly = null;
      this.vel = { lat: 0, lon: 0 };
      this.spinK = 0;
      this.under = null;
      if (this.touches.size === 2 && this.opts.zoom) {
        const [a, b] = [...this.touches.values()];
        this.pinch = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), zoom: this.zoomTo };
        this.drag = null;
        this.aim = null;
        this.holdOn((a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
        return;
      }
      const p = this.hit(e.clientX, e.clientY);
      // Grab the planet where it is on screen right now (it may still be catching up with an earlier move).
      this.aim = { lat: this.view.lat, lon: this.view.lon };
      this.drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        geo: p ? this.toGeo(p) : null,
        moved: false,
        hist: [[now(), this.view.lat, this.view.lon]],
      };
      c.style.cursor = 'grabbing';
      this.kick();
    });
    c.addEventListener('pointermove', (e) => {
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size === 2) {
        const [a, b] = [...this.touches.values()];
        const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        this.zoomTo = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.pinch.zoom * (d / Math.max(1, this.pinch.d))));
        // two fingers also carry the planet with them
        if (this.under) [this.under.x, this.under.y] = [(a!.x + b!.x) / 2, (a!.y + b!.y) / 2];
        this.idleUntil = now() + this.restMs;
        this.kick();
        return;
      }
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
      d.moved = true;
      const aim = this.aim ?? { lat: this.view.lat, lon: this.view.lon };
      const w = d.geo ? this.hit(e.clientX, e.clientY) : null;
      const v = d.geo && w ? this.solve(d.geo, w, aim) : null;
      // The spot that was grabbed goes where the hand is (the view catches up with a little weight). Off the
      // planet, or right at its edge where a tiny move would be a huge turn, the hand turns it at an even
      // pace.
      if (v && Math.abs(v.lon - aim.lon) + Math.abs(v.lat - aim.lat) < 40) {
        aim.lon = v.lon;
        aim.lat = clamp(v.lat, -70, 70);
      } else {
        const k = 1 / (this.radiusPx * DEG);
        aim.lon -= (e.clientX - d.x) * k;
        aim.lat = clamp(aim.lat + (e.clientY - d.y) * k, -70, 70);
        const p = this.hit(e.clientX, e.clientY);
        if (p) {
          // re-grab under the hand, as seen from where the hand has the planet
          const was = this.model;
          this.model = rotation(aim.lat, aim.lon);
          d.geo = this.toGeo(p);
          this.model = was;
        }
      }
      this.aim = aim;
      d.x = e.clientX;
      d.y = e.clientY;
      d.hist.push([now(), aim.lat, aim.lon]);
      if (d.hist.length > 8) d.hist.shift();
      this.idleUntil = now() + this.restMs;
      this.dirty = true;
      this.kick();
    });
    const end = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (this.touches.size < 2) {
        // One finger lifted after a pinch: the other goes on turning the planet, without a jump.
        const [rest] = this.pinch ? this.touches : [];
        this.pinch = null;
        if (rest) {
          const [id, at] = rest;
          const p = this.hit(at.x, at.y);
          this.aim = { lat: this.view.lat, lon: this.view.lon };
          this.drag = {
            id,
            x: at.x,
            y: at.y,
            geo: p ? this.toGeo(p) : null,
            moved: true,
            hist: [[now(), this.view.lat, this.view.lon]],
          };
        }
      }
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      this.drag = null;
      c.style.cursor = 'grab';
      if (!d.moved) {
        if (e.type === 'pointerup') this.onTap?.();
        return;
      }
      // a flick keeps it turning and slows like a real globe
      const t = now();
      const recent = d.hist.filter((h) => t - h[0] < 110);
      // A hand that stopped before letting go means "stay here", not "spin".
      const still = t - (d.hist[d.hist.length - 1]?.[0] ?? 0) > 90;
      if (recent.length >= 2 && !still && !reducedMotion()) {
        const a = recent[0]!,
          b = recent[recent.length - 1]!;
        const dt = Math.max(24, b[0] - a[0]);
        let vlat = (b[1] - a[1]) / dt,
          vlon = (b[2] - a[2]) / dt;
        const sp = Math.hypot(vlat, vlon);
        const top = TOP_SPEED / Math.max(1, this.view.zoom ** 0.7);
        if (sp > top) {
          vlat *= top / sp;
          vlon *= top / sp;
        }
        this.vel = { lat: vlat, lon: vlon };
      }
      this.kick();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    if (this.opts.zoom) {
      c.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          this.fly = null;
          this.vel = { lat: 0, lon: 0 };
          this.spinK = 0;
          this.idleUntil = now() + this.restMs;
          // Some mice count in lines or pages (Firefox), not in pixels.
          const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? this.h : 1;
          const dx = e.deltaX * unit,
            dy = e.deltaY * unit;
          if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy) * 1.2) {
            // Two fingers sideways turn it, as if they lay on it.
            this.aim ??= { lat: this.view.lat, lon: this.view.lon };
            this.aim.lon += dx / (this.radiusPx * DEG);
          } else {
            this.aim = null;
            this.holdOn(e.clientX, e.clientY);
            // A pinch on a trackpad arrives as a wheel with the control key, in far smaller steps.
            const step = e.ctrlKey ? clamp(dy, -24, 24) * 0.011 : clamp(dy, -240, 240) * 0.0016;
            this.zoomTo = clamp(this.zoomTo * Math.exp(-step), MIN_ZOOM, MAX_ZOOM);
          }
          this.kick();
        },
        { passive: false },
      );
      // Twice on a place leans in to that very place; twice again, the whole planet.
      c.addEventListener('dblclick', (e) => {
        const p = this.hit(e.clientX, e.clientY);
        if (this.zoomTo > 1.6 || !p) return this.overview();
        const { lat, lon } = this.toGeo(p);
        this.flyTo(lat, lon, 1.9);
      });
    }
  }

  private go(to: View, ms: number) {
    let lon = to.lon;
    while (lon - this.view.lon > 180) lon -= 360;
    while (lon - this.view.lon < -180) lon += 360;
    this.vel = { lat: 0, lon: 0 };
    this.aim = null;
    this.spinK = 0;
    if (reducedMotion()) {
      this.view = { ...to, lon };
      this.zoomTo = to.zoom;
      this.dirty = true;
      this.kick();
      return;
    }
    this.fly = { from: { ...this.view, zoom: this.zoomTo }, to: { ...to, lon }, t0: performance.now(), ms };
    this.kick();
  }

  // frame loop

  private onVis = () => {
    if (!document.hidden) this.kick();
  };

  /** Start the loop if it's asleep. */
  private kick() {
    if (this.raf || this.disposed || !this.ok) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (t: number) => {
    this.raf = 0;
    if (this.disposed || !this.visible || document.hidden || this.lost) return;
    const dt = Math.min(64, t - (this.last || t));
    this.last = t;
    let moving = this.dirty;
    let spinning = false;
    const upright = this.leaning ? LEANING : UPRIGHT;
    if (this.fly) {
      const k = Math.min(1, (t - this.fly.t0) / this.fly.ms);
      const e = easeInOut(k);
      const { from, to } = this.fly;
      this.view.lat = from.lat + (to.lat - from.lat) * e;
      this.view.lon = from.lon + (to.lon - from.lon) * e;
      this.zoomTo = from.zoom + (to.zoom - from.zoom) * e;
      this.view.zoom = this.zoomTo;
      if (k >= 1) this.fly = null;
      moving = true;
    } else if (this.aim || Math.abs(this.vel.lon) > 1e-5 || Math.abs(this.vel.lat) > 1e-5) {
      // Weight: after a flick the aim keeps going and slows down; the view follows the aim like something
      // heavy.
      const aim = (this.aim ??= { lat: this.view.lat, lon: this.view.lon });
      if (!this.drag) {
        aim.lon += this.vel.lon * dt;
        aim.lat = clamp(aim.lat + this.vel.lat * dt, -70, 70);
        const decay = Math.exp(-dt / GLIDE_MS);
        this.vel.lon *= decay;
        this.vel.lat *= decay;
        if (Math.abs(this.vel.lon) < 1e-5 && Math.abs(this.vel.lat) < 1e-5) this.vel = { lat: 0, lon: 0 };
      }
      const k = 1 - Math.exp(-dt / FOLLOW_MS);
      this.view.lon += (aim.lon - this.view.lon) * k;
      this.view.lat += (aim.lat - this.view.lat) * k;
      if (
        !this.drag &&
        !this.vel.lon &&
        !this.vel.lat &&
        Math.abs(aim.lon - this.view.lon) + Math.abs(aim.lat - this.view.lat) < 0.004
      )
        this.aim = null;
      moving = true;
    } else if (
      !this.drag &&
      !this.pinch &&
      (this.view.lat < upright[0] - 0.05 || this.view.lat > upright[1] + 0.05) &&
      !reducedMotion()
    ) {
      // Let go far north or south, it drifts back to a calm, upright view by itself.
      this.view.lat += (clamp(this.view.lat, upright[0], upright[1]) - this.view.lat) * (1 - Math.exp(-dt / 900));
      moving = true;
    } else if (
      !this.drag &&
      !this.pinch &&
      t > this.idleUntil &&
      !this.hovering &&
      this.opts.spin &&
      !reducedMotion()
    ) {
      // west to east, like the real one; closer in, it turns slower, so the ground glides instead of racing
      // past. It starts gently rather than at full speed.
      this.spinK = Math.min(1, this.spinK + dt / SPIN_RAMP_MS);
      this.view.lon -= ((dt / 1000) * this.opts.spin * easeInOut(this.spinK)) / Math.max(1, this.view.zoom ** 0.85);
      spinning = true;
    }
    if (this.padTo || Math.abs(this.fitTo - this.fit) > 1e-4) {
      const k = 1 - Math.exp(-dt / 120);
      if (this.padTo) {
        const p = this.pad,
          q = this.padTo;
        p.top += (q.top - p.top) * k;
        p.right += (q.right - p.right) * k;
        p.bottom += (q.bottom - p.bottom) * k;
        p.left += (q.left - p.left) * k;
        if (
          Math.abs(q.top - p.top) +
            Math.abs(q.right - p.right) +
            Math.abs(q.bottom - p.bottom) +
            Math.abs(q.left - p.left) <
          0.5
        ) {
          this.pad = { ...q };
          this.padTo = null;
        }
      }
      this.fit += (this.fitTo - this.fit) * k;
      if (Math.abs(this.fitTo - this.fit) < 1e-4) this.fit = this.fitTo;
      moving = true;
    }
    if (this.nightK !== this.nightTo) {
      this.nightK += (this.nightTo - this.nightK) * (1 - Math.exp(-dt / 280));
      if (Math.abs(this.nightTo - this.nightK) < 2e-3) this.nightK = this.nightTo;
      moving = true;
    }
    if (this.calmK !== this.calmTo) {
      this.calmK += (this.calmTo - this.calmK) * (1 - Math.exp(-dt / 420));
      if (Math.abs(this.calmTo - this.calmK) < 2e-3) this.calmK = this.calmTo;
      moving = true;
    }
    if (this.sky?.busy(t) || this.impacts?.busy()) moving = true;
    if (moving || spinning) {
      this.slow = dt > 40 ? this.slow + 1 : Math.max(0, this.slow - 2);
      if (this.slow > 40) {
        this.slow = 0;
        if (this.sky && !this.sky.light) this.sky.light = true;
        else if (this.impacts?.busy() && !this.impacts.light) this.impacts.light = true;
        else if (this.calmTo && this.dpr > 1) {
          this.softer *= 0.75;
          this.resize();
        }
      }
    }
    const zooming = Math.abs(this.zoomTo - this.view.zoom) > 1e-4;
    if (zooming) {
      // Fingers on the glass are followed closely; a wheel's steps are made one smooth move.
      this.view.zoom += (this.zoomTo - this.view.zoom) * (1 - Math.exp(-dt / (this.pinch ? 45 : 130)));
      moving = true;
    }
    if (zooming || this.pinch) this.keepUnder();
    else this.under = null;
    // Leaned in, the map is magnified: a sharper one comes for it, once.
    if (this.opts.zoom && this.zoomTo > this.lookedAt + 0.15) {
      this.lookedAt = this.zoomTo;
      void this.sharpen();
    }
    const pulsing = this.dots.some((d) => d.live) && !reducedMotion();
    const busy = moving || spinning || pulsing || this.said.size > 0 || this.drag !== null;
    // Turning is drawn every frame (half the frames looked like a stutter, worst when close in). Dots that
    // only pulse on a still planet are drawn every other frame, which nobody can tell apart and saves
    // battery. Alone on a screen for hours, it turns so slowly that every other frame is as smooth, for half
    // the power.
    if (this.calmK === 1 && spinning && !moving && !this.said.size) {
      if (this.skip++ % 2 === 0) this.render();
    } else if (moving || spinning || this.said.size) this.render();
    else if (pulsing && this.skip++ % 2 === 0) this.render();
    if (busy) this.raf = requestAnimationFrame(this.tick);
    else if (this.opts.spin && t < this.idleUntil && !reducedMotion()) {
      // Asleep until the idle turn is due: wake up then, so it starts again by itself.
      clearTimeout(this.resumeTimer);
      this.resumeTimer = window.setTimeout(() => this.kick(), this.idleUntil - t + 30);
    }
  };

  /** Camera distance that makes the planet r pixels wide; the picture is shifted so it sits at (cx, cy). */
  private aimCamera() {
    const { cx, cy, fit } = this.frame();
    const r = fit * (this.frameFixed ? 1 : this.view.zoom);
    this.radiusPx = r;
    this.center = [cx, cy];
    const k = (r * TAN) / (this.h / 2);
    this.camDist = Math.sqrt(1 + 1 / (k * k));
    this.shift = [(2 * (cx - this.w / 2)) / this.w, (-2 * (cy - this.h / 2)) / this.h];
    return { cx, cy, r, dist: this.camDist };
  }

  /** Zooming keeps the place under the pointer under the pointer, as a map does. */
  private holdOn(x: number, y: number) {
    // The same gesture going on keeps the very same place, so nothing creeps.
    if (this.under && Math.hypot(this.under.x - x, this.under.y - y) < 4) return;
    const p = this.hit(x, y);
    // At the planet's edge a tiny move is a huge turn: there it zooms to the middle.
    this.under = p && p[2] > 0.42 ? { geo: this.toGeo(p), x, y } : null;
  }

  private keepUnder() {
    const u = this.under;
    if (!u) return;
    this.aimCamera();
    const w = this.hit(u.x, u.y);
    const v = w && w[2] > 0.3 ? this.solve(u.geo, w) : null;
    if (!v || Math.abs(v.lon - this.view.lon) + Math.abs(v.lat - this.view.lat) > 30) {
      this.under = null;
      return;
    }
    this.view.lat = clamp(v.lat, -70, 70);
    this.view.lon = v.lon;
  }

  private updateModel() {
    this.model = rotation(this.view.lat, this.view.lon);
  }

  private render() {
    if (this.disposed || !this.ok || this.lost) return;
    this.dirty = false;
    const gl = this.gl;
    const th = this.opts.space ? THEMES.space : THEMES[this.theme];
    const { cx, cy, r, dist } = this.aimCamera();
    const aspect = this.w / this.h;
    const near = Math.max(0.05, dist - 1.5),
      far = dist + 80;
    const f = 1 / TAN;
    const proj = new Float32Array([
      f / aspect,
      0,
      0,
      0,
      0,
      f,
      0,
      0,
      0,
      0,
      (far + near) / (near - far),
      -1,
      0,
      0,
      (2 * far * near) / (near - far),
      0,
    ]);
    proj[8] = -this.shift[0];
    proj[9] = -this.shift[1];
    const viewM = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -dist, 1]);
    this.updateModel();
    const pv = mul(proj, viewM);
    this.mvp = mul(pv, this.model);

    // The sun, where it really is right now (or where the page wants it).
    const now = Date.now() + this.opts.clockSkew;
    const { sunFrom } = this.opts;
    if (sunFrom) this.sunLocal = latLonToVec(sunFrom[0], this.view.lon + sunFrom[1]);
    else if (now - this.sunAt > 20_000) {
      const s = subsolar(now);
      this.sunLocal = latLonToVec(s.lat, s.lon);
      this.sunAt = now;
    }
    const sunW = apply(this.model, this.sunLocal);
    const camLocal = applyT(this.model, [0, 0, dist]);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const D = this.dpr;

    const seen = this.sky && {
      w: this.w,
      h: this.h,
      dpr: D,
      cx,
      cy,
      r,
      lat: this.view.lat,
      lon: this.view.lon,
      calm: this.calmK,
      top: this.skyTop,
      now: performance.now(),
    };
    if (seen) this.sky!.under(seen);
    const struck = this.impacts?.busy()
      ? { w: this.w, h: this.h, dpr: D, model: this.model, pv, dist, r, now: performance.now() }
      : null;
    if (struck) this.impacts!.under(struck);

    // the glow of the air around the edge
    {
      const P = this.progs.halo;
      gl.useProgram(P.p);
      gl.uniform2f(P.u.uCenter!, cx * D, (this.h - cy) * D);
      gl.uniform1f(P.u.uR!, r * D);
      gl.uniform3fv(P.u.uColor!, th.halo);
      gl.uniform1f(P.u.uAlpha!, th.haloA);
      gl.uniform1f(P.u.uReach!, th.reach);
      const sl = Math.hypot(sunW[0], sunW[1]) || 1;
      gl.uniform2f(P.u.uSunDir!, sunW[0] / sl, sunW[1] / sl);
      gl.uniform1f(P.u.uSunSide!, th.sunSide);
      gl.uniform1f(P.u.uRim!, th.rim);
      this.attr(P.a.aP!, this.buf.quad!, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.off(P);
    }

    // the planet
    {
      const P = this.progs.globe;
      gl.useProgram(P.p);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.uniformMatrix4fv(P.u.uMvp!, false, this.mvp);
      gl.uniform3fv(P.u.uSun!, this.sunLocal);
      gl.uniform3fv(P.u.uCam!, camLocal);
      // Deep space shows only as much night as asked for (none, unless a replay moves the sun).
      const nk = this.opts.space ? this.nightK : 1;
      gl.uniform3f(P.u.uNight!, 1 + (th.night[0]! - 1) * nk, 1 + (th.night[1]! - 1) * nk, 1 + (th.night[2]! - 1) * nk);
      gl.uniform3fv(P.u.uNightTone!, th.nightTone);
      gl.uniform1f(P.u.uNightMix!, th.nightMix * nk);
      gl.uniform2f(P.u.uTerm!, th.term[0], th.term[1]);
      gl.uniform1f(P.u.uLightsOn!, th.lights * nk);
      gl.uniform1f(P.u.uDusk!, th.dusk * nk);
      gl.uniform3fv(P.u.uHaze!, th.haze);
      gl.uniform1f(P.u.uHazeK!, th.hazeK);
      gl.uniform1f(P.u.uHazeSun!, th.hazeSun);
      gl.uniform1f(P.u.uHasLights!, this.hasLights);
      gl.uniform1f(P.u.uGlint!, th.glint);
      // One step on the lights map; sharpening starts once a lights pixel covers more than a screen pixel.
      const lw = this.lightsSize || 2048;
      gl.uniform2f(P.u.uTexel!, 1 / lw, 2 / lw);
      gl.uniform1f(P.u.uSharp!, Math.max(0, Math.min(1.4, (this.view.zoom - 1.2) * 0.55)));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.map);
      gl.uniform1i(P.u.uMap!, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.lights);
      gl.uniform1i(P.u.uLights!, 1);
      this.attr(P.a.aPos!, this.buf.gPos!, 3);
      this.attr(P.a.aUv!, this.buf.gUv!, 2);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buf.gIdx!);
      gl.blendFunc(gl.ONE, gl.ZERO);
      gl.drawElements(gl.TRIANGLES, this.globeCount, gl.UNSIGNED_SHORT, 0);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      this.off(P);
    }

    // borders
    if (this.lineCount && this.progs.line && this.inst && this.buf.lines) {
      const P = this.progs.line;
      const ext = this.inst;
      gl.useProgram(P.p);
      gl.uniformMatrix4fv(P.u.uMvp!, false, this.mvp);
      gl.uniformMatrix4fv(P.u.uModel!, false, this.model);
      gl.uniform3f(P.u.uCamW!, 0, 0, dist);
      gl.uniform2f(P.u.uView!, this.canvas.width, this.canvas.height);
      const z = this.view.zoom;
      gl.uniform1f(P.u.uW1!, th.lineW * D * Math.min(1.5, 0.85 + z * 0.18));
      gl.uniform1f(P.u.uW2!, 0.36 * D);
      gl.uniform1f(P.u.uA1!, th.lineA);
      gl.uniform1f(P.u.uA2!, Math.max(0, Math.min(1, (z - 1.15) / 0.6)) * 0.28 + (r * D > 1300 ? 0.1 : 0));
      gl.uniform3fv(P.u.uSun!, this.sunLocal);
      gl.uniform3fv(P.u.uColor!, th.line);
      gl.uniform3fv(P.u.uNightColor!, th.lineNight);
      gl.uniform1f(P.u.uNightA!, 1 - 0.4 * (this.opts.space ? this.nightK : 1));
      this.attr(P.a.aCorner!, this.buf.corner!, 2);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.lines);
      const stride = 20;
      for (const [name, size, off] of [
        ['aA', 2, 0],
        ['aB', 2, 8],
        ['aK', 1, 16],
      ] as const) {
        const loc = P.a[name]!;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
        ext.vertexAttribDivisorANGLE(loc, 1);
      }
      ext.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, this.lineCount);
      for (const name of ['aA', 'aB', 'aK']) ext.vertexAttribDivisorANGLE(P.a[name]!, 0);
      this.off(P);
    }

    // dots
    if (this.dotCount && this.buf.dots) {
      const P = this.progs.dot;
      gl.useProgram(P.p);
      gl.uniformMatrix4fv(P.u.uMvp!, false, this.mvp);
      gl.uniformMatrix4fv(P.u.uModel!, false, this.model);
      gl.uniform3f(P.u.uCamW!, 0, 0, dist);
      gl.uniform1f(P.u.uDpr!, D);
      gl.uniform3f(P.u.uLive!, 0.09, 0.64, 0.29);
      gl.uniform3f(P.u.uRecent!, 0.2, 0.42, 0.95);
      gl.uniform3f(P.u.uMoney!, 0.96, 0.62, 0.04);
      gl.uniform1f(P.u.uTime!, (performance.now() - this.t0) / 1000);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.dots);
      gl.enableVertexAttribArray(P.a.aPos!);
      gl.vertexAttribPointer(P.a.aPos!, 3, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(P.a.aSize!);
      gl.vertexAttribPointer(P.a.aSize!, 1, gl.FLOAT, false, 20, 12);
      gl.enableVertexAttribArray(P.a.aKind!);
      gl.vertexAttribPointer(P.a.aKind!, 1, gl.FLOAT, false, 20, 16);
      gl.drawArrays(gl.POINTS, 0, this.dotCount);
      this.off(P);
    }

    if (struck) this.impacts!.over(struck);

    this.onFrame?.(cx, cy, r);
    this.placePins();
    this.drawNames();
  }

  // names: countries, cities and seas, like a map

  /**
   * Names from Natural Earth (public domain). A country shows in the viewer's own language when it has a
   * code.
   */
  private async loadNames() {
    try {
      const res = await fetch(`${this.opts.assets}labels.json`);
      if (!res.ok || this.disposed) return;
      const d = (await res.json()) as {
        countries: Array<[number, number, string, string, number]>;
        cities: Array<[number, number, string, number, number]>;
        seas?: Array<[number, number, string]>;
      };
      let local: Intl.DisplayNames | null = null;
      try {
        local = new Intl.DisplayNames([navigator.language, 'en'], { type: 'region' });
      } catch {}
      const all: NameItem[] = [];
      for (const [lat, lon, name, iso, rank] of d.countries)
        all.push({
          v: latLonToVec(lat, lon),
          text: (iso && local?.of(iso)) || name,
          kind: 'country',
          rank,
          order: rank <= 3 ? rank : rank + 1.2,
        });
      for (const [lat, lon, name, rank, capital] of d.cities)
        all.push({
          v: latLonToVec(lat, lon),
          text: name,
          kind: 'city',
          rank,
          order: 2.6 + rank * 0.75 - capital * 0.3,
        });
      for (const [lat, lon, name] of d.seas ?? [])
        all.push({ v: latLonToVec(lat, lon), text: name, kind: 'sea', rank: 0, order: 9 });
      all.sort((a, b) => a.order - b.order);
      this.names = { all };
      const cv = document.createElement('canvas');
      cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
      cv.setAttribute('aria-hidden', 'true');
      cv.width = this.canvas.width;
      cv.height = this.canvas.height;
      this.canvas.after(cv);
      this.nameCanvas = cv;
      this.nameCtx = cv.getContext('2d');
      this.dirty = true;
      this.kick();
    } catch {}
  }

  /**
   * One name, drawn once into a small picture and reused every frame: text is slow to draw, pictures are
   * quick.
   */
  private sprite(text: string, kind: NameKind, size: number, light: boolean): HTMLCanvasElement {
    const D = this.dpr;
    const key = `${kind}|${light ? 1 : 0}|${D}|${size}|${text}`;
    const had = this.sprites.get(key);
    if (had) return had;
    // Like a printed atlas: countries in a calm medium weight, towns small beside their dot, seas in spaced
    // italics.
    const weight = kind === 'sea' ? 'italic 500' : kind === 'country' ? (size >= 13 ? '600' : '560') : '500';
    const font = `${weight} ${size}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, Roboto, sans-serif`;
    const lines = kind === 'sea' ? text.split(' ').map((w) => w.split('').join('\u2009')) : [text];
    const s = document.createElement('canvas');
    const g0 = s.getContext('2d')!;
    g0.font = font;
    const tw = Math.ceil(Math.max(...lines.map((l) => g0.measureText(l).width)));
    const dot = kind === 'city' ? 8 : 0;
    const lineH = Math.ceil(size * 1.24);
    const w = tw + 6 + dot;
    const h = lineH * lines.length + 5;
    s.width = Math.ceil(w * D);
    s.height = Math.ceil(h * D);
    const g = s.getContext('2d')!;
    g.scale(D, D);
    g.font = font;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.strokeStyle = light ? 'rgba(6, 10, 24, 0.62)' : 'rgba(255, 255, 255, 0.84)';
    const ink = light ? 'rgba(242, 245, 250, 0.95)' : 'rgba(34, 38, 46, 0.86)';
    g.fillStyle = kind === 'sea' ? (light ? 'rgba(170, 200, 245, 0.85)' : 'rgba(238, 244, 255, 0.82)') : ink;
    if (dot) {
      g.beginPath();
      g.arc(5.5, h / 2, 2.1, 0, Math.PI * 2);
      g.lineWidth = 1.6;
      g.stroke();
      g.fillStyle = ink;
      g.fill();
    }
    g.lineWidth = 2.6;
    lines.forEach((line, i) => {
      const y = 2.5 + lineH * (i + 0.5) + 0.5;
      if (kind === 'sea') {
        g.textAlign = 'center';
        g.fillText(line, w / 2, y);
        return;
      }
      g.strokeText(line, 3 + dot, y);
      g.fillText(line, 3 + dot, y);
    });
    if (this.sprites.size > 1600) this.sprites.clear();
    this.sprites.set(key, s);
    return s;
  }

  /**
   * The names that fit: the more of the planet the screen shows, the more names, most important first, never
   * on top of each other or of a person's pin. They fade out before the planet's edge, and read light on its
   * night side.
   */
  /** A face that stands aside for its neighbours keeps a fine line to the very spot its person is at. */
  private drawSpots(c: CanvasRenderingContext2D, D: number) {
    for (const pin of this.pins.values()) {
      const off = pin.aside;
      if (!pin.apart || !off || Math.hypot(off.x, off.y) < pin.apart * 0.4) continue;
      const p = this.project(pin.lat, pin.lon);
      const seen = Math.min(1, (p.facing - 0.02) / 0.28);
      if (seen <= 0) continue;
      const x = p.x * D,
        y = p.y * D;
      c.globalAlpha = seen;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + off.x * D, y + off.y * D);
      c.lineWidth = 3 * D;
      c.strokeStyle = 'rgba(8, 20, 48, 0.28)';
      c.stroke();
      c.lineWidth = 1.4 * D;
      c.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      c.stroke();
      c.beginPath();
      c.arc(x, y, 3.2 * D, 0, Math.PI * 2);
      c.fillStyle = '#fff';
      c.fill();
      c.lineWidth = 1.2 * D;
      c.strokeStyle = 'rgba(8, 20, 48, 0.55)';
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  private drawNames() {
    const c = this.nameCtx;
    const N = this.names;
    if (!c || !N || !this.nameCanvas) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.nameCanvas.width, this.nameCanvas.height);
    const r = this.radiusPx;
    const D = this.dpr;
    this.drawSpots(c, D);
    if (r < 150 || this.calmK > 0.98) return;
    const countryMax = 1.9 + (r - 180) / 115;
    const cityMax = (r - 400) / 110;
    const m = this.mvp;
    const model = this.model;
    const dist = this.camDist;
    const sun = this.sunLocal;
    const dark = this.theme === 'dark';
    // People's pins come first: no name hides under a face.
    const boxes: number[] = [...this.pinBoxes];
    let shown = 0;
    for (const n of N.all) {
      if (n.kind === 'country' ? n.rank > countryMax : n.kind === 'city' ? n.rank > cityMax : r < 260 || r > 1400)
        continue;
      const v = n.v;
      const p = apply(model, v);
      const toCam = norm([-p[0], -p[1], dist - p[2]]);
      const facing = p[0] * toCam[0] + p[1] * toCam[1] + p[2] * toCam[2];
      if (facing < 0.34) continue;
      const X = m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2] + m[12]!;
      const Y = m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2] + m[13]!;
      const W = m[3]! * v[0] + m[7]! * v[1] + m[11]! * v[2] + m[15]!;
      const x = ((X / W + 1) / 2) * this.w;
      const y = ((1 - Y / W) / 2) * this.h;
      if (x < -60 || y < -20 || x > this.w + 60 || y > this.h + 20) continue;
      // In deep space the night side is only an evening shade, so names stay dark on it.
      const night = !this.opts.space && v[0] * sun[0] + v[1] * sun[1] + v[2] * sun[2] < -0.06;
      const size =
        n.kind === 'country' ? (n.rank <= 2 ? 13.5 : n.rank <= 4 ? 12.5 : 11.5) : n.kind === 'city' ? 11 : 11.5;
      const img = this.sprite(n.text, n.kind, size, (dark && !this.opts.space) || night);
      const w = img.width / D;
      const h = img.height / D;
      // Countries and seas centre on their spot; a city's dot sits on its spot with the name to the right.
      const x0 = n.kind === 'city' ? x - 5.5 : x - w / 2;
      const y0 = y - h / 2;
      let free = true;
      for (let i = 0; i < boxes.length; i += 4) {
        if (x0 < boxes[i + 2]! && x0 + w > boxes[i]! && y0 < boxes[i + 3]! && y0 + h > boxes[i + 1]!) {
          free = false;
          break;
        }
      }
      if (!free) continue;
      boxes.push(x0 - 2, y0 - 1, x0 + w + 2, y0 + h + 1);
      c.globalAlpha = Math.min(1, (facing - 0.34) / 0.16) * (n.kind === 'sea' ? 0.85 : 1) * (1 - this.calmK);
      c.drawImage(img, Math.round(x0 * D), Math.round(y0 * D));
      if (++shown > 160) break;
    }
    c.globalAlpha = 1;
  }

  private attr(loc: number, b: WebGLBuffer, size: number) {
    if (loc < 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }

  private off(P: Prog) {
    for (const loc of Object.values(P.a)) if (loc >= 0) this.gl.disableVertexAttribArray(loc);
  }

  /**
   * People in neighbouring cities stand side by side, not on top of each other. Each is drawn back to their
   * own place all the time and steps aside only as far as the others need, so leaning in puts everybody
   * exactly where they are. Towards the planet's edge they need less and less: nobody is pushed off it into
   * space.
   */
  private makeRoom() {
    const at: Array<{ pin: EarthPin; need: number; x: number; y: number; x0: number; y0: number }> = [];
    for (const pin of this.pins.values()) {
      if (!pin.apart) continue;
      const p = this.project(pin.lat, pin.lon);
      if (p.facing <= 0.02) {
        pin.aside = undefined;
        continue;
      }
      if (at.length < 140)
        at.push({
          pin,
          need: pin.apart * Math.min(1, p.facing / 0.45),
          x0: p.x,
          y0: p.y,
          x: p.x + (pin.aside?.x ?? 0) * 0.9,
          y: p.y + (pin.aside?.y ?? 0) * 0.9,
        });
    }
    for (let turn = 0; turn < 4; turn++) {
      for (let i = 0; i < at.length; i++) {
        for (let j = i + 1; j < at.length; j++) {
          const a = at[i]!,
            b = at[j]!;
          const want = (a.need + b.need) / 2;
          let dx = b.x - a.x,
            dy = b.y - a.y;
          if (Math.abs(dx) >= want || Math.abs(dy) >= want) continue;
          let d = Math.hypot(dx, dy);
          if (d >= want) continue;
          // the very same spot: each its own direction, always the same one
          if (d < 0.5) [dx, dy, d] = [Math.cos(j * 2.4), Math.sin(j * 2.4), 1];
          const push = (want - Math.min(d, want)) / 2 / d;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
        }
      }
    }
    for (const { pin, x, y, x0, y0 } of at) {
      const far = Math.hypot(x - x0, y - y0);
      const k = far > 110 ? 110 / far : 1;
      pin.aside = { x: (x - x0) * k, y: (y - y0) * k };
    }
  }

  /** Put each HTML pin over its place; it fades out as it turns away over the edge. */
  private placePins() {
    const taken = this.pinBoxes;
    taken.length = 0;
    if (!this.pins.size && !this.said.size) return;
    const dist = this.camDist;
    this.makeRoom();
    const place = (
      lat: number,
      lon: number,
      el: HTMLElement,
      dx = 0,
      dy = 0,
      box?: [number, number, number, number],
      giveWay = false,
    ) => {
      const p = apply(this.model, latLonToVec(lat, lon));
      const toCam = norm([-p[0], -p[1], dist - p[2]]);
      const facing = p[0] * toCam[0] + p[1] * toCam[1] + p[2] * toCam[2];
      if (facing <= 0.02) {
        if (el.style.visibility !== 'hidden') el.style.visibility = 'hidden';
        return;
      }
      const m = this.mvp;
      const v = latLonToVec(lat, lon);
      const X = m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2] + m[12]!;
      const Y = m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2] + m[13]!;
      const W = m[3]! * v[0] + m[7]! * v[1] + m[11]! * v[2] + m[15]!;
      const x = ((X / W + 1) / 2) * this.w + dx;
      const y = ((1 - Y / W) / 2) * this.h + dy;
      const fade = Math.min(1, (facing - 0.02) / 0.28);
      if (box) {
        const l = x + box[0],
          t = y + box[1],
          r = x + box[2],
          b = y + box[3];
        // Near the edge the planet squeezes places together: the later pin steps aside rather than cover one.
        if (giveWay) {
          for (let i = 0; i < taken.length; i += 4) {
            if (l < taken[i + 2]! - 2 && r > taken[i]! + 2 && t < taken[i + 3]! - 2 && b > taken[i + 1]! + 2) {
              if (el.style.visibility !== 'hidden') el.style.visibility = 'hidden';
              return;
            }
          }
        }
        if (fade > 0.3) taken.push(l, t, r, b);
      }
      el.style.visibility = 'visible';
      // Moved only, never scaled, and on whole screen pixels: a pin drawn once at a smaller size and then
      // grown stays blurred in some browsers, and half a pixel off softens its edges.
      const D = this.dpr;
      el.style.transform = `translate3d(${(Math.round(x * D) / D).toFixed(2)}px, ${(Math.round(y * D) / D).toFixed(2)}px, 0)`;
      el.style.opacity = fade.toFixed(3);
      el.style.zIndex = String(Math.round(facing * 100));
    };
    for (const pin of this.pins.values())
      place(
        pin.lat,
        pin.lon,
        pin.el,
        (pin.dx ?? 0) + (pin.aside?.x ?? 0),
        (pin.dy ?? 0) + (pin.aside?.y ?? 0),
        pin.box ?? [-20, -20, 20, 20],
        pin.giveWay,
      );
    for (const r of this.said) place(r.lat, r.lon, r.el);
  }
}
