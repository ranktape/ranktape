import { createHash } from 'node:crypto';
import type { Insight } from '../api/insights';
import { resolvePeriod } from '../api/period';
import type { Site } from '../db/app';
import type { PartId } from '../gsc/why';
import { DAYS_SQL, PAIRS_SQL, thenOf, titleOf, whyClicks, type Why } from '../gsc/whyread';
import { addDays } from './data';
import { weekdayOf } from './detect';
import type { Finding } from './think';

const WORTH = 0.1;
const DAYS = 28;

export interface WeeksFacts {
  kind: 'weeks';
  metric: 'google';
  dir: 'up' | 'down';
  day: string;
  from: string;
  to: string;
  before: number;
  now: number;
  usual: number;
  lines: Array<{ id: PartId; clicks: number }>;
}

const sign = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('en-US')}`;

export function weeksInsight(w: Why, day: string): { insight: Insight; facts: WeeksFacts } | null {
  if (!w.available || !w.real || Math.abs(w.change) < Math.max(5, w.before * WORTH)) return null;
  const down = w.change < 0;
  const why = w.lines
    .filter((l) => Math.sign(l.clicks) === Math.sign(w.change))
    .sort((a, b) => Math.abs(b.clicks) - Math.abs(a.clicks))
    .slice(0, 2);
  const then = thenOf(w);
  const calm = then.endsWith('Nothing is broken.') || then === 'Nothing to fix.';
  const insight: Insight = {
    id: `google-weeks-${day}`,
    kind: down ? 'warning' : 'win',
    short: down ? 'Google clicks slid' : 'Google clicks grew',
    title: titleOf(w, ' from Google in 4 weeks'),
    detail: [
      ...why.map((l) => `${l.says}: ${sign(l.clicks)}.`),
      ...(why[0]?.notes.slice(0, 1) ?? []),
      ...(down && calm ? [then] : []),
    ].join(' '),
    fix: down && !calm ? then.replace(' below.', ' on the receipt.') : undefined,
    stat: { value: sign(w.change), label: 'Google clicks in 4 weeks' },
    confidence: 'medium',
    action: { label: 'Where the clicks went', view: 'seo', dates: { from: w.from, to: w.to } },
  };
  return {
    insight,
    facts: {
      kind: 'weeks',
      metric: 'google',
      dir: down ? 'down' : 'up',
      day,
      from: w.from,
      to: w.to,
      before: w.before,
      now: w.now,
      usual: w.usual,
      lines: w.lines.map((l) => ({ id: l.id, clicks: l.clicks })),
    },
  };
}

export async function fourWeeks(site: Site, day: string, read: typeof whyClicks = whyClicks): Promise<Finding | null> {
  if (weekdayOf(day) !== 0) return null;
  const from = addDays(day, 1 - DAYS);
  const end = new Date(Date.parse(`${day}T00:00:00Z`) + 3 * 86_400_000);
  const said = weeksInsight(
    await read(site, resolvePeriod('custom', site.timezone || 'UTC', end, { from, to: day })),
    day,
  );
  if (!said) return null;
  const queries = [DAYS_SQL, PAIRS_SQL].map((sql) => ({
    sql,
    params: { site: site.id, from: said.facts.from, to: said.facts.to },
  }));
  const hash = createHash('sha256')
    .update(JSON.stringify({ facts: said.facts, queries }))
    .digest('hex');
  return {
    id: said.insight.id,
    day,
    metric: 'google',
    level: 'likely',
    insight: said.insight,
    receipt: {
      facts: said.facts,
      checks: [],
      detection: null,
      diagnosis: null,
      queries,
      verdict: { ok: true, problems: [] },
      words_by: 'template',
      hash,
    },
  };
}
