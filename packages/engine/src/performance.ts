export type Way = 'search' | 'ai' | 'links' | 'name';
export const WAYS: Way[] = ['search', 'ai', 'links', 'name'];
export const WAY_NAMES: Record<Way, string> = { search: 'Search', ai: 'AI', links: 'Links and posts', name: 'By name' };
export type People = Record<Way, number>;

export const DP_DAYS = 28;

const one = (n: number): number => Math.round(n * 10) / 10 + 0;

export const dpExactly = (people: number): number => (people > 1 ? Math.min(100, 10 * Math.log10(people)) : 0);
export const dpOf = (people: number): number => one(dpExactly(people));
export const peopleAt = (dp: number): number => Math.round(10 ** (dp / 10));
export const inAll = (p: People): number => WAYS.reduce((sum, w) => sum + p[w], 0);

export function nextMark(people: number): { dp: number; people: number } {
  const dp = Math.min(100, (Math.floor(dpExactly(people) / 10 + 1e-9) + 1) * 10);
  return { dp, people: peopleAt(dp) };
}

export interface Grown {
  points: number;
  parts: Array<{ way: Way; before: number; now: number; points: number }>;
  sure: boolean;
}

export function grown(before: People, now: People): Grown {
  const a = Math.max(1, inAll(before));
  const b = Math.max(1, inAll(now));
  const points = one(dpOf(b) - dpOf(a));
  const perPerson = a === b ? 10 / (Math.LN10 * a) : (dpExactly(b) - dpExactly(a)) / (b - a);
  const parts = WAYS.map((way) => ({
    way,
    before: before[way],
    now: now[way],
    points: (now[way] - before[way]) * perPerson,
  }));
  return {
    points,
    parts: rounded(parts, points),
    sure: Math.abs(inAll(now) - inAll(before)) > 2 * Math.sqrt(inAll(now) + inAll(before)),
  };
}

export function weekOf(before: number, now: number): { from: number; points: number; sure: boolean } {
  return {
    from: dpOf(before),
    points: one(dpOf(now) - dpOf(before)),
    sure: Math.abs(now - before) > Math.sqrt(now + before),
  };
}

function rounded<P extends { points: number }>(parts: P[], whole: number): P[] {
  const tenths = parts.map((p) => Math.floor(p.points * 10 + 1e-9));
  let left = Math.round(whole * 10) - tenths.reduce((s, t) => s + t, 0);
  const most = parts.map((p, i) => ({ i, cut: p.points * 10 - tenths[i]! })).sort((x, y) => y.cut - x.cut);
  for (let k = 0; left !== 0 && k < 100; k++) {
    const step = Math.sign(left);
    const at = step > 0 ? most[k % most.length]! : most[most.length - 1 - (k % most.length)]!;
    tenths[at.i]! += step;
    left -= step;
  }
  return parts.map((p, i) => ({ ...p, points: tenths[i]! / 10 + 0 }));
}

export function inPeople(points: number): string {
  const x = 10 ** (Math.abs(points) / 10);
  if (points >= 0) {
    if (x >= 9.5) return `${Math.round(x)} times as many`;
    if (x >= 2.75) return `${Math.round(x * 2) / 2} times as many`;
    if (x >= 2.25) return 'more than twice as many';
    if (x >= 1.85) return 'twice as many';
    return `${Math.round((x - 1) * 100)}% more`;
  }
  return `${Math.round((1 - 1 / x) * 100)}% fewer`;
}

export interface Performance {
  dp: number;
  people: number;
  ways: People;
  days: number;
  next: { dp: number; people: number };
  grown: (Grown & { days: number; from: number; before: number }) | null;
  week: { days: number; from: number; points: number; sure: boolean } | null;
  line: Array<{ at: number; dp: number; people: number }>;
}

export function inWords(v: Pick<Performance, 'people' | 'days' | 'grown'>): string {
  const who = `${v.people.toLocaleString('en-US')} ${v.people === 1 ? 'person' : 'people'}`;
  if (!v.days) return 'Your first visitor starts it.';
  if (!v.people) return 'Nobody came by themselves in 28 days.';
  if (!v.grown) return `${who} in ${v.days === 1 ? 'the first day' : `${v.days} days`}. Growth shows after two weeks.`;
  if (!v.grown.sure || !v.grown.points) return `${who} in ${v.days} days. No clear change yet.`;
  const than = v.grown.days === v.days ? '' : ` in ${v.grown.days === 7 ? 'a week' : `${v.grown.days / 7} weeks`}`;
  return `${who} in ${v.days} days, ${inPeople(v.grown.points)}${than}`;
}
