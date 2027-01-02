/**
 * Panes of glass that lie on a picture we draw ourselves (land.ts). What stands behind a pane is out of
 * focus, and its polished edge bends it, a little more for blue than for red, as real glass does. A browser
 * can blur what is behind an element, but only one of them can bend it; here it is the same everywhere,
 * because the picture is ours.
 *
 * The picture is drawn into a texture with smooth edges, softened in a few small steps (each half the size of
 * the last), and then every pane is one rectangle that reads both.
 */
export interface Pane {
  /** where it lies on the canvas, in CSS pixels, from the top left */
  x: number;
  y: number;
  w: number;
  h: number;
  /** its corners, in CSS pixels */
  round: number;
  /** 0 is clear, 1 is frosted */
  frost: number;
  /** 0 it isn't there, 1 it is */
  show: number;
}

const HEAD = `#version 300 es
precision highp float;
`;
const ALL = `${HEAD}
out vec2 v_uv;
void main() { v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; gl_Position = vec4(v_uv * 2. - 1., 0., 1.); }`;
const SAME = `${HEAD}
in vec2 v_uv;
uniform sampler2D u_from;
out vec4 o;
void main() { o = texture(u_from, v_uv); }`;
/** Half the size, a little softer. */
const DOWN = `${HEAD}
in vec2 v_uv;
uniform sampler2D u_from;
uniform vec2 u_half;
out vec4 o;
void main() {
  vec4 s = texture(u_from, v_uv) * 4.;
  s += texture(u_from, v_uv - u_half) + texture(u_from, v_uv + u_half);
  s += texture(u_from, v_uv + vec2(u_half.x, -u_half.y)) + texture(u_from, v_uv - vec2(u_half.x, -u_half.y));
  o = s / 8.;
}`;
/** Twice the size, and softer again. */
const UP = `${HEAD}
in vec2 v_uv;
uniform sampler2D u_from;
uniform vec2 u_half;
out vec4 o;
void main() {
  vec2 h = u_half;
  vec4 s = texture(u_from, v_uv + vec2(-h.x * 2., 0.)) + texture(u_from, v_uv + vec2(h.x * 2., 0.));
  s += texture(u_from, v_uv + vec2(0., h.y * 2.)) + texture(u_from, v_uv + vec2(0., -h.y * 2.));
  s += (texture(u_from, v_uv + vec2(-h.x, h.y)) + texture(u_from, v_uv + h) + texture(u_from, v_uv + vec2(h.x, -h.y)) + texture(u_from, v_uv - h)) * 2.;
  o = s / 12.;
}`;
const AT = `${HEAD}
uniform vec2 u_px;
uniform vec4 u_box;
void main() {
  vec2 p = u_box.xy + (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.) * (u_box.zw + 2.);
  gl_Position = vec4(p / u_px * 2. - 1., 0., 1.);
}`;
const GLASS = `${HEAD}
uniform sampler2D u_scene;  // what stands behind it
uniform sampler2D u_soft;   // the same, out of focus
uniform vec2 u_px;          // the canvas, in its own pixels
uniform vec4 u_box;         // the pane: its middle, half its width and height
uniform vec4 u_how;         // how round, how wide the polished edge is, how far it bends, one CSS pixel
uniform vec2 u_look;        // how frosted, how much it is there
uniform vec3 u_page;
out vec4 o;
float off(vec2 p) { vec2 q = abs(p) - u_box.zw + u_how.x; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - u_how.x; }
/** One colour of the picture, over the page: each colour is read from its own place, so each brings its own page along. */
float one(vec2 uv, int i) { vec4 c = texture(u_scene, uv); return c[i] + (1. - c.a) * u_page[i]; }
void main() {
  vec2 at = gl_FragCoord.xy, p = at - u_box.xy, uv = at / u_px;
  float d = off(p), in_ = clamp(.5 - d, 0., 1.) * u_look.y;
  if (in_ <= 0.) discard;
  vec2 n = normalize(vec2(off(p + vec2(1., 0.)) - off(p - vec2(1., 0.)), off(p + vec2(0., 1.)) - off(p - vec2(0., 1.))) + 1e-6);
  // Flat in the middle, and towards the edge round like a lens.
  float t = clamp(1. + d / u_how.y, 0., 1.);
  float steep = 1. - sqrt(max(0., 1. - t * t));
  vec2 way = -n * steep * u_how.z / u_px;
  vec3 clear = vec3(one(uv + way * .88, 0), one(uv + way, 1), one(uv + way * 1.12, 2));
  vec4 s = texture(u_soft, uv + way * .6);
  vec3 soft = s.rgb + (1. - s.a) * u_page;
  float frost = u_look.x * (1. - smoothstep(.15, .9, t));
  vec3 c = mix(clear, soft, frost);
  // Its own body: a breath of white, more where it is frosted.
  c = mix(c, vec3(1.), .1 + .4 * frost);
  // The light comes from the upper left: it catches that edge, runs through, and leaves by the other one.
  float from = dot(n, normalize(vec2(-.5, .86)));
  c = mix(c, vec3(.66, .78, .93), steep * max(0., -from) * .42);
  float line = smoothstep(-2.4 * u_how.w, -.4 * u_how.w, d);
  c = mix(c, vec3(1.), line * (.34 + .66 * pow(abs(from), 2.5)));
  c = mix(c, vec3(1.), steep * steep * max(0., from) * .55);
  vec4 was = texture(u_scene, uv);
  // As fine as one step of a colour: without it a wide soft pane shows bands.
  c += (fract(sin(dot(at, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
  o = mix(was, vec4(c, 1.), in_);
}`;

interface Step {
  frame: WebGLFramebuffer;
  t: WebGLTexture;
  w: number;
  h: number;
}

export class Glass {
  private programs: Record<'same' | 'down' | 'up' | 'glass', WebGLProgram>;
  private places = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private none: WebGLVertexArrayObject;
  private many: { frame: WebGLFramebuffer; colour: WebGLRenderbuffer; depth: WebGLRenderbuffer } | null = null;
  private steps: Step[] = [];
  private size = [0, 0];

  constructor(
    private gl: WebGL2RenderingContext,
    build: (vertex: string, fragment: string) => WebGLProgram,
  ) {
    this.programs = { same: build(ALL, SAME), down: build(ALL, DOWN), up: build(ALL, UP), glass: build(AT, GLASS) };
    this.none = gl.createVertexArray()!;
  }

  private at(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    let known = this.places.get(p);
    if (!known) this.places.set(p, (known = new Map()));
    if (!known.has(name)) known.set(name, this.gl.getUniformLocation(p, name));
    return known.get(name)!;
  }
  private forget(): void {
    const { gl } = this;
    if (this.many) {
      gl.deleteFramebuffer(this.many.frame);
      gl.deleteRenderbuffer(this.many.colour);
      gl.deleteRenderbuffer(this.many.depth);
    }
    for (const s of this.steps) {
      gl.deleteFramebuffer(s.frame);
      gl.deleteTexture(s.t);
    }
    this.many = null;
    this.steps = [];
  }
  private step(w: number, h: number): Step {
    const { gl } = this;
    const [frame, t] = [gl.createFramebuffer()!, gl.createTexture()!];
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const s of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, s, gl.CLAMP_TO_EDGE);
    for (const s of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, s, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { frame, t, w, h };
  }

  /**
   * From here on the picture is drawn for the glass. `sharp`: how many of the canvas's pixels a CSS pixel
   * has.
   */
  begin(w: number, h: number, sharp: number): void {
    const { gl } = this;
    if (!this.many || this.size[0] !== w || this.size[1] !== h) {
      this.forget();
      this.size = [w, h];
      const [frame, colour, depth] = [gl.createFramebuffer()!, gl.createRenderbuffer()!, gl.createRenderbuffer()!];
      const points = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.bindRenderbuffer(gl.RENDERBUFFER, colour);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, points, gl.RGBA8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colour);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, points, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      this.many = { frame, colour, depth };
      // The picture itself, then smaller and smaller: a pane is as soft on every screen.
      const steps = Math.max(3, Math.round(Math.log2(20 * sharp)));
      for (let i = 0; i <= steps; i++) this.steps.push(this.step(Math.max(2, w >> i), Math.max(2, h >> i)));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.many!.frame);
  }

  /** The picture is done: onto the canvas with it, and the panes over it. */
  end(panes: Pane[], sharp: number, page: readonly number[]): void {
    const { gl, steps, programs } = this;
    const [w, h] = this.size as [number, number];
    const scene = steps[0]!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.many!.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.frame);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.none);
    const pass = (p: WebGLProgram, from: Step, to: Step | null) => {
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
      gl.viewport(0, 0, to?.w ?? w, to?.h ?? h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, from.t);
      gl.uniform1i(this.at(p, 'u_from'), 0);
      gl.uniform2f(
        this.at(p, 'u_half'),
        0.5 / (p === programs.up ? from.w : (to?.w ?? w)),
        0.5 / (p === programs.up ? from.h : (to?.h ?? h)),
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const there = panes.filter(
      (p) => p.show > 0.003 && p.w > 0 && p.x < w / sharp && p.x + p.w > 0 && p.y < h / sharp && p.y + p.h > 0,
    );
    if (there.some((p) => p.frost > 0)) {
      for (let i = 1; i < steps.length; i++) pass(programs.down, steps[i - 1]!, steps[i]!);
      for (let i = steps.length - 1; i > 1; i--) pass(programs.up, steps[i]!, steps[i - 1]!);
    }
    pass(programs.same, scene, null);
    const p = programs.glass;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, steps[1]!.t);
    gl.uniform1i(this.at(p, 'u_scene'), 0);
    gl.uniform1i(this.at(p, 'u_soft'), 1);
    gl.uniform2f(this.at(p, 'u_px'), w, h);
    gl.uniform3f(this.at(p, 'u_page'), page[0]!, page[1]!, page[2]!);
    for (const x of there) {
      const [hw, hh] = [(x.w * sharp) / 2, (x.h * sharp) / 2];
      const edge = Math.min(26 * sharp, hw * 0.5, hh * 0.5);
      gl.uniform4f(this.at(p, 'u_box'), x.x * sharp + hw, h - x.y * sharp - hh, hw, hh);
      gl.uniform4f(this.at(p, 'u_how'), Math.min(x.round * sharp, hw, hh), edge, edge * 1.9, sharp);
      gl.uniform2f(this.at(p, 'u_look'), x.frost, x.show);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.bindVertexArray(null);
  }
}
