import { localDateKey } from '../api/period';

const DAY = 86_400_000;
/** The Monday of the week a moment is in, on the site's own calendar. */
export function mondayOf(at: Date, tz: string): string {
  const d = new Date(localDateKey(at, tz));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/**
 * Each group of people and how many of them came back, week by week up to this one. The database only has
 * rows for weeks somebody came back in: a week with nobody is a 0 here, never a gap, or the groups nobody
 * returned from would fall out of the average and make it better than the truth. `average` is over the groups
 * for which that week is over; the week still going is in the rows (the last number of each) but not in the
 * average.
 */
export function whoCameBack(rows: Array<{ cohort: string; n: number; people: number }>, thisWeek: string) {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const arr = groups.get(r.cohort) ?? [];
    arr[Number(r.n)] = Number(r.people);
    groups.set(r.cohort, arr);
  }
  const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
  const cohorts = [...groups].map(([cohort, arr]) => {
    const age = Math.round((Date.parse(thisWeek) - Date.parse(cohort)) / (7 * DAY));
    const counts = Array.from({ length: Math.max(arr.length, age + 1) }, (_, i) => arr[i] ?? 0);
    const size = counts[0] ?? 0;
    return { cohort, size, weeks: counts.map((x) => pct(x, size)), counts };
  });
  const average = Array.from({ length: Math.max(0, ...cohorts.map((c) => c.counts.length)) }, (_, n) => {
    const over = cohorts.filter((c) => c.counts.length > n + 1);
    return over.length
      ? pct(
          over.reduce((a, c) => a + c.counts[n]!, 0),
          over.reduce((a, c) => a + c.size, 0),
        )
      : null;
  });
  return { cohorts, average };
}
