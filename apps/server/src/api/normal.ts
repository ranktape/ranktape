/**
 * Is today normal? Under each number on Home: the same number in the site's last 28 comparable periods, the
 * range most of them fell in, and where this one lands (the rule itself: packages/shared/src/normal.ts).
 *
 * Comparable means the same span of the week, whole weeks earlier, in the site's own time zone: a Tuesday
 * against Tuesdays, "today so far" at 14:05 against past Tuesdays up to 14:05, the last 7 days against the 7
 * days ending at the same moment of past weeks. Only periods that began after the site's first visit count;
 * days before it are not quiet days, they are days before the site existed.
 *
 * A period longer than a week gets no strip: 28 past ones of 30 days is 2.3 years of data, and even the 14
 * the band needs is 14 months, so for nearly every site it could only ever say "too new to tell". Sliding
 * 30-day windows a week apart would fake it: they share most of their days, so 28 of them are about 6
 * independent looks. The arrow against the period before stays for those.
 *
 * Cost per answer: three ClickHouse reads over 29 periods, the same three the numbers on Home use for one.
 * For a single day that is 29 local days of the site's rows (the days between are skipped by the primary
 * key); for 7 days, 29 weeks. Worked out at most once a minute per site and period while someone looks
 * (freshAnswer), never for sites nobody is looking at.
 */
import {
  NORMAL_PAST,
  PULSE_METRICS,
  judge,
  normalRange,
  pulseValue,
  type NormalAnswer,
  type NormalLike,
  type NormalStrip,
} from '@ranktape/shared';
import type { Site } from '../db/app';
import { localDateKey, localMidnight, localNow, shiftLocalDays, startOfLocalDay, type Period } from './period';
import { firstVisitAt, windowTotals, type Filters, type Span } from './stats';

const DAY = 86_400_000;
/** A week, and an hour for a clock change inside it. Longer periods have no comparable ones (see above). */
const LONGEST_MS = 7 * DAY + 3_600_000;

/** What a period is compared with, and the weekday of a single day (0 = Sunday), in the site's time zone. */
export function likeOf(p: Period): { like: NormalLike | null; weekday: number | null } {
  const len = p.to.getTime() - p.from.getTime();
  if (len <= 0 || len > LONGEST_MS) return { like: null, weekday: null };
  // One local day, whole or so far: it starts at local midnight and ends by the next one.
  const start = startOfLocalDay(p.from, p.tz);
  if (start.getTime() === p.from.getTime()) {
    const d = localNow(p.from, p.tz);
    if (p.to.getTime() <= localMidnight(d.y, d.m, d.d + 1, p.tz).getTime()) return { like: 'day', weekday: d.weekday };
  }
  if (p.key === '24h') return { like: '24h', weekday: null };
  if (p.key === '7d' || Math.round(len / DAY) === 7) return { like: 'week', weekday: null };
  return { like: 'days', weekday: null };
}

/**
 * The comparable periods before `p`, oldest first: the same local wall-clock span, 1 to `n` weeks earlier,
 * keeping only those that start at or after `first` (the site's first visit). Empty for a period longer than
 * a week.
 */
export function comparable(p: Period, first: number, n = NORMAL_PAST): Span[] {
  if (!likeOf(p).like) return [];
  const out: Span[] = [];
  for (let k = n; k >= 1; k--) {
    const from = shiftLocalDays(p.from, -7 * k, p.tz);
    if (from.getTime() < first) continue;
    out.push({ from, to: shiftLocalDays(p.to, -7 * k, p.tz) });
  }
  return out;
}

const NOTHING: NormalAnswer = { like: null, weekday: null, periods: 0, strips: {} };

export async function normal(site: Site, p: Period, f: Filters): Promise<NormalAnswer> {
  const { like, weekday } = likeOf(p);
  if (!like) return NOTHING;
  const first = await firstVisitAt(site);
  // We couldn't tell when the site began (the database didn't answer): without it, days before the site
  // existed would count as quiet days, so say nothing rather than something wrong.
  if (first === undefined) throw new Error(`could not tell when ${site.id} had its first visit`);
  const past = first === null ? [] : comparable(p, first);
  const all = await windowTotals(site, [...past, { from: p.from, to: p.to }], f);
  const now = all[all.length - 1]!;
  const strips: NormalAnswer['strips'] = {};
  for (const m of PULSE_METRICS) {
    const values = all.slice(0, -1).flatMap((t) => {
      const v = pulseValue(t, m);
      return v === null ? [] : [v];
    });
    const range = normalRange(values);
    const value = pulseValue(now, m);
    const strip: NormalStrip = {
      past: values,
      value,
      low: range?.low ?? null,
      high: range?.high ?? null,
      ...judge(value, values, range),
    };
    strips[m] = strip;
  }
  return { like, weekday, periods: past.length, strips };
}

/** The local day each comparable period starts on, for tests and receipts. */
export const startDays = (spans: Span[], tz: string) => spans.map((s) => localDateKey(s.from, tz));
