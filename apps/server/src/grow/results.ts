import type { Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { NET_REVENUE } from '../analytics/money';
import { localDateKey } from '../api/period';
import { googleUpdates, updatesBetween, type GoogleUpdate } from '../google/updates';
import { listDeploys, type Deploy } from './deploys';
import {
  BEFORE,
  LAST_LOOK,
  QUIET_SPAN,
  TOO_SMALL,
  proofEngine,
  swing,
  type Control,
  type Proof,
  type Swing,
} from './proof';

/**
 * What each change did: for every version that went live, a verdict at 7, 14 and 28 full days after it.
 *
 * The verdict comes from the proof engine (proof.ts): the change in visits against the 4 weeks before, robust
 * to one-day spikes, set against how far this site's visits wander on quiet days with no release. It looks
 * every day from day 7, and the first look past the line is the answer from then on.
 *
 * Verdicts: helped, hurt, no_change ("no clear change"), too_early (the days haven't passed) or too_few ("too
 * small to tell": this site's traffic couldn't have shown a change of a sensible size; `smallest` says what
 * could). A result is what happened *with* a change, never proof of what caused it. A second change inside
 * the days is named, and so is a Google ranking update rolling out in them, because then they can't be told
 * apart.
 */

export type Verdict = 'helped' | 'hurt' | 'no_change' | 'too_early' | 'too_few';
const CHECKPOINTS = [7, 14, 28] as const;
const DAY = 86_400_000;
/** Visits each window needs before a verdict means anything. */
const MIN_VISITS = 20;
/** Changes looked at: the newest, from the last 90 days. */
const CHANGES = 12;
const LOOK_BACK_DAYS = 90;

export interface Totals {
  visits: number;
  google: number;
  ai: number;
  money: number;
}

export interface Checkpoint {
  days: (typeof CHECKPOINTS)[number];
  verdict: Verdict;
  /** the date the result is ready (YYYY-MM-DD in the site's time zone) */
  ready_on: string;
  before: Totals | null;
  after: Totals | null;
  /**
   * visits after vs the same number of days before, as a share (0.18 = 18% more): what happened, plainly
   * summed
   */
  change: number | null;
  /** the change the verdict rests on: against the 4 weeks before, robust to one-day spikes */
  estimate: number | null;
  /** the smallest rise this site's visits could have shown by then (0.3 = only a change above about 30% shows) */
  smallest: number | null;
  /** what it was compared with: the pages it didn't touch, or the site's own past */
  control: Control | null;
  /** with helped or hurt: the day after the release it became clear */
  clear_on_day: number | null;
  /**
   * how far quiet days wander: expected is 0 (drift is part of the wobble), band is `smallest`, pairs the
   * quiet windows
   */
  normal: { expected: number; band: number; pairs: number } | null;
  /** other changes that went live inside the days after */
  overlaps: number;
  /** Google ranking updates rolling out in the days compared (the 4 weeks before through the last day judged) */
  google: GoogleUpdate[];
  /** the verdict in one plain sentence */
  said: string;
}

export interface ChangeResult {
  day: string;
  at: number;
  /** what went live that day */
  what: string[];
  ids: string[];
  /** the pages the release said it changed (empty: the whole site) */
  pages: string[];
  checkpoints: Checkpoint[];
  /** the newest daily look (from day 7 to 28), for "so far" between the checkpoints */
  so_far: { day: number; verdict: Exclude<Verdict, 'too_early'>; estimate: number; smallest: number } | null;
}

const addDays = (key: string, n: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** "7 Jan": how a sentence names a day. */
export const shortDay = (key: string) =>
  new Date(Date.parse(`${key}T00:00:00Z`)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

/** Sums of each day's totals over [from, from + n). A day with no visits adds nothing. */
function sum(daily: Map<string, Totals>, from: string, n: number): Totals {
  const t: Totals = { visits: 0, google: 0, ai: 0, money: 0 };
  for (let i = 0; i < n; i++) {
    const d = daily.get(addDays(from, i));
    if (!d) continue;
    t.visits += d.visits;
    t.google += d.google;
    t.ai += d.ai;
    t.money += d.money;
  }
  t.money = Math.round(t.money * 100) / 100;
  return t;
}

const share = (after: number, before: number) => (after - before) / Math.max(before, 1);
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const pct = (x: number) => `${Math.round(Math.abs(x) * 100)}%`;

/** Visits a day on the pages a release touched and on every other page. */
export type PageDaily = Map<string, { touched: number; rest: number }>;

/**
 * One series of days, oldest first, from the first tracked day to the last whole one (yesterday), ready for
 * the engine. With `pages`, the touched pages against the rest; else every visit.
 */
function timeline(daily: Map<string, Totals>, today: string, pages?: PageDaily) {
  const keys = [...(pages ?? daily).keys()].sort();
  const origin = keys[0] ?? addDays(today, -1);
  const length = Math.max(0, daysBetween(origin, today));
  const a = new Array<number>(length).fill(0);
  const b = pages ? new Array<number>(length).fill(0) : undefined;
  for (let i = 0; i < length; i++) {
    const key = addDays(origin, i);
    if (pages) {
      const p = pages.get(key);
      a[i] = p?.touched ?? 0;
      b![i] = p?.rest ?? 0;
    } else a[i] = daily.get(key)?.visits ?? 0;
  }
  return { origin, length, a, b, engine: proofEngine({ a, b }) };
}
type Timeline = ReturnType<typeof timeline>;

/** "Google's X" or "Google's X and Y". */
function googleWords(list: GoogleUpdate[]): string {
  const names = list.slice(0, 3).map((u) => u.name);
  const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!;
  return `Google's ${joined} ${names.length > 1 ? 'were' : 'was'} rolling out in these days`;
}

/** The verdict in one plain sentence. */
export function sentence(c: Omit<Checkpoint, 'said'>): string {
  const pages = c.control === 'pages';
  let s: string;
  if (c.verdict === 'too_early') s = `Too early: the ${c.days}-day look is ready on ${shortDay(c.ready_on)}.`;
  else if (c.verdict === 'too_few')
    s =
      c.smallest === null
        ? (c.after?.visits ?? 0) < MIN_VISITS || (c.before?.visits ?? 0) < MIN_VISITS
          ? 'Too small to tell: too few visits in these days.'
          : 'Too small to tell yet: RankTape learns how much a site moves by itself from about 9 weeks of visits before a release.'
        : `Too small to tell: with ${pages ? "these pages'" : "this site's"} visits, only a change above about ${pct(c.smallest)} would show in ${c.days} days.`;
  else if (c.verdict === 'no_change')
    s = `No clear change: ${pages ? 'the pages it changed moved' : 'visits moved'} about ${c.estimate! >= 0 ? '+' : '−'}${pct(c.estimate!)}, inside what ${pages ? 'they do by themselves' : 'this site does by itself'}. Only a change above about ${pct(c.smallest!)} would show.`;
  else {
    const more = c.verdict === 'helped' ? 'more' : 'fewer';
    const what = pages
      ? `The pages it changed got about ${pct(c.estimate!)} ${more} visits, measured against the rest of the site`
      : `About ${pct(c.estimate!)} ${more} visits than in the 4 weeks before, more than this site moves by itself`;
    s = `${c.verdict === 'helped' ? 'Helped' : 'Hurt'}: ${what.charAt(0).toLowerCase()}${what.slice(1)}${c.clear_on_day && c.clear_on_day < c.days ? `, clear from day ${c.clear_on_day}` : ''}.`;
  }
  if (c.verdict !== 'too_early' && c.google.length)
    s += pages
      ? ` ${googleWords(c.google)} too; measuring against the untouched pages takes most of that out.`
      : ` ${googleWords(c.google)}, so part of the move may be Google's.`;
  if (c.overlaps)
    s += ` ${c.overlaps} other ${c.overlaps === 1 ? 'change' : 'changes'} went live in these days, so their results mix.`;
  return s;
}

/**
 * Every checkpoint of one change, from daily totals. `today` is the site's own date; `otherDays` are the days
 * other changes went live; `pages`, when the release named its pages, holds visits on them and on the rest.
 */
export function judgeChange(
  daily: Map<string, Totals>,
  day: string,
  today: string,
  otherDays: string[],
  updates: GoogleUpdate[] = [],
  pages?: PageDaily,
  site?: Timeline,
): { checkpoints: Checkpoint[]; so_far: ChangeResult['so_far']; control: Control } {
  // The day it went live is mixed (part before, part after), so it is left out of both sides.
  const afterStart = addDays(day, 1);
  // The touched pages are compared with the rest only when both had visits enough in the 4 weeks before.
  let line: Timeline | undefined;
  if (pages) {
    let t = 0;
    let r = 0;
    for (let i = 1; i <= BEFORE; i++) {
      const p = pages.get(addDays(day, -i));
      t += p?.touched ?? 0;
      r += p?.rest ?? 0;
    }
    if (t >= MIN_VISITS && r >= MIN_VISITS) line = timeline(daily, today, pages);
  }
  line ??= site ?? timeline(daily, today);
  const at = (key: string) => daysBetween(line.origin, key);
  const proof: Proof = line.engine.prove(at(day), {
    last: line.length - 1,
    others: otherDays.map(at).filter((i) => i >= 0 && i < line.length),
  });
  const checkpoints = CHECKPOINTS.map((days): Checkpoint => {
    const readyOn = addDays(afterStart, days);
    const overlaps = otherDays.filter((d) => d > day && d < readyOn).length;
    const base = {
      days,
      ready_on: readyOn,
      overlaps,
      control: proof.control,
      clear_on_day: null,
      estimate: null,
      smallest: null,
      normal: null,
    } as const;
    if (today < readyOn) {
      const c = { ...base, verdict: 'too_early' as const, before: null, after: null, change: null, google: [] };
      return { ...c, said: sentence(c) };
    }
    const before = sum(daily, addDays(day, -days), days);
    const after = sum(daily, afterStart, days);
    const change = round3(share(after.visits, before.visits));
    const look = proof.looks.find((l) => l.day === days);
    const crossed = proof.crossed && proof.crossed.day <= days ? proof.crossed : null;
    const google = updatesBetween(updates, addDays(day, -BEFORE), addDays(day, crossed?.day ?? days));
    let verdict: Verdict;
    if (before.visits < MIN_VISITS || after.visits < MIN_VISITS) verdict = 'too_few';
    // An answer stays one, also where a young website has too few quiet days for the longer look.
    else if (crossed) verdict = crossed.dir > 0 ? 'helped' : 'hurt';
    else if (!look) verdict = 'too_few';
    else verdict = look.smallest > TOO_SMALL ? 'too_few' : 'no_change';
    const c = {
      ...base,
      verdict,
      before,
      after,
      change,
      estimate: crossed ? round3(crossed.estimate) : look ? round3(look.estimate) : null,
      smallest: look ? round3(look.smallest) : null,
      clear_on_day: crossed?.day ?? null,
      normal: look ? { expected: 0, band: round3(look.smallest), pairs: look.quiet } : null,
      google,
    };
    return { ...c, said: sentence(c) };
  });
  const newest = proof.looks.at(-1);
  // The same guard as the checkpoints: with under 20 visits a side, nothing is called.
  const few = newest
    ? sum(daily, addDays(day, -newest.day), newest.day).visits < MIN_VISITS ||
      sum(daily, afterStart, newest.day).visits < MIN_VISITS
    : true;
  const so_far: ChangeResult['so_far'] = newest
    ? {
        day: newest.day,
        verdict: few
          ? 'too_few'
          : proof.crossed
            ? proof.crossed.dir > 0
              ? 'helped'
              : 'hurt'
            : newest.smallest > TOO_SMALL
              ? 'too_few'
              : 'no_change',
        estimate: round3(!few && proof.crossed ? proof.crossed.estimate : newest.estimate),
        smallest: round3(newest.smallest),
      }
    : null;
  return { checkpoints, so_far, control: proof.control };
}

/** The verdict for one change and one checkpoint, from daily totals. `today` is the site's own date. */
export function judge(
  daily: Map<string, Totals>,
  day: string,
  days: Checkpoint['days'],
  today: string,
  otherDays: string[],
  updates: GoogleUpdate[] = [],
  pages?: PageDaily,
): Checkpoint {
  return judgeChange(daily, day, today, otherDays, updates, pages).checkpoints.find((c) => c.days === days)!;
}

/**
 * Changes that went live the same day are one change: their windows are the same. They name pages only when
 * every one of them did; one that didn't may have changed anything.
 */
export function groupByDay(
  deploys: Deploy[],
  tz: string,
): Array<{ day: string; at: number; what: string[]; ids: string[]; pages: string[] }> {
  const byDay = new Map<
    string,
    { day: string; at: number; what: string[]; ids: string[]; pages: string[]; whole: boolean }
  >();
  for (const d of [...deploys].sort((a, b) => a.at - b.at)) {
    const day = localDateKey(new Date(d.at), tz);
    const g = byDay.get(day) ?? { day, at: d.at, what: [], ids: [], pages: [], whole: false };
    const what =
      d.message ||
      (d.source === 'tracker'
        ? `A new version${d.page ? ` of ${d.page}` : ''}`
        : d.sha
          ? `Version ${d.sha.slice(0, 7)}`
          : 'A new version');
    if (!g.what.includes(what) && g.what.length < 5) g.what.push(what);
    g.ids.push(d.id);
    const named = d.pages ?? [];
    if (!named.length) g.whole = true;
    for (const p of named) if (!g.pages.includes(p)) g.pages.push(p);
    byDay.set(day, g);
  }
  return [...byDay.values()]
    .map(({ whole, ...g }) => ({ ...g, pages: whole ? [] : g.pages }))
    .sort((a, b) => b.at - a.at);
}

/**
 * The paths a release named, for SQL: exact paths (with and without a trailing slash) and "/blog/*" prefixes.
 * Null when they cover the whole site, or name nothing we can read.
 */
export function pathMatch(pages: string[]): { exact: string[]; prefixes: string[] } | null {
  const exact = new Set<string>();
  const prefixes = new Set<string>();
  for (const raw of pages) {
    let s = raw.trim();
    if (/^https?:\/\//i.test(s)) {
      try {
        s = new URL(s).pathname;
      } catch {
        continue;
      }
    }
    s = s.split(/[?#]/)[0]!;
    if (!s) continue;
    if (!s.startsWith('/')) s = `/${s}`;
    if (s.endsWith('*')) prefixes.add(s.slice(0, -1));
    else {
      exact.add(s);
      if (s.length > 1) exact.add(s.endsWith('/') ? s.slice(0, -1) : `${s}/`);
    }
  }
  if (prefixes.has('/') || (!exact.size && !prefixes.size)) return null;
  return { exact: [...exact], prefixes: [...prefixes] };
}

/** Visits a day that opened one of the release's pages, and visits that opened none of them. */
async function pageDaily(
  site: Site,
  tz: string,
  match: { exact: string[]; prefixes: string[] },
  from: number,
  to: number,
): Promise<PageDaily> {
  const rows = await query<{ d: string; touched: number; visits: number }>(
    `SELECT toString(toDate(ts, {tz:String})) AS d,
            uniqIf(session_id, ${OPENED_PAGE} AND (has({exact:Array(String)}, path) OR arrayExists(x -> startsWith(path, x), {prefixes:Array(String)}))) AS touched,
            uniqIf(session_id, ${OPENED_PAGE}) AS visits
     FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
     GROUP BY d`,
    { site: site.id, tz, exact: match.exact, prefixes: match.prefixes, from: chTime(from), to: chTime(to) },
  );
  return new Map(
    rows.map((r) => [r.d, { touched: Number(r.touched), rest: Math.max(0, Number(r.visits) - Number(r.touched)) }]),
  );
}

const kept = new Map<string, { at: number; value: ChangeResult[]; daily: Map<string, Totals>; today: string }>();
const FRESH_MS = 10 * 60_000;

/**
 * Every change of the last 90 days with its 7, 14 and 28-day results. One read of daily totals per site (a
 * year of quiet days before the oldest change), plus one per change that named its pages.
 */
export async function changeResults(site: Site, now = Date.now()): Promise<ChangeResult[]> {
  const hit = kept.get(site.id);
  if (hit && now - hit.at < FRESH_MS) return hit.value;
  const tz = site.timezone || 'UTC';
  const today = localDateKey(new Date(now), tz);
  const deploys = (await listDeploys(site.id, 100)).filter((d) => d.at > now - LOOK_BACK_DAYS * DAY);
  const changes = groupByDay(deploys, tz).slice(0, CHANGES);
  if (!changes.length) return [];
  const earliest = changes[changes.length - 1]!.day;
  // A year of quiet days before the oldest change, and the 4 weeks each of them is compared with.
  const from = Date.parse(`${addDays(earliest, -(QUIET_SPAN + BEFORE + 2))}T00:00:00Z`);
  const [rows, updates] = await Promise.all([
    query<{ d: string; visits: number; google: number; ai: number; money: number }>(
      `SELECT toString(toDate(ts, {tz:String})) AS d,
              uniqIf(session_id, ${OPENED_PAGE}) AS visits,
              uniqIf(session_id, ${OPENED_PAGE} AND channel = 'organic_search') AS google,
              uniqIf(session_id, ${OPENED_PAGE} AND channel = 'ai_search') AS ai,
              ${NET_REVENUE} AS money
       FROM ${EVENTS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
       GROUP BY d`,
      { site: site.id, tz, from: chTime(from), to: chTime(now) },
    ),
    googleUpdates(),
  ]);
  const daily = new Map<string, Totals>(
    rows.map((r) => [
      r.d,
      { visits: Number(r.visits), google: Number(r.google), ai: Number(r.ai), money: Number(r.money) },
    ]),
  );
  const days = changes.map((c) => c.day);
  // The whole site's days are shared by every change that didn't name its pages, quiet-day shifts and all.
  const whole = timeline(daily, today);
  const value: ChangeResult[] = [];
  for (const c of changes) {
    const match = c.pages.length ? pathMatch(c.pages) : null;
    // Its own year of quiet days, through the last day a look can use.
    const pages = match
      ? await pageDaily(
          site,
          tz,
          match,
          Math.max(from, Date.parse(`${addDays(c.day, -(QUIET_SPAN + BEFORE + 2))}T00:00:00Z`)),
          Math.min(now, Date.parse(`${addDays(c.day, LAST_LOOK + 2)}T00:00:00Z`)),
        )
      : undefined;
    const r = judgeChange(daily, c.day, today, days, updates, pages, whole);
    value.push({ ...c, checkpoints: r.checkpoints, so_far: r.so_far });
  }
  if (kept.size > 5000) kept.clear();
  kept.set(site.id, { at: now, value, daily, today });
  return value;
}

/**
 * One number of a website by day, held against itself around the day of a release (proof.ts). `releases`:
 * every day something went live.
 */
export function swingOf(
  x: ReadonlyMap<string, number>,
  day: string,
  days: number,
  releases: string[],
  today: string,
): Swing | null {
  const origin = [...x.keys()].sort()[0];
  if (!origin || origin > day) return null;
  const line = Array.from(
    { length: Math.max(0, daysBetween(origin, today)) },
    (_, i) => x.get(addDays(origin, i)) ?? 0,
  );
  const at = (key: string) => daysBetween(origin, key);
  return swing(
    line,
    at(day),
    days,
    releases.map(at).filter((i) => i >= 0 && i < line.length),
  );
}

/** The same for a number `changeResults` has read already. Null before it ran. */
export function swingIn(siteId: string, key: keyof Totals, day: string, days: number): Swing | null {
  const had = kept.get(siteId);
  if (!had) return null;
  // Its own days start where the number does: the weeks before the first visit from an AI say nothing about
  // how those swing.
  const first = [...had.daily]
    .filter(([, t]) => t.visits > 0)
    .map(([d]) => d)
    .sort()[0];
  const x = new Map([...had.daily].filter(([d]) => first && d >= first).map(([d, t]) => [d, t[key]] as const));
  return swingOf(
    x,
    day,
    days,
    had.value.map((c) => c.day),
    had.today,
  );
}
