/**
 * The what-if dial: "if this search's page moved from position 8 to 3, how many clicks would it get?", from
 * the site's own click rate at each position, with a likely range learned from the site's own past moves.
 *
 * - The curve is the site's own: clicks ÷ times shown at each position, where it was shown at least 200 times, never
 *   rising as the position falls. Positions it never reached aren't offered: we don't know them.
 * - A search keeps its own pull: one that gets twice the site's usual clicks at its spot is expected to keep doing so
 *   at the new spot (shrunk toward usual when it has few clicks).
 * - The likely range is how far real moves fell from that guess: every time one of the site's searches changed
 *   position from one 28-day stretch to the next (split conformal prediction, like the forecast cone). The dial says
 *   how often that range held on the site's newer moves, learned from the older ones only.
 *
 * Pure: no clock, no database.
 */

/** One search and page in one 28-day stretch; w = 0 is the newest stretch, 1 the one before, and so on. */
export interface SearchStretch {
  key: string;
  w: number;
  clicks: number;
  impressions: number;
  position: number;
}

/**
 * A search's page seen in two stretches in a row: where it was and what it got, then where it went and what
 * it got.
 */
export interface RankMove {
  key: string;
  /** the later stretch */
  w: number;
  p0: number;
  c0: number;
  i0: number;
  p1: number;
  c1: number;
  i1: number;
}

export interface DialScore {
  /** newer moves checked against a range learned from older ones */
  checked: number;
  /** share inside their likely (80%) range */
  in80: number;
}

/** The furthest position the dial offers: the second page of results. */
export const DIAL_POSITIONS = 20;
export const CURVE_MIN_IMPRESSIONS = 200;
/** A stretch needs this many times shown for its position to mean something. */
const STRETCH_MIN_IMPRESSIONS = 10;
/** Fewer past moves than this, and there is no likely range: too few to learn how far guesses miss. */
export const MIN_MOVES = 20;
/** A move is a change of at least one position. */
const MOVE = 1;
/**
 * How many clicks of its own a search needs before its pull counts fully (shrinks a small search toward
 * usual).
 */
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
  // Pool adjacent violators: a block whose rate is above the block before it merges with it.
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
      // A floor of a tenth of a click per thousand: a rate of zero has no log, and a spot that got nothing
      // still isn't promised less than nothing.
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

/**
 * The curve's rate at a position that isn't a whole number: between the two whole ones around it, on a log
 * scale.
 */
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

/** Clicks a search would get at position `p1`, for the times it was shown at `p0`. */
export function guess(curve: Array<number | null>, p0: number, c0: number, i0: number, p1: number): number | null {
  const a = rateAt(curve, p0);
  const b = rateAt(curve, p1);
  if (a == null || b == null) return null;
  const pull = (c0 + PRIOR) / (i0 * a + PRIOR);
  return i0 * b * pull;
}

/**
 * Every move: the same search and page in two stretches in a row, shown enough in both, a position or more
 * apart.
 */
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

/** How big a jump the curve expects: the log of the new spot's rate over the old one's. */
export function jumpOf(curve: Array<number | null>, p0: number, p1: number): number | null {
  const a = rateAt(curve, p0);
  const b = rateAt(curve, p1);
  return a == null || b == null ? null : Math.log(b / a);
}

/**
 * Moves are learned in kinds: which way it went (down, about the same, up) and where it landed (the top
 * three, the rest of the first page, the second page), since each misses in its own way. Pooled together,
 * climbs into the top three (what the dial is mostly for) held only 74% in the backtest. A kind with too few
 * moves on a site borrows the range of every move that went the same way, then of every move.
 *
 * Moving between the first and second page of results is a kind of its own, never borrowed: far fewer people
 * look at page two, so a page climbing onto page one is shown to many more of them, which the click rate
 * can't know (pooled, those climbs held 56%). With too few of them on a site, the dial says so instead of
 * guessing.
 */
/** The last position on the first page of results. */
export const PAGE_ONE = 10.5;
const TOP = 3.5;
/** A move "went up" when the curve expects at least a third more clicks, "down" at least a quarter fewer. */
const UP = Math.log(4 / 3);
const DOWN = Math.log(3 / 4);
const way = (j: number) => (j >= UP ? 2 : j <= DOWN ? 0 : 1);
const landed = (p1: number) => (p1 <= TOP ? 0 : p1 <= PAGE_ONE ? 1 : 2);
/** Whether a move goes between the first and second page of results, and which way. */
export const crossed = (p0: number, p1: number) =>
  p0 > PAGE_ONE && p1 <= PAGE_ONE ? 'onto' : p0 <= PAGE_ONE && p1 > PAGE_ONE ? 'off' : null;

export interface Range {
  lo: number;
  /** the middle miss: how this kind of move really went against the guess, so "about" is centred on it */
  mid: number;
  hi: number;
  n: number;
}

/** The likely range's edges for each kind of move, as misses on the log scale. */
export interface Ranges {
  /** by way × 3 + where it landed */
  kinds: Array<Range | null>;
  /** by way only */
  ways: Array<Range | null>;
  /** every move within a page */
  all: Range | null;
  onto: Range | null;
  off: Range | null;
}

/**
 * Split conformal: the k-th smallest and k-th largest misses, k chosen so the range holds 80% of the time on
 * average. null with fewer than MIN_MOVES.
 */
function edges(m: number[]): Range | null {
  const n = m.length;
  if (n < MIN_MOVES) return null;
  const s = [...m].sort((a, b) => a - b);
  // Each tail gets 10%: the edge is the ⌈(n + 1) × 0.9⌉-th smallest miss, and the same from the other end.
  const k = Math.min(n, Math.ceil((n + 1) * 0.9));
  const half = (n - 1) / 2;
  return { lo: s[n - k]!, mid: (s[Math.floor(half)]! + s[Math.ceil(half)]!) / 2, hi: s[k - 1]!, n };
}

/** The likely ranges, learned from past moves. */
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

/** The range for one move (null when this site has too few moves like it to say). */
export function rangeFor(r: Ranges, curve: Array<number | null>, p0: number, p1: number): Range | null {
  const j = jumpOf(curve, p0, p1);
  if (j == null) return null;
  const x = crossed(p0, p1);
  if (x) return x === 'onto' ? r.onto : r.off;
  return r.kinds[way(j) * 3 + landed(p1)] ?? r.ways[way(j)] ?? r.all;
}

/**
 * A guess and its likely range, in clicks. The middle is the guess moved by the middle miss of its kind of
 * jump: a page climbing from the second page is shown to far more people, which the curve alone doesn't know,
 * and the site's own past climbs do.
 */
export function withRange(g: number, r: Range): { mid: number; lo: number; hi: number } {
  const at = (q: number) => Math.max(0, Math.expm1(Math.log1p(g) + q));
  return { mid: at(r.mid), lo: at(r.lo), hi: at(r.hi) };
}

/** The rows a curve is learned from: each stretch as one point. */
const asRows = (s: SearchStretch[]) =>
  s.map((x) => ({ position: x.position, clicks: x.clicks, impressions: x.impressions }));

/**
 * The dial's own score: each newer stretch's moves checked against a curve and a range learned from the
 * stretches before it only (`only` picks which moves to check). null when no stretch has enough older moves
 * to learn from.
 */
export function dialScore(stretches: SearchStretch[], only: (v: RankMove) => boolean = () => true): DialScore | null {
  const moves = movesOf(stretches);
  const ws = [...new Set(moves.map((v) => v.w))].sort((a, b) => a - b);
  let checked = 0;
  let inside = 0;
  for (const w of ws) {
    // Learned from stretches older than the move's first one: nothing from the stretch being checked.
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

/** The curve for the dial: from the newest three stretches, the site as it is now. */
export function dialCurve(stretches: SearchStretch[]): Array<number | null> {
  return siteCurve(asRows(stretches.filter((s) => s.w <= 2)));
}
