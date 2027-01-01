import type { GoogleUpdate } from '../google/updates';
import type { Detection, Metric } from './detect';
import type { Diagnosis } from './diagnose';

type CheckId = 'complete' | 'tracking' | 'bots' | 'google' | 'release' | 'one-page' | 'calendar';
type CheckState = 'ok' | 'doubt' | 'unknown';

export interface Check {
  id: CheckId;
  state: CheckState;
  label: string;
  number?: number;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const weekdayName = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
export const dateText = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
const DAY = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export interface GuardFacts {
  dayOver: boolean;
  savesStuckMs: number;
  lostRows: number;
  googleIn: boolean | null;
  hours: { now: number[]; usual: number[] } | null;
  bots: { now: number; visits: number; usualShare: number } | null;
}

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

export function checkTracking(g: GuardFacts): Check {
  if (!g.hours) return { id: 'tracking', state: 'unknown', label: 'Couldn’t check tracking' };
  const gap = silentHours(g.hours);
  if (gap && gap.hours >= 3)
    return { id: 'tracking', state: 'doubt', label: `No visits for ${gap.hours} hours`, number: gap.hours };
  return { id: 'tracking', state: 'ok', label: 'Tracking worked all day' };
}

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

export function googleRelevant(metric: Metric, d: Diagnosis | null): boolean {
  if (metric === 'google') return true;
  const top = d?.top;
  if (!top) return metric === 'visits';
  return (
    (top.dim === 'channel' && top.value === 'organic_search') || (top.dim === 'source' && /google/i.test(top.value))
  );
}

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
  page: string;
  pages?: string[];
}

export function changedPages(deploys: DeployFact[]): string[] {
  return [...new Set(deploys.flatMap((x) => [x.page, ...(x.pages ?? [])]).filter(Boolean))];
}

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

const HOLIDAYS: Record<string, string> = {
  '01-01': 'New Year’s Day',
  '12-24': 'Christmas Eve',
  '12-25': 'Christmas Day',
  '12-26': 'Boxing Day',
  '12-31': 'New Year’s Eve',
};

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

export type Level = 'cause' | 'sure' | 'likely' | 'unsure';

export function levelOf(
  det: Pick<Detection, 'zc' | 'bar' | 'rare'>,
  checks: Array<Check & { earned?: boolean }>,
): Level {
  const open = checks.filter((c) => c.state === 'doubt' && c.id !== 'release' && c.id !== 'one-page');
  if (open.length) return 'unsure';
  const rel = checks.find((c) => c.id === 'release');
  if (rel?.state === 'doubt')
    return rel.earned && checks.find((c) => c.id === 'google')?.state !== 'unknown' ? 'cause' : 'unsure';
  if (checks.some((c) => c.state === 'unknown') || det.rare.of < 90) return 'likely';
  return Math.abs(det.zc) >= det.bar + 1 ? 'sure' : 'likely';
}
