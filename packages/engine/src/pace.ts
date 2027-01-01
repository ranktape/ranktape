const DAY = 24 * 60 * 60 * 1000;

export interface PaceInput {
  live: Date[];
  planned: number;
  now?: Date;
}

export interface PaceReport {
  verdict: 'go' | 'slow';
  allowed: number;
  weekCap: number;
  dayCap: number;
  addedWeek: number;
  addedToday: number;
  steadyWeeks: number;
  nextAt: Date | null;
  says: string;
  why: string;
}

export const PACE_WHY =
  'Google: "many pages generated for the primary purpose of manipulating search rankings" is scaled content abuse (spam policies), and it asks "Are you producing lots of content on many different topics in hopes that some of it might perform well?". The caps are ours, not Google\'s: 10% of the live pages a week (at least 3), a third of that a day (at least 1).';

export function paceOf(input: PaceInput): PaceReport {
  const now = (input.now ?? new Date()).getTime();
  const startOfDay = now - (now % DAY);
  const times = input.live.map((d) => d.getTime()).filter((t) => Number.isFinite(t) && t <= now);
  const before = times.filter((t) => t < now - 7 * DAY).length;
  const weekCap = Math.max(3, Math.round(before * 0.1));
  const dayCap = Math.max(1, Math.ceil(weekCap / 3));
  const addedWeek = times.filter((t) => t >= now - 7 * DAY).length;
  const addedToday = times.filter((t) => t >= startOfDay).length;
  const allowed = Math.max(0, Math.min(input.planned, weekCap - addedWeek, dayCap - addedToday));
  const weeks = new Set(times.filter((t) => t >= now - 84 * DAY).map((t) => Math.floor((now - t) / (7 * DAY))));
  let nextAt: Date | null = null;
  if (input.planned > allowed) {
    const inWeek = [...times.filter((t) => t >= now - 7 * DAY), ...Array.from({ length: allowed }, () => now)].sort(
      (a, b) => a - b,
    );
    nextAt =
      inWeek.length >= weekCap
        ? new Date(Math.max(inWeek[inWeek.length - weekCap]! + 7 * DAY, startOfDay + DAY))
        : new Date(startOfDay + DAY);
  }
  const left = input.planned - allowed;
  const says =
    input.planned === 0
      ? `${addedWeek} new page${addedWeek === 1 ? '' : 's'} this week of ${weekCap} allowed; ${addedToday} today of ${dayCap}.`
      : allowed === input.planned
        ? `All ${input.planned} can go live now (${addedWeek + allowed} of ${weekCap} this week).`
        : `${allowed} of ${input.planned} can go live now; ${left} must wait${nextAt ? ` until ${nextAt.toISOString().slice(0, 10)}` : ''}. ${addedWeek} went live this week (cap ${weekCap}), ${addedToday} today (cap ${dayCap}).`;
  return {
    verdict: left > 0 ? 'slow' : 'go',
    allowed,
    weekCap,
    dayCap,
    addedWeek,
    addedToday,
    steadyWeeks: weeks.size,
    nextAt,
    says,
    why: PACE_WHY,
  };
}
