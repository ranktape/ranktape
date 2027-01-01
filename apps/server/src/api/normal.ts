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
const LONGEST_MS = 7 * DAY + 3_600_000;

export function likeOf(p: Period): { like: NormalLike | null; weekday: number | null } {
  const len = p.to.getTime() - p.from.getTime();
  if (len <= 0 || len > LONGEST_MS) return { like: null, weekday: null };
  const start = startOfLocalDay(p.from, p.tz);
  if (start.getTime() === p.from.getTime()) {
    const d = localNow(p.from, p.tz);
    if (p.to.getTime() <= localMidnight(d.y, d.m, d.d + 1, p.tz).getTime()) return { like: 'day', weekday: d.weekday };
  }
  if (p.key === '24h') return { like: '24h', weekday: null };
  if (p.key === '7d' || Math.round(len / DAY) === 7) return { like: 'week', weekday: null };
  return { like: 'days', weekday: null };
}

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

export const startDays = (spans: Span[], tz: string) => spans.map((s) => localDateKey(s.from, tz));
