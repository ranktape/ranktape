export interface SkyView {
  /** the box in CSS px, and device px per CSS px */
  w: number;
  h: number;
  dpr: number;
  /** the planet on screen, CSS px */
  cx: number;
  cy: number;
  r: number;
  /** where the planet is turned to: the sky follows it, far more slowly */
  lat: number;
  lon: number;
  /**
   * 0: behind a screen with words on it. 1: nothing but the planet, so the night may be darker and the stars
   * brighter.
   */
  calm: number;
  /** it fades in over this many px from the top (0: not at all) */
  top: number;
  now: number;
}
export interface EarthSky {
  /** the stars and the Milky Way: before the planet is drawn */
  under(v: SkyView): void;
  /** stars only, for a computer that can't keep up */
  light: boolean;
  /** something is moving by itself: keep drawing */
  busy(now: number): boolean;
  /** everything is here, or never will be */
  ready: Promise<void>;
  dispose(): void;
}
export interface SkyHost {
  assets: string;
  /** the planet's first map is in: the sky never makes it wait */
  after: Promise<void>;
  /** draw again */
  wake: () => void;
  /** show the finished sky at once (a picture to download) */
  still: boolean;
}
export type SkyMaker = (gl: WebGLRenderingContext, host: SkyHost) => EarthSky;

const DEG = Math.PI / 180;
/** How much sky the screen shows, top to bottom: wide, like looking up on a clear night. */
const LENS = 1 / Math.tan((58 / 2) * DEG);
/**
 * Where the sky stands at first: the bright heart of the Milky Way beside the planet, the band crossing on a
 * slant.
 */
const START = { along: 30, up: 5, slant: 27 };
/** The sky's turn for each degree of the planet's. */
const FOLLOW = { lon: 0.14, lat: 0.22 };
const COME_OUT_MS = 2600;

const STAR_VS = `
attribute vec3 aDir; attribute vec2 aLook;
uniform mat3 uSky; uniform vec2 uLens; uniform float uDpr; uniform float uOut; uniform float uTime; uniform float uCalm; uniform float uTop;
varying vec4 vC; varying float vSoft;
void main() {
  vec3 c = uSky * aDir;
  // 0 for the faintest star in the file, 1 for Sirius
  float b = 1.0 - clamp(aLook.x * 1.0989, 0.0, 1.0);
  float shine = 0.16 + 0.95 * pow(b, 1.45);
  // the bright ones breathe a little, each in its own time
  float own = fract(dot(aDir, vec3(12.9898, 78.233, 37.719)) * 43.7585);
  // (a whole number of breaths in 1,000 seconds, where uTime starts again: left on all day, nothing ever jumps)
  shine *= 1.0 + 0.16 * smoothstep(0.3, 0.6, b) * sin(uTime * floor((0.7 + own) * 159.15494) * 0.0062831853 + own * 40.0);
  shine *= smoothstep(0.0, 0.25, uOut * 1.25 - (1.0 - b)) * (1.0 + 0.35 * uCalm);
  // blue, white, straw and orange, as measured; softly, the way an eye sees them
  float h = aLook.y;
  vec3 tint = h < 0.17 ? mix(vec3(0.66, 0.79, 1.0), vec3(0.86, 0.92, 1.0), h / 0.17)
    : h < 0.42 ? mix(vec3(0.86, 0.92, 1.0), vec3(1.0, 0.98, 0.94), (h - 0.17) / 0.25)
    : mix(vec3(1.0, 0.98, 0.94), vec3(1.0, 0.8, 0.62), min(1.0, (h - 0.42) / 0.4));
  float size = 1.7 + 1.5 * b + 13.0 * pow(b, 3.4);
  vSoft = smoothstep(2.6, 6.0, size);
  vC = vec4(tint, shine);
  gl_PointSize = max(2.0, size * uDpr);
  gl_Position = vec4(c.xy * uLens, 0.0, -c.z);
  vC.a *= smoothstep(-0.001, uTop, 1.0 - gl_Position.y / max(0.001, gl_Position.w));
}`;

const STAR_FS = `
precision mediump float;
varying vec4 vC; varying float vSoft;
void main() {
  float d = length(gl_PointCoord * 2.0 - 1.0);
  if (d > 1.0) discard;
  // a small star is a point; a bright one is a sharp point in its own faint glow
  float point = 1.0 - smoothstep(0.35, 1.0, d);
  float core = exp(-d * d * 38.0) + 0.2 * exp(-d * d * 7.0) * (1.0 - d);
  float a = min(1.0, mix(point, core, vSoft) * vC.a);
  gl_FragColor = vec4(mix(vC.rgb, vec3(1.0), vSoft * exp(-d * d * 60.0)) * a, a);
}`;

const FULL_VS = `attribute vec2 aP; void main() { gl_Position = vec4(aP, 0.0, 1.0); }`;

const BAND_FS = `
precision highp float;
uniform sampler2D uBand; uniform mat3 uBack; uniform vec2 uLens; uniform vec2 uSize; uniform vec3 uDisc; uniform float uOut; uniform float uCalm; uniform float uTop;
void main() {
  if (distance(gl_FragCoord.xy, uDisc.xy) < uDisc.z * 0.98) discard;
  vec2 p = gl_FragCoord.xy / uSize * 2.0 - 1.0;
  vec3 d = normalize(uBack * vec3(p / uLens, -1.0));
  float b = degrees(asin(clamp(d.z, -1.0, 1.0)));
  vec3 t = texture2D(uBand, vec2(0.5 - atan(d.y, d.x) / 6.2831853, (43.0 - b) / 90.0)).rgb;
  t *= smoothstep(-46.5, -39.0, b) * (1.0 - smoothstep(30.0, 42.5, b));
  // its own colours, cooled: this sky is blue
  float l = dot(t, vec3(0.3, 0.6, 0.1));
  t = mix(l * vec3(0.8, 0.9, 1.16), t, 0.42);
  vec3 c = pow(t, vec3(1.75)) * (0.56 + 0.14 * uCalm) * uOut * smoothstep(-0.001, uTop, 1.0 - p.y);
  // a grain finer than one step of grey, so the soft light never shows rings
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  c = max(vec3(0.0), c + (n - 0.5) / 255.0);
  // the darkness of a night with nothing else on the screen
  float dark = 0.86 * uCalm;
  gl_FragColor = vec4(c + vec3(0.008, 0.016, 0.04) * dark, max(dark, max(c.r, max(c.g, c.b))));
}`;

type M3 = [number, number, number, number, number, number, number, number, number];
const times = (a: M3, b: M3): M3 => {
  const o = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c]! += a[r * 3 + k]! * b[k * 3 + c]!;
  return o as M3;
};
/** The Milky Way's own directions (x to its heart, z up) to the screen's (x right, y up, z towards us). */
export function skyTurn(lat: number, lon: number): M3 {
  const l = (START.along + lon * FOLLOW.lon) * DEG,
    p = (START.up + lat * FOLLOW.lat) * DEG,
    s = START.slant * DEG;
  const cl = Math.cos(l),
    sl = Math.sin(l),
    cp = Math.cos(p),
    sp = Math.sin(p),
    cs = Math.cos(s),
    ss = Math.sin(s);
  // look along the band at longitude l, then up by p, then lean
  const look: M3 = [sl, -cl, 0, 0, 0, 1, -cl, -sl, 0];
  const up: M3 = [1, 0, 0, 0, cp, sp, 0, -sp, cp];
  const lean: M3 = [cs, -ss, 0, ss, cs, 0, 0, 0, 1];
  return times(lean, times(up, look));
}
const columns = (m: M3) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Downloaded once for every planet on the page. A failed download is tried again by the next planet. */
const had = new Map<string, Promise<Blob>>();
function file(url: string): Promise<Blob> {
  let p = had.get(url);
  if (!p) {
    p = fetch(url, { credentials: 'omit' }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.blob();
    });
    had.set(url, p);
    p.catch(() => had.delete(url));
  }
  return p;
}

interface Program {
  p: WebGLProgram;
  a: Record<string, number>;
  u: Record<string, WebGLUniformLocation | null>;
}
/** The real sky. Pass it to the Earth as `sky`. */
export const realSky: SkyMaker = (gl, host) => {
  let gone = false;
  let stars: { buffer: WebGLBuffer | null; n: number } | null = null;
  let band: WebGLTexture | null = null;
  let since = 0;

  const program = (vs: string, fs: string, attrs: string[], unis: string[]): Program => {
    const p = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error('Sky shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error('Sky program: ' + gl.getProgramInfoLog(p));
    return {
      p,
      a: Object.fromEntries(attrs.map((n) => [n, gl.getAttribLocation(p, n)])),
      u: Object.fromEntries(unis.map((n) => [n, gl.getUniformLocation(p, n)])),
    };
  };
  const star = program(
    STAR_VS,
    STAR_FS,
    ['aDir', 'aLook'],
    ['uSky', 'uLens', 'uDpr', 'uOut', 'uTime', 'uCalm', 'uTop'],
  );
  const full = program(
    FULL_VS,
    BAND_FS,
    ['aP'],
    ['uBand', 'uBack', 'uLens', 'uSize', 'uDisc', 'uOut', 'uCalm', 'uTop'],
  );
  const buffer = (data: ArrayBufferView<ArrayBuffer>) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };
  const screen = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]));

  const loadStars = async () => {
    const data = await (await file(`${host.assets}stars.bin`)).arrayBuffer();
    if (gone || gl.isContextLost()) return;
    const n = new Uint32Array(data, 0, 1)[0]!;
    const lon = new Uint16Array(data, 4, n),
      lat = new Uint16Array(data, 4 + n * 2, n),
      mag = new Uint8Array(data, 4 + n * 4, n),
      hue = new Uint8Array(data, 4 + n * 5, n);
    // eight bytes a star: its direction as three whole numbers, then its brightness and colour
    const out = new ArrayBuffer(n * 8);
    const dir = new Int16Array(out),
      look = new Uint8Array(out);
    for (let i = 0; i < n; i++) {
      const l = (lon[i]! / 65535) * 2 * Math.PI,
        b = ((lat[i]! / 65535) * 180 - 90) * DEG;
      dir[i * 4] = Math.round(Math.cos(b) * Math.cos(l) * 32767);
      dir[i * 4 + 1] = Math.round(Math.cos(b) * Math.sin(l) * 32767);
      dir[i * 4 + 2] = Math.round(Math.sin(b) * 32767);
      look[i * 8 + 6] = mag[i]!;
      look[i * 8 + 7] = hue[i]!;
    }
    stars = { buffer: buffer(look), n };
  };
  const loadBand = async () => {
    const pic = await createImageBitmap(await file(`${host.assets}milky-way.webp`), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
    // An old graphics card that can't hold it keeps the stars.
    if (!gone && !gl.isContextLost() && pic.width <= (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)) {
      band = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, band);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, pic);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    pic.close();
  };
  // Without one of the two the other still makes a sky, and without both the planet still turns.
  const quietly = (what: string) => (e: unknown) => console.warn(`The Earth's ${what} didn't load`, e);
  const ready = host.after
    .then(() =>
      gone ? undefined : Promise.all([loadStars().catch(quietly('stars')), loadBand().catch(quietly('Milky Way'))]),
    )
    .then(() => {
      if (gone) return;
      since = performance.now();
      host.wake();
    });

  const out = (now: number) => (since ? (host.still ? 1 : Math.min(1, (now - since) / COME_OUT_MS)) : 0);
  const line = (
    loc: number,
    b: WebGLBuffer | null,
    size: number,
    type: number,
    norm: boolean,
    stride: number,
    at: number,
  ) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, type, norm, stride, at);
  };
  const off = (P: Program) => Object.values(P.a).forEach((loc) => loc >= 0 && gl.disableVertexAttribArray(loc));

  return {
    ready,
    light: false,
    under(v) {
      const lens = [(LENS * v.h) / v.w, LENS] as const;
      const m = skyTurn(v.lat, v.lon);
      const shown = out(v.now);
      if (band && !this.light) {
        gl.useProgram(full.p);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, band);
        gl.uniform1i(full.u.uBand!, 0);
        gl.uniformMatrix3fv(full.u.uBack!, false, m);
        gl.uniform2f(full.u.uLens!, lens[0], lens[1]);
        gl.uniform2f(full.u.uSize!, v.w * v.dpr, v.h * v.dpr);
        gl.uniform3f(full.u.uDisc!, v.cx * v.dpr, (v.h - v.cy) * v.dpr, v.r * v.dpr);
        // the band is the last to come out
        gl.uniform1f(full.u.uOut!, shown * shown * (3 - 2 * shown));
        gl.uniform1f(full.u.uCalm!, v.calm);
        gl.uniform1f(full.u.uTop!, (2 * v.top) / v.h);
        line(full.a.aP!, screen, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        off(full);
      }
      if (stars) {
        gl.useProgram(star.p);
        gl.uniformMatrix3fv(star.u.uSky!, false, columns(m));
        gl.uniform2f(star.u.uLens!, lens[0], lens[1]);
        gl.uniform1f(star.u.uDpr!, v.dpr);
        gl.uniform1f(star.u.uOut!, shown);
        gl.uniform1f(star.u.uTime!, host.still ? 0 : (v.now / 1000) % 1000);
        gl.uniform1f(star.u.uCalm!, v.calm);
        gl.uniform1f(star.u.uTop!, (2 * v.top) / v.h);
        gl.blendFunc(gl.ONE, gl.ONE);
        line(star.a.aDir!, stars.buffer, 3, gl.SHORT, true, 8, 0);
        line(star.a.aLook!, stars.buffer, 2, gl.UNSIGNED_BYTE, true, 8, 6);
        gl.drawArrays(gl.POINTS, 0, stars.n);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        off(star);
      }
    },
    busy: (now) => since > 0 && !host.still && now - since < COME_OUT_MS,
    dispose() {
      gone = true;
      if (gl.isContextLost()) return;
      for (const b of [stars?.buffer, screen]) if (b) gl.deleteBuffer(b);
      if (band) gl.deleteTexture(band);
      for (const P of [star, full]) gl.deleteProgram(P.p);
    },
  };
};
