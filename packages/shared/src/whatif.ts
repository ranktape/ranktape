export interface SearchStretch {
  key: string;
  w: number;
  clicks: number;
  impressions: number;
  position: number;
}

export interface RankMove {
  key: string;
  w: number;
  p0: number;
  c0: number;
  i0: number;
  p1: number;
  c1: number;
  i1: number;
}

export interface DialScore {
  checked: number;
  in80: number;
}

export const DIAL_POSITIONS = 20;
export const CURVE_MIN_IMPRESSIONS = 200;
const STRETCH_MIN_IMPRESSIONS = 10;
export const MIN_MOVES = 20;
const MOVE = 1;
const PRIOR = 3;

export function siteCurve(
  rows: Array<{ position: number; clicks: number; impressions: number }>,
): Array<number | null> {
  const clk = Array(DIAL_POSITIONS + 1).fill(0);
  const imp = Array(DIAL_POSITIONS + 1).fill(0);
  for (const r of rows) {
    const b = Math.round(r.position);
    if (b < 1 || b > DIAL_POSITIONS || r.impressions <= 0) continue;
    clk[b] += r.clicks;
    imp[b] += r.impressions;
  }
  const blocks: Array<{ from: number; to: number; c: number; i: number }> = [];
  for (let b = 1; b <= DIAL_POSITIONS; b++) {
    if (imp[b] < CURVE_MIN_IMPRESSIONS) continue;
    blocks.push({ from: b, to: b, c: clk[b], i: imp[b] });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1]!;
      const prev = blocks[blocks.length - 2]!;
      if (last.c / last.i <= prev.c / prev.i) break;
      blocks.splice(-2, 2, { from: prev.from, to: last.to, c: prev.c + last.c, i: prev.i + last.i });
    }
  }
  const curve: Array<number | null> = Array(DIAL_POSITIONS + 1).fill(null);
  const measured: number[] = [];
  for (const k of blocks) {
    for (let b = k.from; b <= k.to; b++) {
      if (imp[b] < CURVE_MIN_IMPRESSIONS) continue;
      curve[b] = Math.max(0.0001, k.c / k.i);
      measured.push(b);
    }
  }
  for (let j = 0; j + 1 < measured.length; j++) {
    const a = measured[j]!;
    const z = measured[j + 1]!;
    for (let b = a + 1; b < z; b++)
      curve[b] = Math.exp(Math.log(curve[a]!) + ((b - a) / (z - a)) * (Math.log(curve[z]!) - Math.log(curve[a]!)));
  }
  return curve;
}

export function rateAt(curve: Array<number | null>, p: number): number | null {
  if (!(p >= 1) || p > DIAL_POSITIONS) return null;
  const a = Math.floor(p);
  const z = Math.min(DIAL_POSITIONS, a + 1);
  const ra = curve[a];
  const rz = curve[z];
  if (a === p || z === a) return ra ?? null;
  if (ra == null || rz == null) return Math.round(p) === a ? (ra ?? null) : (rz ?? null);
  return Math.exp(Math.log(ra) + (p - a) * (Math.log(rz) - Math.log(ra)));
}

export function guess(curve: Array<number | null>, p0: number, c0: number, i0: number, p1: number): number | null {
  const a = rateAt(curve, p0);
  const b = rateAt(curve, p1);
  if (a == null || b == null) return null;
  const pull = (c0 + PRIOR) / (i0 * a + PRIOR);
  return i0 * b * pull;
}

export function movesOf(stretches: SearchStretch[]): RankMove[] {
  const by = new Map<string, Map<number, SearchStretch>>();
  for (const s of stretches) {
    if (s.impressions < STRETCH_MIN_IMPRESSIONS) continue;
    let m = by.get(s.key);
    if (!m) by.set(s.key, (m = new Map()));
    m.set(s.w, s);
  }
  const out: RankMove[] = [];
  for (const [key, m] of by) {
    for (const [w, now] of m) {
      const before = m.get(w + 1);
      if (!before || Math.abs(now.position - before.position) < MOVE) continue;
      out.push({
        key,
        w,
        p0: before.position,
        c0: before.clicks,
        i0: before.impressions,
        p1: now.position,
        c1: now.clicks,
        i1: now.impressions,
      });
    }
  }
  return out.sort((x, y) => y.w - x.w || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

const miss = (real: number, guessed: number) => Math.log1p(real) - Math.log1p(Math.max(0, guessed));

export function jumpOf(curve: Array<number | null>, p0: number, p1: number): number | null {
  const a = rateAt(curve, p0);
  const b = rateAt(curve, p1);
  return a == null || b == null ? null : Math.log(b / a);
}

export const PAGE_ONE = 10.5;
const TOP = 3.5;
const UP = Math.log(4 / 3);
const DOWN = Math.log(3 / 4);
const way = (j: number) => (j >= UP ? 2 : j <= DOWN ? 0 : 1);
const landed = (p1: number) => (p1 <= TOP ? 0 : p1 <= PAGE_ONE ? 1 : 2);
export const crossed = (p0: number, p1: number) =>
  p0 > PAGE_ONE && p1 <= PAGE_ONE ? 'onto' : p0 <= PAGE_ONE && p1 > PAGE_ONE ? 'off' : null;

export interface Range {
  lo: number;
  mid: number;
  hi: number;
  n: number;
}

export interface Ranges {
  kinds: Array<Range | null>;
  ways: Array<Range | null>;
  all: Range | null;
  onto: Range | null;
  off: Range | null;
}

function edges(m: number[]): Range | null {
  const n = m.length;
  if (n < MIN_MOVES) return null;
  const s = [...m].sort((a, b) => a - b);
  const k = Math.min(n, Math.ceil((n + 1) * 0.9));
  const half = (n - 1) / 2;
  return { lo: s[n - k]!, mid: (s[Math.floor(half)]! + s[Math.ceil(half)]!) / 2, hi: s[k - 1]!, n };
}

export function rangeOf(curve: Array<number | null>, moves: RankMove[]): Ranges {
  const kinds: number[][] = Array.from({ length: 9 }, () => []);
  const ways: number[][] = [[], [], []];
  const all: number[] = [];
  const onto: number[] = [];
  const off: number[] = [];
  for (const v of moves) {
    const g = guess(curve, v.p0, v.c0, v.i0, v.p1);
    const j = jumpOf(curve, v.p0, v.p1);
    if (g == null || j == null) continue;
    const d = miss(v.c1, g);
    const x = crossed(v.p0, v.p1);
    if (x) {
      (x === 'onto' ? onto : off).push(d);
      continue;
    }
    kinds[way(j) * 3 + landed(v.p1)]!.push(d);
    ways[way(j)]!.push(d);
    all.push(d);
  }
  return { kinds: kinds.map(edges), ways: ways.map(edges), all: edges(all), onto: edges(onto), off: edges(off) };
}

export function rangeFor(r: Ranges, curve: Array<number | null>, p0: number, p1: number): Range | null {
  const j = jumpOf(curve, p0, p1);
  if (j == null) return null;
  const x = crossed(p0, p1);
  if (x) return x === 'onto' ? r.onto : r.off;
  return r.kinds[way(j) * 3 + landed(p1)] ?? r.ways[way(j)] ?? r.all;
}

export function withRange(g: number, r: Range): { mid: number; lo: number; hi: number } {
  const at = (q: number) => Math.max(0, Math.expm1(Math.log1p(g) + q));
  return { mid: at(r.mid), lo: at(r.lo), hi: at(r.hi) };
}

const asRows = (s: SearchStretch[]) =>
  s.map((x) => ({ position: x.position, clicks: x.clicks, impressions: x.impressions }));

export function dialScore(stretches: SearchStretch[], only: (v: RankMove) => boolean = () => true): DialScore | null {
  const moves = movesOf(stretches);
  const ws = [...new Set(moves.map((v) => v.w))].sort((a, b) => a - b);
  let checked = 0;
  let inside = 0;
  for (const w of ws) {
    const older = stretches.filter((s) => s.w > w + 1);
    const curve = siteCurve(asRows(older));
    const r = rangeOf(
      curve,
      moves.filter((v) => v.w > w + 1),
    );
    for (const v of moves) {
      if (v.w !== w || !only(v)) continue;
      const g = guess(curve, v.p0, v.c0, v.i0, v.p1);
      const range = rangeFor(r, curve, v.p0, v.p1);
      if (g == null || !range) continue;
      const b = withRange(g, range);
      checked++;
      if (v.c1 >= b.lo && v.c1 <= b.hi) inside++;
    }
  }
  return checked ? { checked, in80: inside / checked } : null;
}

export function dialCurve(stretches: SearchStretch[]): Array<number | null> {
  return siteCurve(asRows(stretches.filter((s) => s.w <= 2)));
}
