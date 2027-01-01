export interface Landing {
  path: string;
  at: number;
}
export interface Read extends Landing {
  app: string;
}
export interface Direct extends Landing {
  session: string;
}

const MIN = 60_000;
const DAY = 86_400_000;
export const WIDEST = 30 * MIN;
const WAITS = [5, 10, 15, 20, 30].map((m) => m * MIN);
export const DAYS_NEEDED = 14;
export const READS_NEEDED = 20;
const BINS = 10;

export function byPath(reads: Read[]): Map<string, Read[]> {
  const out = new Map<string, Read[]>();
  for (const r of [...reads].sort((a, b) => a.at - b.at)) {
    const list = out.get(r.path);
    if (!list) out.set(r.path, [r]);
    else if (!list.some((x, i) => i >= list.length - 4 && x.app === r.app && r.at - x.at < MIN)) list.push(r);
  }
  return out;
}

export interface Pairs {
  after: number;
  before: number;
  extra: number;
  noise: number;
  afterBins: number[];
  beforeBins: number[];
}

export function pairUp(reads: Map<string, Read[]>, landings: Landing[], wait: number, from: number, to: number): Pairs {
  const days = Math.max(1, Math.ceil((to - from) / DAY));
  const perDay = new Array<number>(days).fill(0);
  const afterBins = new Array<number>(BINS).fill(0);
  const beforeBins = new Array<number>(BINS).fill(0);
  let after = 0;
  let before = 0;
  for (const l of landings) {
    const list = reads.get(l.path);
    if (!list) continue;
    const day = Math.min(days - 1, Math.max(0, Math.floor((l.at - from) / DAY)));
    for (let i = firstFrom(list, l.at - wait); i < list.length && list[i]!.at <= l.at + wait; i++) {
      const gap = l.at - list[i]!.at;
      if (!gap) continue;
      const bin = Math.min(BINS - 1, Math.floor((Math.abs(gap) / wait) * BINS));
      if (gap > 0) {
        after++;
        afterBins[bin]!++;
        perDay[day]!++;
      } else {
        before++;
        beforeBins[bin]!++;
        perDay[day]!--;
      }
    }
  }
  const extra = after - before;
  const mean = extra / days;
  const spread = days > 1 ? perDay.reduce((s, d) => s + (d - mean) ** 2, 0) / (days - 1) : 0;
  return {
    after,
    before,
    extra,
    noise: Math.max(Math.sqrt(days * spread), Math.sqrt(after + before)),
    afterBins,
    beforeBins,
  };
}

function firstFrom(list: Read[], at: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.at < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function learnWait(reads: Map<string, Read[]>, named: Landing[], from: number, to: number): number {
  const all = pairUp(reads, named, WIDEST, from, to);
  if (all.extra < 20 || all.extra < 3 * all.noise) return WIDEST;
  return WAITS.find((w) => pairUp(reads, named, w, from, to).extra >= 0.9 * all.extra) ?? WIDEST;
}

const reach = (days: number) => 1.96 + 2.6 / Math.max(1, days - 1);

export interface HiddenVisit {
  at: number;
  session: string;
  path: string;
  app: string;
  minutes: number;
  chance: number;
}

export interface Hidden {
  state: 'found' | 'none' | 'early' | 'unsure' | 'no_reads';
  reads: number;
  minutes: number;
  after: number;
  before: number;
  afterBins: number[];
  beforeBins: number[];
  estimate: { likely: number; low: number; high: number } | null;
  scaled: boolean;
  seenShare: number | null;
  direct: number;
  visits: HiddenVisit[];
}

export function findHidden(input: {
  reads: Read[];
  direct: Direct[];
  named: Landing[];
  from: number;
  to: number;
}): Hidden {
  const { direct, named, from, to } = input;
  const days = Math.ceil((to - from) / DAY);
  const reads = byPath(input.reads);
  const count = [...reads.values()].reduce((n, l) => n + l.length, 0);
  const nothing: Hidden = {
    state: 'none',
    reads: count,
    minutes: WIDEST / MIN,
    after: 0,
    before: 0,
    afterBins: [],
    beforeBins: [],
    estimate: null,
    scaled: false,
    seenShare: null,
    direct: direct.length,
    visits: [],
  };
  if (!count) return { ...nothing, state: 'no_reads' };
  if (days < DAYS_NEEDED || count < READS_NEEDED) return { ...nothing, state: 'early' };

  const wait = learnWait(reads, named, from, to);
  const p = pairUp(reads, direct, wait, from, to);
  const seen = {
    ...nothing,
    minutes: wait / MIN,
    after: p.after,
    before: p.before,
    afterBins: p.afterBins,
    beforeBins: p.beforeBins,
  };
  const t = reach(days);
  if (p.extra < 10 || p.extra < t * p.noise) return seen;

  const moved = byPath(
    input.reads.flatMap((r) => [
      { ...r, at: r.at + DAY },
      { ...r, at: r.at - DAY },
    ]),
  );
  const placebo = pairUp(moved, direct, wait, from, to);
  if (Math.abs(placebo.extra) > 3 * placebo.noise) return { ...seen, state: 'unsure' };

  const pairedNamed = pairUp(reads, named, wait, from, to);
  const share = named.length ? pairedNamed.extra / named.length : 0;
  const known = named.length >= 30 && share >= 0.1 && pairedNamed.extra >= 3 * pairedNamed.noise;
  const sent = known
    ? spread(p.extra / Math.min(1, share), t * Math.hypot(p.noise / p.extra, pairedNamed.noise / pairedNamed.extra))
    : { likely: p.extra, low: p.extra - t * p.noise, high: p.extra + t * p.noise };
  const cap = (n: number) => Math.min(direct.length, Math.max(1, Math.round(n)));
  return {
    ...seen,
    state: 'found',
    estimate: { likely: cap(sent.likely), low: cap(sent.low), high: cap(sent.high) },
    scaled: known,
    seenShare: known ? Math.min(1, share) : null,
    visits: likelyVisits(reads, direct, wait, p),
  };
}

const spread = (likely: number, off: number) => ({
  likely,
  low: likely * Math.exp(-off),
  high: likely * Math.exp(off),
});

function likelyVisits(reads: Map<string, Read[]>, direct: Direct[], wait: number, p: Pairs): HiddenVisit[] {
  const chance = chances(p);
  const out: HiddenVisit[] = [];
  for (const d of [...direct].sort((a, b) => b.at - a.at)) {
    const list = reads.get(d.path);
    const r = list?.[firstFrom(list, d.at) - 1];
    if (!r || d.at - r.at > wait) continue;
    const c = chance[Math.min(BINS - 1, Math.floor(((d.at - r.at) / wait) * BINS))]!;
    if (c < 0.5) continue;
    out.push({
      at: d.at,
      session: d.session,
      path: d.path,
      app: r.app,
      minutes: Math.max(1, Math.round((d.at - r.at) / MIN)),
      chance: Math.round(c * 100) / 100,
    });
    if (out.length === 20) break;
  }
  return out;
}

export function chances(p: Pick<Pairs, 'afterBins' | 'beforeBins'>): number[] {
  const pools: Array<{ a: number; b: number; n: number }> = [];
  const rate = (x: { a: number; b: number }) => (x.a > 0 ? Math.max(0, (x.a - x.b) / x.a) : 0);
  p.afterBins.forEach((a, i) => {
    pools.push({ a, b: p.beforeBins[i]!, n: 1 });
    while (pools.length > 1 && rate(pools.at(-1)!) > rate(pools.at(-2)!)) {
      const last = pools.pop()!;
      const prev = pools.at(-1)!;
      prev.a += last.a;
      prev.b += last.b;
      prev.n += last.n;
    }
  });
  return pools.flatMap((x) => new Array<number>(x.n).fill(Math.min(0.95, rate(x))));
}
