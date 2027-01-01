export const BEFORE = 28;
export const FIRST_LOOK = 7;
export const LAST_LOOK = 28;
export const QUIET_SPAN = 364;
export const MIN_QUIET = 28;
const MIN_WOBBLE = 0.02;
export const TOO_SMALL = 0.5;

export const line = (quiet: number) => 2.3 + 1.7 * Math.sqrt(56 / Math.max(quiet, 1));

export type Control = 'pages' | 'past';

export interface Look {
  day: number;
  estimate: number;
  z: number;
  line: number;
  smallest: number;
  quiet: number;
}

export interface Proof {
  control: Control;
  looks: Look[];
  crossed: { day: number; dir: 1 | -1; estimate: number } | null;
}

const log1 = (x: number) => Math.log(Math.max(0, x) + 0.5);

function median(buf: Float64Array, k: number): number {
  const s = buf.subarray(0, k).sort();
  return k % 2 ? s[(k - 1) >> 1]! : (s[k / 2 - 1]! + s[k / 2]!) / 2;
}

interface Series {
  a: ArrayLike<number>;
  b?: ArrayLike<number>;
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

  function prove(release: number, opts: { last?: number; others?: number[] } = {}): Proof {
    const last = Math.min(opts.last ?? n - 1, n - 1);
    const others = (opts.others ?? []).filter((o) => o !== release);
    const looks: Look[] = [];
    let crossed: Proof['crossed'] = null;
    if (release - BEFORE < first) return { control, looks, crossed };
    for (let days = FIRST_LOOK; days <= Math.min(LAST_LOOK, last - release); days++) {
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
      const [quiet, sq] = clean >= MIN_QUIET ? [clean, cleanSq] : [all, allSq];
      if (quiet < MIN_QUIET) break;
      const wobble = Math.max(MIN_WOBBLE, Math.sqrt(sq / quiet));
      const e = shift(release, days);
      const at = line(quiet);
      const z = e / wobble;
      looks.push({ day: days, estimate: Math.exp(e) - 1, z, line: at, smallest: Math.exp(at * wobble) - 1, quiet });
      if (!crossed && Math.abs(z) > at) crossed = { day: days, dir: z > 0 ? 1 : -1, estimate: Math.exp(e) - 1 };
    }
    return { control, looks, crossed };
  }

  return { control, prove };
}
