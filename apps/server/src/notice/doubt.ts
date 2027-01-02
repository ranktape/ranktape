/**
 * Doubt: before anything is said, try to explain the change away (Step 4). Seven yes/no tests, each kept with
 * its number (research note §3, "deterministic falsification tests run before any LLM"):
 *
 *   complete  the day's data is all in          tracking  the script worked all day
 *   bots      it isn't bot-like visits           google    no Google update was rolling out
 *   release   no release just before it          one-page  it isn't all on one page
 *   calendar  it isn't a holiday or just the weekday
 *
 * A test that can't run says so ('unknown'), and never counts as a pass. The first three are also the Guard:
 * when they fail, the day's numbers aren't judged at all.
 */
import type { GoogleUpdate } from '../google/updates';
import type { Detection, Metric } from './detect';
import type { Diagnosis } from './diagnose';

type CheckId = 'complete' | 'tracking' | 'bots' | 'google' | 'release' | 'one-page' | 'calendar';
type CheckState = 'ok' | 'doubt' | 'unknown';

export interface Check {
  id: CheckId;
  state: CheckState;
  /** the tick's words, short: "Data complete", "Couldn't check Google updates" */
  label: string;
  /** the number the test rests on, when there is one */
  number?: number;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const weekdayName = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
export const dateText = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
const DAY = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// 1-3: the Guard

export interface GuardFacts {
  /** the local day ended, and late visits had time to arrive */
  dayOver: boolean;
  /** saves into the database are failing right now (db/clickhouse.ts savesStuckMs) */
  savesStuckMs: number;
  /** visits dropped since this server started because nothing could keep them (lostRows) */
  lostRows: number;
  /** Google's numbers for the day are in; null when the number isn't Google's */
  googleIn: boolean | null;
  /** pages opened per local hour (24): the day, and an average day of the 28 before */
  hours: { now: number[]; usual: number[] } | null;
  /** visits that opened one page and spent no time on it (what simple bots look like), on the day and usually */
  bots: { now: number; visits: number; usualShare: number } | null;
}

/** 1. Is the day's data all in? A drop on a server that lost visits can't be trusted; a rise still can. */
export function checkComplete(g: GuardFacts, dir: 'up' | 'down'): Check {
  if (!g.dayOver) return { id: 'complete', state: 'doubt', label: 'The day isn’t over yet' };
  if (g.savesStuckMs > 0)
    return {
      id: 'complete',
      state: 'doubt',
      label: 'Visits are still waiting to be saved',
      number: Math.round(g.savesStuckMs / 60_000),
    };
  if (g.googleIn === false) return { id: 'complete', state: 'doubt', label: 'Google’s numbers aren’t in yet' };
  if (dir === 'down' && g.lostRows > 0)
    return { id: 'complete', state: 'doubt', label: 'Some visits were lost on our side', number: g.lostRows };
  return { id: 'complete', state: 'ok', label: 'Data complete' };
}

/**
 * The longest run of hours with no page opened while normally at least 5 are (alerts.ts tracking_down uses 5
 * too).
 */
export function silentHours(h: {
  now: number[];
  usual: number[];
}): { from: number; hours: number; usual: number } | null {
  let best: { from: number; hours: number; usual: number } | null = null;
  let start = -1;
  let usual = 0;
  for (let i = 0; i <= 24; i++) {
    if (i < 24 && (h.now[i] ?? 0) === 0) {
      if (start < 0) {
        start = i;
        usual = 0;
      }
      usual += h.usual[i] ?? 0;
      continue;
    }
    if (start >= 0) {
      const run = { from: start, hours: i - start, usual };
      if (run.usual >= 5 && (!best || run.usual > best.usual)) best = run;
      start = -1;
    }
  }
  return best;
}

/** 2. Did the script work all day? Hours with no page opened at all, when normally there are several, mean no. */
export function checkTracking(g: GuardFacts): Check {
  if (!g.hours) return { id: 'tracking', state: 'unknown', label: 'Couldn’t check tracking' };
  const gap = silentHours(g.hours);
  if (gap && gap.hours >= 3)
    return { id: 'tracking', state: 'doubt', label: `No visits for ${gap.hours} hours`, number: gap.hours };
  return { id: 'tracking', state: 'ok', label: 'Tracking worked all day' };
}

/**
 * 3. Bot-like visits (one page, no time on it): did they move by at least half the change, the same way? Then the
 * change is theirs. Only for visits; Google filters its own clicks, and a sale isn't a bot.
 */
export function checkBots(g: GuardFacts, metric: Metric, change: { now: number; expected: number }): Check {
  if (metric === 'google' || metric === 'sales') return { id: 'bots', state: 'ok', label: 'Not bots' };
  if (!g.bots) return { id: 'bots', state: 'unknown', label: 'Couldn’t check for bots' };
  const extra = g.bots.now - g.bots.usualShare * change.expected;
  const delta = change.now - change.expected;
  if (delta !== 0 && Math.sign(extra) === Math.sign(delta) && Math.abs(extra) >= 0.5 * Math.abs(delta)) {
    return { id: 'bots', state: 'doubt', label: 'Bot-like visits', number: Math.round(g.bots.now) };
  }
  return { id: 'bots', state: 'ok', label: 'Not bots' };
}

// 4-7

/** Search is where a Google update shows: Google's own clicks, or a change whose top part came from Google. */
export function googleRelevant(metric: Metric, d: Diagnosis | null): boolean {
  if (metric === 'google') return true;
  const top = d?.top;
  if (!top) return metric === 'visits';
  // 'organic_search' is the channel's name (packages/shared CHANNEL_LABELS); paid search isn't moved by
  // ranking updates.
  return (
    (top.dim === 'channel' && top.value === 'organic_search') || (top.dim === 'source' && /google/i.test(top.value))
  );
}

/**
 * 4. Was a Google update rolling out (started up to 14 days before, not ended before the day)? `updates` null or
 * empty means we couldn't read Google's list, which is said, not passed.
 */
export function checkGoogle(
  updates: GoogleUpdate[] | null,
  day: string,
  relevant: boolean,
): Check & { update?: GoogleUpdate } {
  if (!relevant) return { id: 'google', state: 'ok', label: 'Not from Google search' };
  if (!updates || !updates.length) return { id: 'google', state: 'unknown', label: 'Couldn’t check Google updates' };
  const hit = updates.find((u) => u.start <= day && u.start >= addDays(day, -14) && (u.end === null || u.end >= day));
  if (hit) return { id: 'google', state: 'doubt', label: 'A Google update was rolling out', update: hit };
  return { id: 'google', state: 'ok', label: 'No Google update' };
}

export interface DeployFact {
  at: number;
  sha: string;
  message: string;
  /** the page the tracker found the release on */
  page: string;
  /** the pages the release said it changed (grow/deploys.ts, migration 027) */
  pages?: string[];
}

/** The pages recent releases changed: the ones each release said it changed, and the one the tracker found. */
export function changedPages(deploys: DeployFact[]): string[] {
  return [...new Set(deploys.flatMap((x) => [x.page, ...(x.pages ?? [])]).filter(Boolean))];
}

/**
 * 5. Was there a release in the 3 days before (or on) the day? If so, and at least half the change sits on the pages
 * it touched, and it went out before the middle of the day (so most of the day came after it), it is a
 * suspect that has earned the word "because".
 */
export function checkRelease(
  deploys: DeployFact[],
  w: { dayStart: number; dayEnd: number },
  d: Diagnosis | null,
): Check & { deploy?: DeployFact; earned?: boolean } {
  const near = deploys.filter((x) => x.at >= w.dayStart - 3 * DAY && x.at < w.dayEnd).sort((a, b) => b.at - a.at);
  if (!near.length) return { id: 'release', state: 'ok', label: 'No release nearby' };
  const share = d?.release?.share ?? 0;
  const before = near.find((x) => x.at < w.dayStart + 12 * 3_600_000);
  const earned = share >= 0.5 && !!before;
  return {
    id: 'release',
    state: 'doubt',
    label: earned ? 'It sits on the pages your release changed' : 'A release went out just before',
    number: Math.round(share * 100),
    deploy: before ?? near[0],
    earned,
  };
}

/** 6. Is it all on one page (80% or more of the change)? Then it's that page's story, not the site's. */
export function checkOnePage(d: Diagnosis | null): Check & { page?: string } {
  const p = d?.byDim.page?.[0];
  if (p && p.share >= 0.8)
    return {
      id: 'one-page',
      state: 'doubt',
      label: `It’s on one page`,
      number: Math.round(Math.min(1, p.share) * 100),
      page: p.label,
    };
  return { id: 'one-page', state: 'ok', label: 'Not just one page' };
}

/**
 * Days most people take off in much of the world. A short fixed list: holidays by country come from the fleet
 * later.
 */
const HOLIDAYS: Record<string, string> = {
  '01-01': 'New Year’s Day',
  '12-24': 'Christmas Eve',
  '12-25': 'Christmas Day',
  '12-26': 'Boxing Day',
  '12-31': 'New Year’s Eve',
};

/**
 * 7. A holiday, or just the weekday? Doubt when the day is a common holiday, when the same date last year moved the
 * same way (two spreads or more), or when the plain same-weekday median says the day was normal. Without a
 * year of history the last-year part can't run, and the check says so unless another part already doubts.
 */
export function checkCalendar(
  day: string,
  det: Pick<Detection, 'zWeekday' | 'dir'>,
  lastYear: number[] | null,
): Check & { holiday?: string } {
  const holiday = HOLIDAYS[day.slice(5)];
  if (holiday) return { id: 'calendar', state: 'doubt', label: holiday, holiday };
  const sameWay = (z: number) => (det.dir === 'up' ? z >= 2 : z <= -2);
  if (!sameWay(det.zWeekday)) return { id: 'calendar', state: 'doubt', label: `Normal for a ${weekdayName(day)}` };
  if (lastYear && lastYear.some(sameWay))
    return { id: 'calendar', state: 'doubt', label: 'Last year this date moved the same way' };
  if (!lastYear) return { id: 'calendar', state: 'unknown', label: 'Not the weekday; couldn’t check last year' };
  return { id: 'calendar', state: 'ok', label: 'Not a holiday or the weekday' };
}

// how sure

/**
 *  cause   every doubt cleared except a release, and the change sits on that release's pages: "because" is earned
 *  sure    every test passed and the day is far past the bar, with 90+ days of replay behind it
 *  likely  no test doubts it, but one couldn't run, or it is nearer the bar
 *  unsure  a test doubts it; the sentence says which
 */
export type Level = 'cause' | 'sure' | 'likely' | 'unsure';

export function levelOf(
  det: Pick<Detection, 'zc' | 'bar' | 'rare'>,
  checks: Array<Check & { earned?: boolean }>,
): Level {
  const open = checks.filter((c) => c.state === 'doubt' && c.id !== 'release' && c.id !== 'one-page');
  if (open.length) return 'unsure';
  const rel = checks.find((c) => c.id === 'release');
  // "Because" needs Google ruled out too: an update can hit exactly the pages a release touched.
  if (rel?.state === 'doubt')
    return rel.earned && checks.find((c) => c.id === 'google')?.state !== 'unknown' ? 'cause' : 'unsure';
  if (checks.some((c) => c.state === 'unknown') || det.rare.of < 90) return 'likely';
  return Math.abs(det.zc) >= det.bar + 1 ? 'sure' : 'likely';
}
