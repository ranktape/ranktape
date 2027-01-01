const PACE = 20;
const [BACK, CALM] = [10, 3];
const [PUSH, WIDE] = [190, 3.6];
const LONGEST = 0.01;
const QUIET = 0.012;

export interface Push {
  x: number;
  z: number;
  much: number;
}

export class Wake {
  readonly cols: number;
  readonly rows: number;
  readonly up: Float32Array;
  private speed: Float32Array;
  private alive = false;
  private looked = 0;

  constructor(wide: number, deep: number) {
    this.cols = Math.ceil(wide) + 3;
    this.rows = Math.ceil(deep) + 3;
    this.up = new Float32Array(this.cols * this.rows);
    this.speed = new Float32Array(this.cols * this.rows);
  }

  step(dt: number, push: Push | null): boolean {
    const pushed = !!push && push.much > 0.01;
    if (pushed) this.alive = true;
    if (!this.alive) return false;
    const parts = Math.max(1, Math.ceil(dt / LONGEST));
    for (let i = 0; i < parts; i++) {
      if (pushed) this.stir(push, dt / parts);
      this.flow(dt / parts);
    }
    if (!pushed && ++this.looked % 10 === 0) this.settle();
    return this.alive;
  }

  private stir({ x, z, much }: Push, h: number): void {
    const { cols, rows, speed } = this;
    const [cx, cz, far] = [x + (cols - 1) / 2, z + (rows - 1) / 2, Math.ceil(WIDE * 2.6)];
    for (let r = Math.max(1, Math.round(cz) - far); r <= Math.min(rows - 2, Math.round(cz) + far); r++)
      for (let c = Math.max(1, Math.round(cx) - far); c <= Math.min(cols - 2, Math.round(cx) + far); c++)
        speed[r * cols + c]! += PUSH * much * h * Math.exp(-((c - cx) ** 2 + (r - cz) ** 2) / (WIDE * WIDE));
  }

  private flow(h: number): void {
    const { up, speed, cols, rows } = this;
    const [run, back, keep] = [PACE * PACE * h, BACK * h, Math.max(0, 1 - CALM * h)];
    for (let r = 1; r < rows - 1; r++)
      for (let i = r * cols + 1, end = i + cols - 2; i < end; i++) {
        const here = up[i]!;
        speed[i] =
          speed[i]! * keep + run * (up[i - 1]! + up[i + 1]! + up[i - cols]! + up[i + cols]! - 4 * here) - back * here;
      }
    for (let i = 0; i < up.length; i++) up[i]! += speed[i]! * h;
  }

  private settle(): void {
    for (let i = 0; i < this.up.length; i++)
      if (Math.abs(this.up[i]!) > QUIET || Math.abs(this.speed[i]!) > QUIET * 12) return;
    this.up.fill(0);
    this.speed.fill(0);
    this.alive = false;
  }
}
