/**
 * The web as a mountain: 126 million websites, the strongest at the top. It is made of tens of thousands of
 * thin rods of clear ice, and each is as high as the strength our map gives the websites that stand there
 * (terrain.ts).
 *
 * The graphics card works out the light for the whole mountain at once (`SHADE`): for every needle, up to
 * which height the others keep the sun from it, and how much sky it sees. That takes a few thousandths of a
 * second, so the sun can move. After that a frame is one drawing. The canvas is see-through: the page itself
 * is the ground, and the mountain's shadow falls on it. Panes of glass can lie on it and bend what they cover
 * (glass.ts). WebGL 2, no library.
 */
import { between, clamp, ease, eye, linear, meets, mix, rad, seenAt, view, type Camera } from './camera';
import { withoutCard } from './card';
import { Glass, type Pane } from './glass';
import type { Shape, Terrain } from './terrain';
import { Wake } from './wake';

/** The page's ground (styles.css, --ground). */
const GROUND = [236, 243, 250] as const;
const PAGE = GROUND.map(linear) as [number, number, number];

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;
/** Needles stand like the cells of a honeycomb: which one is at this spot, and how high it is. */
const CELLS = `
uniform sampler2D u_high;
uniform float u_apart;
uniform ivec2 u_size;
const float ROW = .8660254;
ivec2 cell(vec2 p) { float r = round(p.y / (u_apart * ROW)); return ivec2(round(p.x / u_apart - .5 * mod(abs(r), 2.)), r) + u_size / 2; }
vec2 middle(ivec2 q) { vec2 c = vec2(q - u_size / 2); return vec2(c.x + .5 * mod(abs(c.y), 2.), c.y * ROW) * u_apart; }
float tall(ivec2 q) { return any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, u_size)) ? 0. : texelFetch(u_high, q, 0).r; }
`;
const FULL = `${HEAD}
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1., 0., 1.); }`;

/** For every needle (and, for the page around it, every spot of the ground): the sun and the sky. */
const SHADE = `${HEAD}${CELLS}
uniform vec3 u_sun;
uniform vec4 u_ground;  // the ground's box; empty when it's about the needles
layout(location=0) out vec4 o_sun;
layout(location=1) out vec4 o_sky;
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  bool ground = u_ground.z > u_ground.x;
  vec2 p = ground ? mix(u_ground.xy, u_ground.zw, gl_FragCoord.xy / vec2(GROUND)) : middle(q);
  float h = ground ? 0. : tall(q);
  vec3 e = normalize(vec3(u_sun.z, 0., -u_sun.x)), f = cross(u_sun, e);
  float sum = 0., most = 0., least = 99., seen = 0.;
  for (int i = 0; i < SUNS; i++) {
    // The sun is a disc, not a point: soft edges.
    float a = float(i) * 2.39996, r = sqrt((float(i) + .5) / float(SUNS)) * .055;
    vec3 l = normalize(u_sun + e * cos(a) * r + f * sin(a) * r);
    float flat_ = length(l.xz), rise = l.y / flat_, s = -1., t = u_apart * .9;
    vec2 d = l.xz / flat_;
    for (int k = 0; k < WALK; k++) {
      if (t * rise > TOP) break;
      s = max(s, tall(cell(p + d * t)) - t * rise);
      t += u_apart * (.9 + float(k) * .045);
    }
    sum += s; most = max(most, s); least = min(least, s);
    seen += smoothstep(-.3, .3, h - s);
  }
  float s = max(0., sum / float(SUNS)) / 64.;
  o_sun = vec4(floor(s * 255.) / 255., fract(s * 255.), clamp((most - least) * .5 / 8., 0., 1.), seen / float(SUNS));
  float up = 0.;
  for (int i = 0; i < SKIES; i++) {
    float a = (float(i) + .5) * 6.2831853 / float(SKIES), g = 0., r = u_apart;
    vec2 d = vec2(cos(a), sin(a));
    // On the page only what is close by takes light away: a mountain far off is no shadow.
    for (int k = 0; k < (ground ? 5 : 9); k++) { g = max(g, (tall(cell(p + d * r)) - h) / r); r *= 1.62; }
    up += 1. / (1. + g * g);
  }
  o_sky = vec4(up / float(SKIES), 0., 0., 1.);
}`;

const NEEDLES = `${HEAD}${CELLS}
layout(location=0) in vec3 a_v;   // which corner; 0 the foot, 1 the head; which side, or 9 for the top
layout(location=1) in uint i_id;   // which needle; the highest bit says it is a green one
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform mat4 u_view;
uniform vec3 u_eye;
uniform float u_rise;  // 0 flat, 1 all the way up
uniform float u_far;   // how far the last needle is from the middle
uniform sampler2D u_wake;  // how far the water lifts them (wake.ts)
uniform vec3 u_lake;   // how wide and how deep the water is; 0: it is calm
uniform vec4 u_ring;   // x, z, how far out, how high
uniform vec4 u_you;    // which cell (x, y), how high, how green
uniform float u_wide;
out vec3 v_p;
flat out vec3 v_n;
flat out vec4 v_sun;   // the shadow's height and softness, how much sun the top gets, its own number
flat out vec3 v_at;    // the neighbour's height on this side, how high it is itself, how much sky
flat out float v_you;
flat out float v_lit;  // the one that stands for you lets some light through
flat out vec3 v_stir;  // which way the water leans here, and how high it stands
out float v_w;         // from one edge of this side to the other, -1 to 1
float own(uint n) { n ^= n >> 15; n *= 0x2c1b3c6du; n ^= n >> 12; n *= 0x297a2d39u; n ^= n >> 15; return float(n & 65535u) / 65535.; }
const float TURN = 1.0471976;
void main() {
  uint i_cell = i_id & 0x7fffffffu;
  ivec2 q = ivec2(int(i_cell) % u_size.x, int(i_cell) / u_size.x);
  vec2 at = middle(q);
  vec4 a = texelFetch(u_a, q, 0);
  float h = texelFetch(u_high, q, 0).r, s = (a.r + a.g / 255.) * 64.;
  v_you = q == ivec2(u_you.xy) ? u_you.w : 0.;
  // None there just now.
  if (h < .01 && v_you == 0.) { gl_Position = vec4(0., 0., 2., 1.); return; }
  float pinned = v_you;
  if (v_you > 0.) h = mix(h, u_you.z, 1.);
  v_lit = pinned;
  if (i_id >= 0x80000000u) v_you = 1.;
  float k = clamp(u_rise * 1.75 - length(at) / u_far * .55 - own(i_cell) * .2, 0., 1.);
  k = 1. - (1. - k) * (1. - k) * (1. - k);
  float lift = 0.;
  v_stir = vec3(0.);
  if (u_lake.z > 0.) {
    vec2 w = at / u_lake.xy + .5, one = 1. / u_lake.xy;
    float up = textureLod(u_wake, w, 0.).r;
    v_stir = vec3(textureLod(u_wake, w + vec2(one.x, 0.), 0.).r - textureLod(u_wake, w - vec2(one.x, 0.), 0.).r, textureLod(u_wake, w + vec2(0., one.y), 0.).r - textureLod(u_wake, w - vec2(0., one.y), 0.).r, up);
    lift = max(up, -h * .5) * min(1., h * .5);
  }
  float ring = length(at - u_ring.xy) - u_ring.z;
  lift += u_ring.w * exp(-ring * ring / 7.) * min(1., .2 + h * .5);
  int side = int(a_v.z);
  float near_ = 0.;
  vec3 n = vec3(0., 1., 0.);
  if (side < 6) {
    float w = float(side) * TURN;
    n = vec3(cos(w), 0., sin(w));
    near_ = tall(cell(at + n.xz * u_apart)) * k;
  }
  float r = u_apart * u_wide * (pinned > 0. ? 1.12 : 1.);
  float c = (a_v.x + .5) * TURN;
  float top = h * k + lift;
  float y = a_v.y > .5 ? top : min(top, max(0., near_ - 1.4));
  v_p = vec3(at.x + cos(c) * r, y, at.y + sin(c) * r);
  v_n = n;
  v_w = side < 6 ? (a_v.x - a_v.z + 1.) * 2. - 1. : 0.;
  v_sun = vec4(s * k, a.b * 8. * k + .3, a.a, own(i_cell));
  v_at = vec3(near_, top, texelFetch(u_b, q, 0).r);
  gl_Position = u_view * vec4(v_p, 1.);
}`;

const LIGHT = `
uniform vec3 u_sun;
uniform vec3 u_warm;
uniform vec3 u_cool;
uniform vec3 u_page;
vec3 coded(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, vec3(.0031308)), vec3(1. / 2.4)) - .055, step(.0031308, c)); }
`;
/**
 * Clear ice in a cool morning. The light comes in through the head and gets bluer on its way down; the side
 * the sun doesn't reach still glows, because light comes through from behind; a flat look over it shows the
 * sky; and here and there a rod throws the sun straight at whoever looks.
 */
const ICE = `${HEAD}${LIGHT}
in vec3 v_p;
flat in vec3 v_n;
flat in vec4 v_sun;
flat in vec3 v_at;
flat in float v_you;
flat in float v_lit;
flat in vec3 v_stir;
in float v_w;
uniform vec3 u_eye;
uniform vec4 u_haze;   // from how far, to how far; from which height it is thinner, and by how much
uniform float u_show;
layout(location=0) out vec4 o;
void main() {
  bool top = v_n.y > .5;
  vec3 v = normalize(u_eye - v_p);
  // No two rods stand quite alike: each throws the sun somewhere else.
  float own = v_sun.w;
  vec3 tilt = vec3(fract(own * 57.31), fract(own * 91.73), fract(own * 13.97)) - .5;
  // A wave under it leans it, so the sun runs along the crest.
  vec3 n = normalize(v_n + tilt * (top ? .34 : .46) - vec3(v_stir.x, 0., v_stir.y) * (top ? .5 : .2));
  float sky, sun, lit, over = max(0., v_p.y - v_at.x);
  if (top) {
    lit = v_sun.z;
    sun = lit * (.35 + .65 * u_sun.y);
    sky = v_at.z;
  } else {
    lit = smoothstep(-v_sun.y, v_sun.y, v_p.y - v_sun.x) * smoothstep(-.2, .5, over + .1);
    sun = max(0., dot(v_n, u_sun)) * lit;
    sky = (.34 + .5 * v_at.z) * (1. - .62 * exp(-over / 1.5));
  }
  // How far the light has come down through it.
  float deep = top ? 0. : 1. - exp(-max(0., v_at.y - v_p.y) / 4.5);
  vec3 ice = mix(vec3(.95, .975, 1.), vec3(.52, .73, .93), deep * .85);
  ice = mix(ice, vec3(.006, .33, .11), v_you);
  vec3 c = ice * (u_warm * sun + u_cool * sky + vec3(.10, .16, .25) * (1. - sky));
  // From behind, too.
  float behind = top ? 0. : max(0., -dot(v_n, u_sun)) * (.35 + .65 * lit);
  c += mix(vec3(.16, .34, .56), vec3(.0, .16, .05), v_you) * behind * (1. - .55 * deep);
  // What a smooth side mirrors: the bright sky over it, the white page under it.
  vec3 r = reflect(-v, n);
  float flat_ = pow(1. - clamp(dot(n, v), 0., 1.), 4.);
  c = mix(c, mix(vec3(.74, .86, 1.), vec3(1.25, 1.32, 1.4), smoothstep(-.1, .8, r.y)), (.05 + .75 * flat_) * (.35 + .65 * sky));
  c += vec3(2.6, 2.7, 2.8) * pow(max(0., dot(r, u_sun)), 160.) * lit;
  // Its polished edges, as long as there is room for them.
  float edge = smoothstep(.5, 1., abs(v_w)) * (1. - smoothstep(.25, .9, fwidth(v_w)));
  c += edge * (top ? 0. : .5) * (.3 + .7 * lit) * mix(vec3(.8, .92, 1.), vec3(.2, .8, .4), v_you);
  // Lifted, it lets more of the light through: a clear blue, a clear green for ours.
  float up = clamp(v_stir.z / 3.4, 0., 1.);
  c += up * mix(vec3(.02, .16, .42), vec3(.02, .34, .10), v_you) * (top ? .7 : .25 + .75 * smoothstep(0., v_at.y, v_p.y));
  // The green one lets some light through.
  c += v_lit * vec3(.0, .14, .045) * (top ? .4 : .3 + .7 * smoothstep(0., v_at.y, v_p.y));
  // However bright, it never burns out.
  c = 1. - exp(-c * 1.9);
  float far = length(v_p - u_eye);
  float clear = 1. - smoothstep(u_haze.x, u_haze.y, far) * (1. - u_haze.w * smoothstep(0., u_haze.z, v_p.y)) * (1. - v_you);
  o = vec4(coded(c) * clear, clear) * u_show;
}`;

const PLAIN = `${HEAD}
uniform mat4 u_view;
uniform vec4 u_ground;
out vec2 v_q;
void main() {
  v_q = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = mix(u_ground.xy, u_ground.zw, v_q);
  gl_Position = u_view * vec4(p.x, 0., p.y, 1.);
}`;
/** What falls on the page: only the dark of it, laid over whatever is there. */
const CAST = `${HEAD}${LIGHT}
in vec2 v_q;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform float u_rise;
uniform float u_show;
uniform float u_mist;
layout(location=0) out vec4 o;
void main() {
  float sun = texture(u_a, v_q).a, sky = texture(u_b, v_q).r;
  vec2 e = smoothstep(vec2(0.), vec2(.1), min(v_q, 1. - v_q));
  float all = u_warm.g * u_sun.y + u_cool.g;
  vec3 left = (u_warm * u_sun.y * sun + u_cool * sky) / (u_warm * u_sun.y + u_cool);
  vec3 dark = coded(u_page * left) / coded(u_page);
  // Ice throws a light shadow, and a blue one.
  float a = (1. - min(dark.r, min(dark.g, dark.b))) * min(e.x, e.y) * u_rise * (.72 - .45 * u_mist);
  vec3 tint = coded(u_page) * vec3(.42, .60, .84);
  o = vec4(tint * a, a) * u_show;
}`;

export interface LandOptions {
  phone?: boolean;
  /** nothing moves by itself */
  still?: boolean;
  /** how thick a needle is; by itself they touch each other */
  thick?: number;
  /** one picture is enough, so it may take its time without a graphics card (card.ts) */
  slow?: boolean;
  /** panes of glass will lie on it (glass.ts) */
  glass?: boolean;
}

export class Land<S extends Shape = Terrain> {
  private gl: WebGL2RenderingContext;
  private places = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private shade: WebGLProgram;
  private needles: WebGLProgram;
  private plain: WebGLProgram;
  private high: WebGLTexture;
  private onNeedles: { frame: WebGLFramebuffer; a: WebGLTexture; b: WebGLTexture };
  private onGround: { frame: WebGLFramebuffer; a: WebGLTexture; b: WebGLTexture };
  private shape: WebGLVertexArrayObject;
  private empty: WebGLVertexArrayObject;
  private count = 0;
  private box: [number, number, number, number];
  private sun = { side: -76, up: 9 };
  private lit = { side: 0, up: 0 };
  private frame = 0;
  private last = 0;
  private seen = true;
  private dirty = true;
  private until = 0;
  private drift = 0;
  /** the pointer: where it is now and where it is going, how much it is there, and how quickly it moves */
  private hand = { x: 0, z: 0, tx: 0, tz: 0, on: 0, to: 0, quick: 0 };
  private water: Wake;
  private lake: WebGLTexture;
  private stirred = false;
  private lean = { x: 0, y: 0, tx: 0, ty: 0 };
  private ring = { x: 0, z: 0, since: -1e9, tall: 0 };
  private pin = { at: [-1, -1] as [number, number], x: 0, z: 0, h: 0, to: 0, on: 0, speed: 0 };
  private from: Camera;
  private to: Camera;
  private began = 0;
  private lasts = 0;
  private sunFrom = { side: -76, up: 9 };
  private sunTo = { side: -76, up: 9 };
  private sunBegan = 0;
  private sunLasts = 0;
  private sharp: number;
  private pace: number[] = [];
  camera: Camera;
  rise = 1;
  show = 1;
  /** how misty it is: 0 a clear morning, 1 only what is close can be seen well */
  mist = 0;
  /** the panes that lie on it now, if it was made with `glass` */
  panes: Pane[] = [];
  private lens: Glass | null = null;
  /** called after every picture */
  onDraw: (() => void) | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly terrain: S,
    first: Camera,
    private o: LandOptions = {},
  ) {
    // With glass the smooth edges are made on the way (glass.ts), so the canvas itself needs none.
    const gl = canvas.getContext('webgl2', {
      antialias: !o.glass,
      alpha: true,
      depth: !o.glass,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('no WebGL 2');
    if (!o.slow && withoutCard(gl)) throw new Error('no graphics card');
    this.gl = gl;
    this.camera = this.from = this.to = first;
    this.sharp = Math.min(devicePixelRatio || 1, 2);
    const { cols, rows, apart, heights } = terrain;
    const top = terrain.top.toFixed(1);
    const care = o.phone ? { suns: 7, walk: 30, skies: 10 } : { suns: 12, walk: 48, skies: 14 };
    const say = (ground: [number, number]) =>
      SHADE.replace('GROUND', `${ground}`)
        .replace('TOP', top)
        .replace(/SUNS/g, String(care.suns))
        .replace('WALK', String(care.walk))
        .replace(/SKIES/g, String(care.skies));
    const ground: [number, number] = o.phone ? [160, 144] : [288, 232];
    this.shade = this.build(FULL, say(ground));
    this.needles = this.build(NEEDLES, ICE);
    this.plain = this.build(PLAIN, CAST);
    this.high = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.high);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, cols, rows, 0, gl.RED, gl.FLOAT, heights);
    this.keep(gl.NEAREST);
    this.water = new Wake(terrain.wide, terrain.deep);
    this.lake = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.lake);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, this.water.cols, this.water.rows, 0, gl.RED, gl.FLOAT, this.water.up);
    this.keep(gl.LINEAR);
    this.onNeedles = this.target(cols, rows, gl.NEAREST);
    this.onGround = this.target(...ground, gl.LINEAR);
    const [w, d] = [cols * apart, rows * apart * 0.866];
    this.box = [-w / 2 - 34, -d / 2 - 22, w / 2 + 48, d / 2 + 34];

    // One needle: four sides (nobody ever sees it from behind) and its top.
    const points: number[] = [];
    const order: number[] = [];
    for (const side of [0, 1, 2, 3]) {
      const n = points.length / 3;
      points.push(side - 1, 0, side, side, 0, side, side - 1, 1, side, side, 1, side);
      order.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
    const n = points.length / 3;
    for (let i = 0; i < 6; i++) points.push(i, 1, 9);
    for (let i = 1; i < 5; i++) order.push(n, n + i + 1, n + i);
    // From the front to the back: what is hidden isn't painted first.
    const cells: number[] = [];
    for (let r = rows - 1; r >= 0; r--)
      for (let c = 0; c < cols; c++)
        if (heights[r * cols + c]! > 0.02)
          cells.push(terrain.mine?.[r * cols + c] ? ((r * cols + c) | 0x80000000) >>> 0 : r * cols + c);
    this.count = cells.length;
    this.shape = gl.createVertexArray()!;
    gl.bindVertexArray(this.shape);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Uint32Array(cells), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(order), gl.STATIC_DRAW);
    this.empty = gl.createVertexArray()!;
    gl.bindVertexArray(null);
    if (o.glass) this.lens = new Glass(gl, (vertex, fragment) => this.build(vertex, fragment));
    this.size();
  }

  // what WebGL needs

  private build(vertex: string, fragment: string): WebGLProgram {
    const { gl } = this;
    const p = gl.createProgram()!;
    for (const [kind, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const s = gl.createShader(kind)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw new Error(
        `land: ${gl.getProgramInfoLog(p)} ${gl
          .getAttachedShaders(p)!
          .map((s) => gl.getShaderInfoLog(s))
          .join(' ')}`,
      );
    this.places.set(p, new Map());
    return p;
  }
  private at(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    const known = this.places.get(p)!;
    if (!known.has(name)) known.set(name, this.gl.getUniformLocation(p, name));
    return known.get(name)!;
  }
  private keep(how: number): void {
    const { gl } = this;
    for (const s of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, s, gl.CLAMP_TO_EDGE);
    for (const s of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, s, how);
  }
  private target(w: number, h: number, how: number) {
    const { gl } = this;
    const frame = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    const [a, b] = [0, 1].map((i) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.keep(how);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
      return t;
    });
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { frame, a: a!, b: b!, w, h };
  }
  private use(p: WebGLProgram, name: string, t: WebGLTexture, unit: number): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(this.at(p, name), unit);
  }

  // what a page can ask for

  /** Other heights for the same needles. The light is worked out again for them. */
  reshape(heights: Float32Array): void {
    const { gl, terrain } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.high);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, terrain.cols, terrain.rows, gl.RED, gl.FLOAT, heights);
    this.lit = { side: 0, up: 0 };
    this.wake();
  }
  /** The camera goes there. */
  aim(to: Camera, ms: number): void {
    this.from = this.camera;
    this.to = to;
    this.began = performance.now();
    this.lasts = this.o.still ? 0 : ms;
    if (!this.lasts) this.camera = this.from = to;
    this.wake();
  }
  /** The camera is here, now: for a picture that follows the scroll. */
  stand(at: Camera): void {
    this.camera = this.from = this.to = at;
    this.lasts = 0;
    this.wake();
  }
  /** The sun goes there: from which side, and how high, in degrees. */
  shine(side: number, up: number, ms = 0): void {
    this.sunFrom = { ...this.sun };
    this.sunTo = { side, up };
    this.sunBegan = performance.now();
    this.sunLasts = this.o.still ? 0 : ms;
    if (!this.sunLasts) this.sun = { side, up };
    this.wake();
  }
  /** Your own needle: at this spot, this high. null: there is none. */
  you(at: { x: number; z: number; h: number } | null, now = false): void {
    const p = this.pin;
    if (!at) p.on = 0;
    else {
      const cell = this.terrain.cell(at.x, at.z);
      const same = cell[0] === p.at[0] && cell[1] === p.at[1] && p.on;
      Object.assign(p, { at: cell, x: at.x, z: at.z, to: at.h, on: 1 });
      if (!same && !now) p.h = this.terrain.high(at.x, at.z);
      if (now || this.o.still) p.h = at.h;
      p.speed = same ? p.speed : 0;
    }
    this.wake();
  }
  /** How high your needle is just now. */
  get height(): number {
    return this.pin.h;
  }
  /** A ring runs outwards from here, like a stone in water. */
  wave(x: number, z: number, tall = 2): void {
    if (this.o.still) return;
    this.ring = { x, z, since: performance.now(), tall };
    this.wake();
  }
  point(at: [number, number] | null): void {
    if (this.o.still) return;
    const { hand } = this;
    if (at) {
      const { clientWidth: w, clientHeight: h } = this.canvas;
      const g = meets(this.shown(), [w, h], at[0], at[1], this.terrain.top, (x, z) => this.terrain.high(x, z));
      if (g) {
        // It comes from outside: there it starts, instead of racing over from where it left.
        if (!hand.to && hand.on < 0.2) [hand.x, hand.z] = g;
        [hand.tx, hand.tz] = g;
      }
      hand.to = g ? 1 : 0;
      this.lean.tx = (at[0] / w - 0.5) * 2;
      this.lean.ty = (at[1] / h - 0.5) * 2;
      this.breathe();
    } else hand.to = 0;
    this.wake();
  }
  breathe(ms = 14_000): void {
    this.until = performance.now() + ms;
    this.wake();
  }
  where(x: number, y: number, z: number): [number, number] {
    return seenAt(this.shown(), [this.canvas.clientWidth, this.canvas.clientHeight], [x, y, z]);
  }
  visible(on: boolean): void {
    this.seen = on;
    if (on) this.breathe();
  }
  size(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const [cw, ch] = [Math.max(2, Math.round(w * this.sharp)), Math.max(2, Math.round(h * this.sharp))];
    if (this.canvas.width !== cw || this.canvas.height !== ch) [this.canvas.width, this.canvas.height] = [cw, ch];
    this.wake();
  }
  wake(): void {
    this.dirty = true;
    if (!this.frame && this.seen) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }
  private shown(): Camera {
    const c = this.camera;
    if (this.o.still) return c;
    const t = performance.now() / 1000;
    return {
      ...c,
      side: c.side + this.lean.x * 2.2 + Math.sin(t * 0.3) * 1.6 * this.drift,
      down: c.down + this.lean.y * 1.1 + Math.sin(t * 0.23 + 1) * 0.5 * this.drift,
    };
  }

  // one frame

  private tick = (t: number): void => {
    this.frame = 0;
    const dt = clamp((t - this.last) / 1000, 0.001, 0.034);
    // A computer that can't keep up draws fewer pixels from then on.
    if (t - this.last < 250) this.pace.push(t - this.last);
    if (this.pace.length > 16) {
      const middle = this.pace.sort((a, b) => a - b)[8]!;
      this.pace = [];
      if (middle > 24 && this.sharp > 1) {
        this.sharp = Math.max(1, this.sharp * 0.8);
        this.size();
      }
    }
    this.last = t;
    let moves = false;
    const go = (from: number, goal: number, quick: number) => {
      const next = mix(from, goal, 1 - Math.exp(-quick * dt));
      if (Math.abs(next - goal) < 0.002) return goal;
      moves = true;
      return next;
    };
    const { hand, lean, pin } = this;
    hand.on = go(hand.on, hand.to, hand.to ? 9 : 5);
    if (hand.on > 0) {
      const [x, z] = [go(hand.x, hand.tx, 16), go(hand.z, hand.tz, 16)];
      hand.quick = mix(hand.quick, Math.hypot(x - hand.x, z - hand.z) / dt, 1 - Math.exp(-14 * dt));
      [hand.x, hand.z] = [x, z];
    }
    // A quick hand stirs the water more than one that rests.
    if (
      this.water.step(
        dt,
        hand.on > 0 ? { x: hand.x, z: hand.z, much: hand.on * (1 + Math.min(1.1, hand.quick / 50)) } : null,
      )
    )
      moves = this.stirred = true;
    lean.x = go(lean.x, lean.tx, 3);
    lean.y = go(lean.y, lean.ty, 3);
    this.drift = this.o.still ? 0 : mix(this.drift, t < this.until ? 1 : 0, 1 - Math.exp(-1.2 * dt));
    if (this.lasts) {
      const k = (t - this.began) / this.lasts;
      if (k >= 1) this.lasts = 0;
      this.camera = k >= 1 ? this.to : between(this.from, this.to, ease(k));
      moves = true;
    }
    if (this.sunLasts) {
      const k = (t - this.sunBegan) / this.sunLasts;
      if (k >= 1) this.sunLasts = 0;
      const e = k >= 1 ? 1 : 1 - (1 - k) ** 3;
      this.sun = { side: mix(this.sunFrom.side, this.sunTo.side, e), up: mix(this.sunFrom.up, this.sunTo.up, e) };
      moves = true;
    }
    if (pin.on && (Math.abs(pin.to - pin.h) > 0.01 || Math.abs(pin.speed) > 0.02)) {
      pin.speed += ((pin.to - pin.h) * 70 - pin.speed * 11) * dt;
      pin.h += pin.speed * dt;
      moves = true;
    }
    if (t - this.ring.since < 2200) moves = true;
    const breathes = this.drift > 0.01;
    if (this.dirty || moves || breathes) this.draw(t);
    this.dirty = false;
    if ((moves || breathes) && this.seen) this.frame = requestAnimationFrame(this.tick);
  };

  private cells(p: WebGLProgram): void {
    const { gl, terrain } = this;
    this.use(p, 'u_high', this.high, 0);
    gl.uniform1f(this.at(p, 'u_apart'), terrain.apart);
    gl.uniform2i(this.at(p, 'u_size'), terrain.cols, terrain.rows);
  }

  private draw(t: number): void {
    const { gl, sun } = this;
    const [side, up] = [rad(sun.side), rad(sun.up)];
    const towards = [Math.cos(up) * Math.sin(side), Math.sin(up), Math.cos(up) * Math.cos(side)] as const;
    if (sun.side !== this.lit.side || sun.up !== this.lit.up) {
      this.lit = { ...sun };
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.shade);
      gl.bindVertexArray(this.empty);
      this.cells(this.shade);
      gl.uniform3f(this.at(this.shade, 'u_sun'), ...towards);
      for (const [where, box] of [
        [this.onNeedles, [0, 0, 0, 0]],
        [this.onGround, this.box],
      ] as const) {
        const { frame, w, h } = where as typeof this.onNeedles & { w: number; h: number };
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
        gl.viewport(0, 0, w, h);
        gl.uniform4f(this.at(this.shade, 'u_ground'), ...(box as [number, number, number, number]));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    const { width: w, height: h } = this.canvas;
    const cam = this.shown();
    const matrix = view(cam, w / h);
    const e = eye(cam);
    this.lens?.begin(w, h, this.sharp);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Low in the morning the sun is weak and the sky does more of the work. It is a white sun, never a yellow
    // one.
    const day = clamp((sun.up - 4) / 34);
    const warm = [mix(1.2, 1.9, day), mix(1.32, 1.95, day), mix(1.5, 2.02, day)] as const;
    const cool = [0.52, 0.72, 1.0] as const;
    const light = (p: WebGLProgram) => {
      gl.uniform3f(this.at(p, 'u_sun'), ...towards);
      gl.uniform3f(this.at(p, 'u_warm'), ...warm);
      gl.uniform3f(this.at(p, 'u_cool'), ...cool);
      gl.uniform3f(this.at(p, 'u_page'), ...PAGE);
      gl.uniform1f(this.at(p, 'u_show'), this.show);
      gl.uniform1f(this.at(p, 'u_rise'), this.rise);
      gl.uniformMatrix4fv(this.at(p, 'u_view'), false, matrix);
    };

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.plain);
    light(this.plain);
    gl.uniform4f(this.at(this.plain, 'u_ground'), ...this.box);
    gl.uniform1f(this.at(this.plain, 'u_mist'), this.mist);
    this.use(this.plain, 'u_a', this.onGround.a, 1);
    this.use(this.plain, 'u_b', this.onGround.b, 2);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.DEPTH_TEST);
    const p = this.needles;
    gl.useProgram(p);
    light(p);
    this.cells(p);
    this.use(p, 'u_a', this.onNeedles.a, 1);
    this.use(p, 'u_b', this.onNeedles.b, 2);
    gl.uniform3f(this.at(p, 'u_eye'), ...e);
    gl.uniform1f(this.at(p, 'u_wide'), this.o.thick ?? 0.545);
    gl.uniform1f(this.at(p, 'u_far'), Math.hypot(this.terrain.wide, this.terrain.deep) / 2);
    const { cols, rows, up: lifts } = this.water;
    this.use(p, 'u_wake', this.lake, 3);
    if (this.stirred) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RED, gl.FLOAT, lifts);
    gl.uniform3f(this.at(p, 'u_lake'), cols, rows, this.stirred ? 1 : 0);
    this.stirred = false;
    const age = (t - this.ring.since) / 1000;
    gl.uniform4f(
      this.at(p, 'u_ring'),
      this.ring.x,
      this.ring.z,
      age * 30,
      age < 2.2 ? this.ring.tall * (1 - age / 2.2) : 0,
    );
    gl.uniform4f(this.at(p, 'u_you'), ...this.pin.at, this.pin.h, this.pin.on);
    gl.uniform4f(
      this.at(p, 'u_haze'),
      cam.far * mix(1.02, 0.84, this.mist),
      cam.far * mix(1.62, 1.3, this.mist),
      34,
      mix(0.55, 0.2, this.mist),
    );
    gl.bindVertexArray(this.shape);
    gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.count);
    gl.bindVertexArray(null);
    this.lens?.end(
      this.panes,
      this.sharp,
      GROUND.map((c) => c / 255),
    );
    this.onDraw?.();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.seen = false;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
