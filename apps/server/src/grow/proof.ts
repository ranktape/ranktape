/** Days before a release that it is compared with. */
export const BEFORE = 28;
/** The first and last day after a release that a look is taken. */
export const FIRST_LOOK = 7;
export const LAST_LOOK = 28;
/** How far back quiet days are taken from: a year, so the wobble is learnt from many weeks. */
export const QUIET_SPAN = 364;
/**
 * Quiet windows a look needs before its line means anything (a site with about 9 weeks of visits before a
 * release).
 */
export const MIN_QUIET = 28;
/** The least wobble a site is given (log scale, about 2%). */
const MIN_WOBBLE = 0.02;
/** When even a change this big couldn't have shown, the answer is "too small to tell", not "no clear change". */
export const TOO_SMALL = 0.5;

/**
 * How many quiet-day wobbles a change must clear. Fewer quiet windows means the wobble itself is less sure,
 * so the line is further out: about 4.7 wobbles with 28 windows, 3.4 with 126 (half a year), 3.0 with a year.
 * The two numbers were tuned on simulated sites (a grid search over 250 sites per cell: 6 history lengths
 * from 10 weeks to a year, 20, 50 and 200 visits a day, both controls) for the smallest line whose worst cell
 * stays under 4.5% false alarms over all 22 daily looks; proof.test.ts checks it on other seeds.
 */
export const line = (quiet: number) => 2.3 + 1.7 * Math.sqrt(56 / Math.max(quiet, 1));

/**
 * The line for one look in one direction at one number, which is what a locked prediction asks for. 1.65
 * wobbles is crossed by chance 1 time in 20; who has fewer quiet days to learn from has to be surer. Tuned on
 * made-up shops with 10 weeks, 17 weeks and a year of days (predictions.test.ts tries it on others).
 */
const lineOnce = (quiet: number) => 1.65 + 0.6 * Math.sqrt(56 / Math.max(quiet, 1));

export interface Swing {
  /** how far it moved, in wobbles of its own, with the sign of the move */
  z: number;
  line: number;
  /** quiet windows its wobble was learnt from */
  quiet: number;
}

/**
 * How far one number moved around a release, beside how far that same number moves by itself: what it added
 * up to in the `days` after, against the same number of days before, and the same taken around every earlier
 * day when nothing went live. Money swings more than visits and visits from an AI more than all visits, so
 * each is held against itself. Null: too few quiet windows to know.
 */
export function swing(x: ArrayLike<number>, release: number, days: number, others: number[] = []): Swing | null {
  const until = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) until[i + 1] = until[i]! + x[i]!;
  const sides = (p: number) => ({ before: until[p]! - until[p - days]!, after: until[p + days + 1]! - until[p + 1]! });
  if (release < days || release + days >= x.length) return null;
  const real = sides(release);
  // Half a day's worth on both sides, so a fortnight with one sale isn't "infinitely" more than one with
  // none.
  const soft = Math.max(0.5, real.before / days / 2);
  const by = (w: { before: number; after: number }) => Math.log((w.after + soft) / (w.before + soft));
  const all: number[] = [];
  const clean: number[] = [];
  for (let p = Math.max(days, release - QUIET_SPAN); p < release - days; p++) {
    const w = sides(p);
    if (w.before <= 0) continue;
    all.push(by(w));
    if (!others.some((o) => o !== release && o >= p - days && o <= p + days)) clean.push(all.at(-1)!);
  }
  const quiet = clean.length >= MIN_QUIET ? clean : all;
  if (quiet.length < MIN_QUIET) return null;
  const wobble = Math.max(MIN_WOBBLE, Math.sqrt(quiet.reduce((s, e) => s + e * e, 0) / quiet.length));
  return { z: by(real) / wobble, line: lineOnce(quiet.length), quiet: quiet.length };
}

export type Control = 'pages' | 'past';

export interface Look {
  /** days after the release (7–28) */
  day: number;
  /** the change after vs before, robust to one-day spikes, as a share (0.2 = 20% more) */
  estimate: number;
  /** how many quiet-day wobbles that is */
  z: number;
  /** the line, in wobbles */
  line: number;
  /** the smallest rise this look could have shown, as a share (0.3 = only a change above about ±30% shows) */
  smallest: number;
  /** quiet windows behind this look */
  quiet: number;
}

export interface Proof {
  control: Control;
  /**
   * one look a day, from day 7 until the newest whole day (at most 28); empty when there is too little
   * history
   */
  looks: Look[];
  /** the first look past the line */
  crossed: { day: number; dir: 1 | -1; estimate: number } | null;
}

const log1 = (x: number) => Math.log(Math.max(0, x) + 0.5);

function median(buf: Float64Array, k: number): number {
  const s = buf.subarray(0, k).sort();
  return k % 2 ? s[(k - 1) >> 1]! : (s[k / 2 - 1]! + s[k / 2]!) / 2;
}

/**
 * One site's (or one set of pages') daily numbers, ready to judge any number of releases on them. The shift
 * at each day is worked out once and kept, so the releases of one site share their quiet days.
 */
interface Series {
  /** visits per day, oldest first, no gaps: the whole site ('past'), or the pages a release touched ('pages') */
  a: ArrayLike<number>;
  /** for 'pages': visits per day on every other page */
  b?: ArrayLike<number>;
  /** the first day with real tracking */
  first?: number;
}

export function proofEngine(series: Series) {
  const n = series.a.length;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = series.b ? log1(series.a[i]!) - log1(series.b[i]!) : log1(series.a[i]!);
  const first = Math.max(0, series.first ?? 0);
  const control: Control = series.b ? 'pages' : 'past';
  const buf = new Float64Array(LAST_LOOK * BEFORE);
  const kept = new Map<number, number>();

  /**
   * Hodges–Lehmann shift between the `days` after day `p` and the 28 before it, each pair on the same
   * weekday.
   */
  function shift(p: number, days: number): number {
    const key = p * 64 + days;
    const had = kept.get(key);
    if (had !== undefined) return had;
    let k = 0;
    for (let i = p + 1; i <= p + days; i++)
      for (let j = i - 7; j >= p - BEFORE; j -= 7) if (j < p) buf[k++] = y[i]! - y[j]!;
    const e = median(buf, k);
    kept.set(key, e);
    return e;
  }

  /**
   * Every daily look at the release on day `release` (that day is mixed, so it counts on neither side), up to
   * the newest whole day `last`. `others` are other release days: a window that holds one isn't quiet.
   */
  function prove(release: number, opts: { last?: number; others?: number[] } = {}): Proof {
    const last = Math.min(opts.last ?? n - 1, n - 1);
    const others = (opts.others ?? []).filter((o) => o !== release);
    const looks: Look[] = [];
    let crossed: Proof['crossed'] = null;
    if (release - BEFORE < first) return { control, looks, crossed };
    for (let days = FIRST_LOOK; days <= Math.min(LAST_LOOK, last - release); days++) {
      // A pretend release at day p, every one of its days before the real one and inside the tracked days.
      let all = 0;
      let allSq = 0;
      let clean = 0;
      let cleanSq = 0;
      for (let p = Math.max(first + BEFORE, release - QUIET_SPAN); p <= release - 1 - days; p++) {
        const e = shift(p, days);
        all++;
        allSq += e * e;
        if (!others.some((o) => o >= p - BEFORE && o <= p + days)) {
          clean++;
          cleanSq += e * e;
        }
      }
      // Windows that hold another release wander more than quiet ones; they count only when quiet ones are
      // too few.
      const [quiet, sq] = clean >= MIN_QUIET ? [clean, cleanSq] : [all, allSq];
      if (quiet < MIN_QUIET) break;
      // How far the shift wanders on quiet days, around zero: a site that grows by itself grows on quiet days
      // too. Never below 2%: no real site is that steady, and a wobble of nothing would make any blip a
      // verdict.
      const wobble = Math.max(MIN_WOBBLE, Math.sqrt(sq / quiet));
      const e = shift(release, days);
      const at = line(quiet);
      const z = e / wobble;
      looks.push({ day: days, estimate: Math.exp(e) - 1, z, line: at, smallest: Math.exp(at * wobble) - 1, quiet });
      if (!crossed && Math.abs(z) > at) crossed = { day: days, dir: z > 0 ? 1 : -1, estimate: Math.exp(e) - 1 };
    }
    return { control, looks, crossed };
  }

  return { control, prove, shift };
}
