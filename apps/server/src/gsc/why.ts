import { DIAL_POSITIONS, rateAt, siteCurve } from '@ranktape/shared';

/** One search over both periods: clicks, times shown and average place, before (0) and now (1). */
export interface SearchPair {
  query: string;
  page: string;
  c0: number;
  c1: number;
  i0: number;
  i1: number;
  p0: number;
  p1: number;
}

export const PARTS = ['left', 'place', 'press', 'demand', 'joined', 'small'] as const;
export type PartId = (typeof PARTS)[number];

/**
 * The usual click rate by place, where a site has too few numbers of its own. Only its slope is used, never
 * its height.
 */
const USUAL: Array<number | null> = (() => {
  const known: Array<[number, number]> = [
    [1, 0.28],
    [2, 0.16],
    [3, 0.11],
    [4, 0.08],
    [5, 0.06],
    [6, 0.045],
    [7, 0.035],
    [8, 0.03],
    [9, 0.025],
    [10, 0.02],
    [20, 0.004],
  ];
  const out: Array<number | null> = Array(DIAL_POSITIONS + 1).fill(null);
  for (const [p, r] of known) out[p] = r;
  for (let p = 11; p < 20; p++)
    out[p] = Math.exp(Math.log(0.02) + ((p - 10) / 10) * (Math.log(0.004) - Math.log(0.02)));
  return out;
})();
/** An average place up to here is the first page of results. */
const FIRST_PAGE = 10.5;
/** Shown this often in one period and never in the other: it lost (or won) its place, not its last searcher. */
const SEEN_ENOUGH = 30;

const inside = (p: number) => Math.min(DIAL_POSITIONS, Math.max(1, p));

/**
 * What each of three factors of a product did to it, averaged over every order they could have moved in. Adds
 * up.
 */
export function shareOut(
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  c0: number,
  c1: number,
): [number, number, number] {
  const one = (d: number, y0: number, y1: number, z0: number, z1: number) =>
    d * ((y0 * z0 + y1 * z1) / 3 + (y0 * z1 + y1 * z0) / 6);
  return [one(a1 - a0, b0, b1, c0, c1), one(b1 - b0, a0, a1, c0, c1), one(c1 - c0, a0, a1, b0, b1)];
}

export type Split = Record<'demand' | 'place' | 'press' | 'small', number>;

/**
 * How often its place is pressed, before and now. Both from one curve: half of one and half of another would
 * make a move out of nothing.
 */
function ratesOf(s: SearchPair, own: Array<number | null>): [number, number] {
  const [p0, p1] = [inside(s.p0), inside(s.p1)];
  const [r0, r1] = [rateAt(own, p0), rateAt(own, p1)];
  return r0 === null || r1 === null ? [rateAt(USUAL, p0)!, rateAt(USUAL, p1)!] : [r0, r1];
}

/**
 * A search that climbed is pressed more, and still less than its new place would bring: this is what it is
 * short of, in percent.
 */
function pressedAsBefore(s: SearchPair, own: Array<number | null>): number | null {
  if (s.i0 <= 0 || s.i1 <= 0) return null;
  const [r0, r1] = ratesOf(s, own);
  return Math.min(100, Math.round((s.c0 / s.i0) * (r1 / r0) * 1000) / 10);
}

export function splitSearch(s: SearchPair, own: Array<number | null>): Split {
  const none: Split = { demand: 0, place: 0, press: 0, small: 0 };
  if (s.i0 <= 0 || s.i1 <= 0) {
    const [shown, at] = s.i0 > 0 ? [s.i0, s.p0] : [s.i1, s.p1];
    return { ...none, [shown >= SEEN_ENOUGH && at <= FIRST_PAGE ? 'place' : 'small']: s.c1 - s.c0 };
  }
  const [r0, r1] = ratesOf(s, own);
  const [shown, place, press] = shareOut(s.i0, s.i1, r0, r1, s.c0 / (s.i0 * r0), s.c1 / (s.i1 * r1));
  const first = s.p0 <= FIRST_PAGE && s.p1 <= FIRST_PAGE;
  // Past the first page few people look: shown less there, after slipping, is the slip.
  const slipped = !first && Math.abs(s.p1 - s.p0) >= 1 && Math.sign(s.p0 - s.p1) === Math.sign(s.i1 - s.i0);
  return { demand: slipped ? 0 : shown, place: place + (slipped ? shown : 0), press, small: 0 };
}

/**
 * What this site's days do by themselves. `chance`: how far two such periods fall apart when nothing
 * happened, from how much its days jump around their own weekday, with days that lean on the day before
 * counted as the fewer independent days they are. `calendar`: the clicks that come or go only because the
 * newer period holds other weekdays (30 days can have two more Sundays than the 30 before).
 */
export function rhythm(
  days: Array<{ date: string; clicks: number }>,
  from: string,
): { chance: number; calendar: number } {
  const both = [days.filter((d) => d.date < from), days.filter((d) => d.date >= from)];
  const sum = (l: typeof days) => l.reduce((a, d) => a + d.clicks, 0);
  const all = sum(days);
  if (!all) return { chance: 0, calendar: 0 };
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  // Each weekday against the site's average day, with each period at its own level: a few rounds settle both.
  let pull = Array<number>(7).fill(1);
  const level = (l: typeof days) =>
    sum(l) /
    Math.max(
      1e-9,
      l.reduce((a, d) => a + pull[weekday(d.date)]!, 0),
    );
  for (let round = 0; round < 6; round++) {
    const got = Array<number>(7).fill(0);
    const usual = Array<number>(7).fill(0);
    for (const l of both) {
      const each = level(l);
      for (const d of l) {
        got[weekday(d.date)]! += d.clicks;
        usual[weekday(d.date)]! += each;
      }
    }
    pull = pull.map((_, w) => (usual[w] ? got[w]! / usual[w]! : 1));
  }
  const off: number[] = [];
  for (const l of both) {
    const each = level(l);
    for (const d of l) {
      const usual = each * pull[weekday(d.date)]!;
      if (usual > 0) off.push((d.clicks - usual) / Math.sqrt(usual));
    }
  }
  const square = off.reduce((a, x) => a + x * x, 0);
  const spread = Math.max(1, square / Math.max(1, off.length - 8));
  const lean = square ? Math.min(0.6, Math.max(0, off.slice(1).reduce((a, x, i) => a + x * off[i]!, 0) / square)) : 0;
  const mean = (l: typeof days) => l.reduce((a, d) => a + pull[weekday(d.date)]!, 0) / Math.max(1, l.length);
  const [was, now] = both as [typeof days, typeof days];
  return {
    chance: Math.sqrt(spread * ((1 + lean) / (1 - lean)) * all),
    calendar: was.length && now.length ? sum(was) * (mean(now) / mean(was) - 1) : 0,
  };
}

/** Whole numbers that still add up: the leftovers go to the lines that lost the most by rounding. */
export function wholeLines(parts: Record<PartId, number>, total: number): Record<PartId, number> {
  const out = Object.fromEntries(PARTS.map((k) => [k, Math.floor(parts[k])])) as Record<PartId, number>;
  let over = total - PARTS.reduce((a, k) => a + out[k], 0);
  for (const k of [...PARTS].sort((a, b) => parts[b] - Math.floor(parts[b]) - (parts[a] - Math.floor(parts[a])))) {
    if (over <= 0) break;
    out[k]++;
    over--;
  }
  return out;
}

interface WhySearch {
  query: string;
  page: string;
  /** what this line did to this search's clicks */
  did: number;
  /** how many in a hundred would press it where it stands now, if people pressed it as they did before */
  expected: number | null;
  clicks: [number, number];
  position: [number, number];
  shown: [number, number];
}

export interface WhyIn {
  /** every day of both periods, with all its clicks */
  days: Array<{ date: string; clicks: number }>;
  /** the first day of the newer period */
  from: string;
  /** every search with a click in either period, without the pages in `moved` */
  searches: SearchPair[];
  /** pages Google dropped or took in between the two, with their clicks */
  moved: Array<{ page: string; to: 'left' | 'joined'; c0: number; c1: number }>;
  /** the site's clicks by place, to learn its own click rates from */
  places: Array<{ position: number; clicks: number; impressions: number }>;
}

export interface WhyLine {
  id: PartId;
  /** clicks this line took (−) or brought (+) */
  clicks: number;
  searches: WhySearch[];
  /** pages, for left and joined */
  pages: Array<{ page: string; clicks: [number, number] }>;
}

export interface Receipt {
  before: number;
  now: number;
  change: number;
  /** the change is bigger than this site's usual ups and downs */
  real: boolean;
  /** how far apart two such periods usually fall, nothing having happened (19 times in 20) */
  usual: number;
  /** clicks of the change that are only the calendar: other weekdays in it than before */
  calendar: number;
  lines: WhyLine[];
  /** the line that did most of it, when one did at least half; null when it was several */
  top: PartId | null;
}

export function receipt(w: WhyIn): Receipt {
  const before = w.days.filter((d) => d.date < w.from).reduce((a, d) => a + d.clicks, 0);
  const now = w.days.filter((d) => d.date >= w.from).reduce((a, d) => a + d.clicks, 0);
  const change = now - before;
  const own = siteCurve(w.places);
  const parts: Record<PartId, number> = { left: 0, place: 0, press: 0, demand: 0, joined: 0, small: 0 };
  const did: Record<PartId, WhySearch[]> = { left: [], place: [], press: [], demand: [], joined: [], small: [] };
  let named = 0;
  for (const s of w.searches) {
    const d = splitSearch(s, own);
    named += s.c0 + s.c1;
    for (const k of ['demand', 'place', 'press', 'small'] as const) {
      parts[k] += d[k];
      if (Math.abs(d[k]) >= 0.5)
        did[k].push({
          query: s.query,
          page: s.page,
          did: d[k],
          expected: k === 'press' ? pressedAsBefore(s, own) : null,
          clicks: [s.c0, s.c1],
          position: [s.p0, s.p1],
          shown: [s.i0, s.i1],
        });
    }
  }
  for (const m of w.moved) parts[m.to] += m.c1 - m.c0;
  // What Google counted and names no search for. The lines end at the number on the screen, to the click.
  parts.small += change - PARTS.reduce((a, k) => a + parts[k], 0);

  const whole = wholeLines(parts, change);
  const by = rhythm(w.days, w.from);
  const calendar = Math.round(by.calendar);
  const usual = Math.round(2 * by.chance);
  const real = Math.abs(change) >= 5 && Math.abs(change - calendar) > usual;
  const way = Math.sign(change);
  // Clicks are whole people: how many pressed swings by itself, and all of that swing lands in this line.
  const swing = 2 * Math.sqrt(named);
  const could = PARTS.filter((k) => Math.sign(whole[k]) === way && (k !== 'press' || Math.abs(whole[k]) > swing));
  const first = could.sort((a, b) => Math.abs(whole[b]) - Math.abs(whole[a]))[0];
  const lines = PARTS.filter((k) => whole[k] !== 0).map((id): WhyLine => {
    const same = did[id]
      .filter((x) => Math.sign(x.did) === Math.sign(whole[id]))
      .sort((a, b) => Math.abs(b.did) - Math.abs(a.did));
    return {
      id,
      clicks: whole[id],
      searches: same.slice(0, 6).map((x) => ({
        ...x,
        did: Math.round(x.did),
        position: [Math.round(x.position[0] * 10) / 10, Math.round(x.position[1] * 10) / 10],
      })),
      pages: w.moved
        .filter((m) => m.to === id)
        .sort((a, b) => Math.abs(b.c1 - b.c0) - Math.abs(a.c1 - a.c0))
        .slice(0, 6)
        .map((m) => ({ page: m.page, clicks: [m.c0, m.c1] })),
    };
  });
  return {
    before,
    now,
    change,
    real,
    usual,
    calendar,
    lines,
    top: real && first && Math.abs(whole[first]) >= Math.abs(change) / 2 ? first : null,
  };
}
