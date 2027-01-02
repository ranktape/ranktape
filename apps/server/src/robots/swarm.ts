/** One visit as the database gives it. */
export interface Look {
  sid: string;
  vid: string;
  /** when it began, ms */
  at: number;
  country: string;
  lang: string;
  device: string;
  browser: string;
  os: string;
  /** the screen's width */
  w: number;
  entry: string;
  /** came with nothing to show where from: no referrer, no app, no tracked link */
  bare: boolean;
  /** one page, under four seconds, and not one thing done */
  quiet: boolean;
  /** the visit has ended (left out: it has) */
  open?: true;
}

export interface Swarm {
  /** alone: one visit that gave itself away after it was let in */
  shape: 'burst' | 'walk' | 'alone';
  visits: Look[];
  countries: string[];
  pages: number;
  from: number;
  to: number;
  /** how many times likelier one robot is than people, as a power of ten */
  odds: number;
}

/** How people behave on this website. */
interface Norm {
  /** the share that opens one page and leaves at once */
  quiet: number;
  /** the same for one make of browser: one that loses our last word makes all its people look quiet */
  quietBy: Map<string, number>;
  /** the share of the living that came with no trail */
  bare: number;
  /** the share of the living without a trail that began on an inner page */
  inner: number;
  /** the share of the living whose browser speaks another language than their country */
  foreign: number;
  /** different pages visits began on */
  pages: number;
}

/** A robot reads and goes: hardly ever does one stay four seconds or do something. */
const ROBOT = { quiet: 0.97, bare: 0.97, inner: 0.85, foreign: 0.8 } as const;
/** Ten thousand to one, before anybody is set aside. */
export const ENOUGH = 4;
/**
 * And the crowd has to be nearly all quiet. In a crowd that is half people, we would know that robots stand
 * in it but not which ones, so nobody in it is touched: a robot counted is a smaller wrong than a person
 * thrown out.
 */
export const PURE = 0.85;
/** Two visits further apart than this don't belong to one burst. */
const BURST_GAP = 45_000;
/**
 * A rush proves no robot: a front page sends hundreds of people in a minute. So timing can only add this
 * much…
 */
const TIMING_MOST = 4;
/** …and less when all of them opened one page: somebody may have shared its link in a chat. */
const TIMING_ONE_PAGE = 2;
const MIN_WALK = 5;

const lg = Math.log10;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const isInner = (v: Look) => v.entry !== '/';
const browserOf = (v: Look) => `${v.device}|${v.browser}|${v.os}`;
const makeOf = (v: Look) => `${browserOf(v)}|${v.w}|${v.lang}|${v.country}`;

/** Countries where a browser in English is as usual as one in the country's own language. */
const ENGLISH_TOO = new Set(
  'IN PK BD LK NP PH SG MY HK NG KE GH UG TZ RW ZM ZW ZA CM ET IL AE QA KW BH OM SA MT CY NL SE DK NO FI IS EE CH LU BE'.split(
    ' ',
  ),
);
const ownLanguage = new Map<string, string>();
/** The browser speaks a language its country doesn't. Null when we can't say, or when both are usual there. */
export function speaksForeign(v: Pick<Look, 'lang' | 'country'>): boolean | null {
  const lang = v.lang.slice(0, 2).toLowerCase();
  if (!/^[a-z]{2}$/.test(lang) || !/^[A-Z]{2}$/.test(v.country)) return null;
  let own = ownLanguage.get(v.country);
  if (own === undefined) {
    try {
      own = new Intl.Locale(`und-${v.country}`).maximize().language;
    } catch {
      own = '';
    }
    ownLanguage.set(v.country, own);
  }
  if (!own || own === 'und') return null;
  if (lang === 'en' && own !== 'en' && ENGLISH_TOO.has(v.country)) return null;
  return own !== lang;
}

export function normOf(all: Look[]): Norm {
  const sent = all.filter((v) => !v.bare);
  const living = all.filter((v) => !v.quiet);
  const livingBare = living.filter((v) => v.bare);
  const speaking = living.map(speaksForeign).filter((x) => x !== null);
  const share = (n: number, of: number, usual: number, weight: number) => (n + usual * weight) / (of + weight);
  const quiet = clamp(share(sent.filter((v) => v.quiet).length, sent.length, 0.35, 12), 0.2, 0.8);
  const by = new Map<string, [number, number]>();
  for (const v of sent) {
    const had = by.get(browserOf(v)) ?? by.set(browserOf(v), [0, 0]).get(browserOf(v))!;
    had[1]++;
    if (v.quiet) had[0]++;
  }
  return {
    quiet,
    quietBy: new Map([...by].map(([k, [n, of]]) => [k, clamp(share(n, of, quiet, 12), 0.2, 0.95)])),
    bare: clamp(share(livingBare.length, living.length, 0.5, 12), 0.25, 0.9),
    inner: clamp(share(livingBare.filter(isInner).length, livingBare.length, 0.3, 12), 0.1, 0.85),
    foreign: clamp(share(speaking.filter(Boolean).length, speaking.length, 0.15, 12), 0.08, 0.7),
    pages: new Set(all.map((v) => v.entry)).size,
  };
}

/** What one visit says: above 0 it speaks for a robot, below 0 for a person. */
function says(v: Look, n: Norm): number {
  const q = n.quietBy.get(browserOf(v)) ?? n.quiet;
  // On a site with a page or two there is no inner page to be surprised by.
  const place = n.pages < 5 ? 0 : isInner(v) ? lg(ROBOT.inner / n.inner) : lg((1 - ROBOT.inner) / (1 - n.inner));
  return (
    (v.quiet ? lg(ROBOT.quiet / q) : lg((1 - ROBOT.quiet) / (1 - q))) +
    (v.bare ? lg(ROBOT.bare / n.bare) : lg((1 - ROBOT.bare) / (1 - n.bare))) +
    place
  );
}
/** A home address rented in Peru, a browser that speaks English: one is chance, five are one robot. */
function saysTongue(v: Look, n: Norm): number {
  const foreign = speaksForeign(v);
  return foreign === null ? 0 : foreign ? lg(ROBOT.foreign / n.foreign) : lg((1 - ROBOT.foreign) / (1 - n.foreign));
}
const total = (l: Look[], f: (v: Look) => number) => l.reduce((s, v) => s + f(v), 0);

/** The chance of n or more when `mean` are usual. */
export function atLeast(n: number, mean: number): number {
  if (n <= 0) return 1;
  if (mean <= 0) return 0;
  let term = Math.exp(-mean);
  let below = 0;
  for (let k = 0; k < n; k++) {
    below += term;
    term *= mean / (k + 1);
  }
  // Far out in the tail the sum rounds to one: the first term of the tail is close enough, and never zero.
  return Math.max(1 - below, term);
}

const swarm = (shape: Swarm['shape'], visits: Look[], odds: number): Swarm => ({
  shape,
  visits,
  countries: [...new Set(visits.map((v) => v.country).filter(Boolean))],
  pages: new Set(visits.map((v) => v.entry)).size,
  from: visits[0]!.at,
  to: visits.at(-1)!.at,
  odds: Math.round(odds * 10) / 10,
});

const canGo = (v: Look) => v.quiet && v.bare;
const groupsOf = (all: Look[], key: (v: Look) => string): Look[][] => {
  const by = new Map<string, Look[]>();
  for (const v of all) {
    const k = key(v);
    const had = by.get(k);
    if (had) had.push(v);
    else by.set(k, [v]);
  }
  return [...by.values()].map((g) => g.sort((a, b) => a.at - b.at));
};

/** Is this run of visits one robot? `usual` is how many such visits a millisecond brings here. */
function judgeBurst(run: Look[], usual: number, norm: Norm): Swarm | null {
  const quiet = run.filter(canGo);
  if (quiet.length < 2 || quiet.length < PURE * run.length) return null;
  const countries = new Set(quiet.map((v) => v.country)).size;
  const spread = quiet.at(-1)!.at - quiet[0]!.at;
  // Two are a pair of strangers unless they came in the same breath; from three on, a crowd has to span the
  // world.
  if (countries < 2 || (quiet.length === 2 ? spread > 3000 : countries < 3 && spread > 10_000)) return null;
  // The first visit starts the clock; how likely are the others so soon after it?
  const chance = atLeast(run.length - 1, usual * Math.max(1000, run.at(-1)!.at - run[0]!.at));
  const most = new Set(quiet.map((v) => v.entry)).size > 1 ? TIMING_MOST : TIMING_ONE_PAGE;
  const odds = total(run, (v) => says(v, norm) + saysTongue(v, norm)) + Math.min(most, -lg(Math.max(chance, 1e-9)));
  return odds >= ENOUGH ? swarm('burst', quiet, odds) : null;
}

/** The same browser from several countries within seconds. `days` is how long the visits given cover. */
function burstsIn(all: Look[], norm: Norm, days: number): Swarm[] {
  const out: Swarm[] = [];
  const span = Math.max(1, days) * 86_400_000;
  const screenOf = (v: Look) => `${v.w}|${v.lang}`;
  for (const group of groupsOf(all, browserOf)) {
    let run: Look[] = [];
    const judge = () => {
      // Those with the same screen first: somebody who happened to come in the same minute is not swept up
      // with them.
      let rest = run;
      for (const part of run.length > 3 ? groupsOf(run, screenOf) : []) {
        if (part.length < 3 || part.length === run.length) continue;
        const one = judgeBurst(part, group.filter((v) => screenOf(v) === screenOf(part[0]!)).length / span, norm);
        if (!one) continue;
        out.push(one);
        const its = new Set(one.visits);
        rest = rest.filter((v) => !its.has(v));
      }
      const found = judgeBurst(rest, group.length / span, norm);
      if (found) out.push(found);
    };
    for (const v of group) {
      if (run.length && v.at - run.at(-1)!.at > BURST_GAP) {
        judge();
        run = [];
      }
      run.push(v);
    }
    judge();
  }
  return out;
}

/** The same make of browser from one country, each time as somebody new on another inner page. */
function walksIn(all: Look[], norm: Norm): Swarm[] {
  if (norm.pages < 5) return [];
  const out: Swarm[] = [];
  for (const group of groupsOf(all, makeOf)) {
    const quiet = group.filter(canGo);
    if (quiet.length < MIN_WALK || quiet.length < PURE * group.length) continue;
    // One person who looks in every day has one name a day at most, and mostly the same page.
    if (new Set(quiet.map((v) => v.vid)).size < MIN_WALK || new Set(quiet.map((v) => v.entry)).size < 4) continue;
    const odds = total(group, (v) => says(v, norm));
    if (odds >= ENOUGH) out.push(swarm('walk', quiet, odds));
  }
  return out;
}

/**
 * Every swarm among these visits, each visit in one of them at most: a walk that also came in bursts is one
 * walk.
 */
export function swarmsIn(looks: Look[], days: number): Swarm[] {
  if (looks.length < 2) return [];
  // Whoever showed life once is a person on every visit of theirs.
  const alive = new Set(looks.filter((v) => !v.quiet).map((v) => v.vid));
  const all = looks.map((v) => (v.quiet && alive.has(v.vid) ? { ...v, quiet: false } : v));
  let norm = normOf(all);
  let found: Swarm[] = [];
  for (let round = 0; round < 3; round++) {
    const walks = walksIn(all, norm);
    const taken = new Set(walks.flatMap((s) => s.visits.map((v) => v.sid)));
    const bursts = burstsIn(all, norm, days).flatMap((b) => {
      const visits = b.visits.filter((v) => !taken.has(v.sid));
      return visits.length >= 2 ? [visits.length === b.visits.length ? b : swarm('burst', visits, b.odds)] : [];
    });
    const now = [...walks, ...bursts];
    const count = (l: Swarm[]) => l.reduce((n, s) => n + s.visits.length, 0);
    const same = count(now) === count(found);
    found = now;
    if (same) break;
    const robots = new Set(now.flatMap((s) => s.visits.map((v) => v.sid)));
    norm = normOf(all.filter((v) => !robots.has(v.sid)));
  }
  return found.sort((a, b) => a.from - b.from);
}

/** What one walk's visits have in common, so the next of them is known at once. */
export const makeKey = (v: Look): string => makeOf(v);
