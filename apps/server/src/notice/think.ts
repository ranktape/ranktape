import { createHash } from 'node:crypto';
import type { Insight } from '../api/insights';
import type { GoogleUpdate } from '../google/updates';
import {
  REPLAY,
  budgetAt,
  detectAt,
  expectAll,
  scored,
  weekdayOf,
  type Detection,
  type Metric,
  type SeriesIn,
} from './detect';
import { contributions, type Diagnosis, type SegRow, type SplitQuery } from './diagnose';
import {
  checkBots,
  checkCalendar,
  checkComplete,
  checkGoogle,
  checkOnePage,
  checkRelease,
  checkTracking,
  googleRelevant,
  levelOf,
  silentHours,
  weekdayName,
  type Check,
  type DeployFact,
  type GuardFacts,
  type Level,
} from './doubt';
import { toInsight, words, type ChangeFacts, type Facts, type IncidentFacts } from './explain';
import { writeWords } from './write';
import { verify, type Verdict } from './verify';
import type { WeeksFacts } from './weeks';
import type { LinkNews } from '../linkmap/tell';

export interface NightData {
  day: string;
  googleDay: string;
  series: SeriesIn[];
  lastYear: Partial<Record<Metric, SeriesIn>>;
  seriesQuery: SplitQuery;
  guard(): Promise<GuardFacts>;
  split(metric: Metric, day: string): Promise<{ rows: SegRow[]; query: SplitQuery }>;
  deploys(): Promise<DeployFact[]>;
  updates(): Promise<GoogleUpdate[] | null>;
  bounds(day: string): { dayStart: number; dayEnd: number };
}

export interface Receipt {
  facts: Facts | WeeksFacts | LinkNews;
  checks: Check[];
  detection:
    | (Pick<
        Detection,
        | 'metric'
        | 'day'
        | 'value'
        | 'expected'
        | 'low'
        | 'high'
        | 'z'
        | 'zc'
        | 'c'
        | 'scale'
        | 'bar'
        | 'rare'
        | 'weekdayMedian'
        | 'zWeekday'
      > & { k: number | null })
    | null;
  diagnosis: Pick<Diagnosis, 'top' | 'release'> | null;
  queries: SplitQuery[];
  verdict: Verdict;
  words_by?: 'ai' | 'template';
  hash: string;
}

export interface Finding {
  id: string;
  day: string;
  metric: Metric | 'links';
  level: Level;
  insight: Insight;
  receipt: Receipt;
}

export interface Night {
  findings: Finding[];
  fired: number;
  rejected: number;
  skipped: string[];
  bar: number;
  perMonth: number;
}

const CONFIDENCE: Record<Level, Insight['confidence']> = {
  cause: 'high',
  sure: 'high',
  likely: 'medium',
  unsure: 'low',
};
const DAY = 86_400_000;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function lastYearZ(s: SeriesIn | undefined, day: string): number[] | null {
  if (!s || !s.values.length) return null;
  const wd = s.days.map(weekdayOf);
  const ex = expectAll(s.values, wd);
  const zs: number[] = [];
  for (const d of [addDays(day, -366), addDays(day, -365), addDays(day, -364)]) {
    const i = s.days.indexOf(d);
    const e = i >= 0 ? ex[i] : null;
    if (e) zs.push(e.z);
  }
  return zs.length ? zs : null;
}

function receiptOf(
  facts: Facts,
  checks: Check[],
  d: Detection | null,
  diag: Diagnosis | null,
  queries: SplitQuery[],
  verdict: Verdict,
): Receipt {
  const detection = d
    ? {
        metric: d.metric,
        day: d.day,
        value: d.value,
        expected: d.expected,
        low: d.low,
        high: d.high,
        z: d.z,
        zc: d.zc,
        c: d.c,
        scale: d.scale,
        k: Number.isFinite(d.k) ? d.k : null,
        bar: d.bar,
        rare: d.rare,
        weekdayMedian: d.weekdayMedian,
        zWeekday: d.zWeekday,
      }
    : null;
  const hash = createHash('sha256').update(JSON.stringify({ facts, checks, queries })).digest('hex');
  return {
    facts,
    checks,
    detection,
    diagnosis: diag ? { top: diag.top, release: diag.release } : null,
    queries,
    verdict,
    hash,
  };
}

async function say(
  id: string,
  facts: Facts,
  checks: Check[],
  band: Insight['band'],
  d: Detection | null,
  diag: Diagnosis | null,
  queries: SplitQuery[],
  night: Night,
  metric: Metric,
): Promise<void> {
  const template = words(facts);
  const verdict = verify(
    [template.short, template.title, template.detail, template.fix, template.stat.value, template.stat.label],
    facts,
  );
  if (!verdict.ok) {
    night.rejected++;
    console.error('[notice] a sentence failed its check, not shown:', id, verdict.problems.join('; '));
    return;
  }
  const written = await writeWords(facts, template);
  if (written.problems.length)
    console.error(
      `[notice] the AI words were refused${written.by === 'ai' ? ' once' : ''}:`,
      id,
      written.problems.join('; '),
    );
  const receipt = { ...receiptOf(facts, checks, d, diag, queries, verdict), words_by: written.by };
  night.findings.push({
    id,
    day: facts.day,
    metric,
    level: facts.level,
    insight: toInsight(id, facts, written.words, checks, band, CONFIDENCE[facts.level]),
    receipt,
  });
}

export async function think(data: NightData): Promise<Night> {
  const night: Night = { findings: [], fired: 0, rejected: 0, skipped: [], bar: 0, perMonth: 0 };
  const xs = data.series
    .map((s) => {
      const t = s.values.length - 1;
      const want = s.metric === 'google' ? data.googleDay : data.day;
      return t >= 0 && s.days[t] === want ? { x: scored(s, t - REPLAY - 1), t } : null;
    })
    .filter((y): y is NonNullable<typeof y> => !!y);
  const budget = budgetAt(xs);
  night.bar = budget.bar;
  night.perMonth = budget.perMonth;
  const hits = xs
    .map(({ x, t }) => ({ x, d: detectAt(x, t, budget.bar) }))
    .filter((h): h is { x: (typeof xs)[number]['x']; d: Detection } => !!h.d?.fired)
    .sort((a, b) => Math.abs(b.d.zc) - Math.abs(a.d.zc));
  night.fired = hits.length;
  if (!hits.length) return night;

  const guard = await data.guard();
  let incident = false;
  for (const { x, d } of hits.slice(0, 3)) {
    const day = d.day;
    const g = { ...guard, googleIn: d.metric === 'google' ? x.s.days.at(-1) === data.googleDay : null };
    const complete = checkComplete(g, d.dir);
    if (complete.state === 'doubt') {
      night.skipped.push(`${d.metric}: ${complete.label}`);
      continue;
    }
    const visitsLike = d.metric === 'visits' || d.metric === 'ai';
    const tracking: Check = visitsLike
      ? checkTracking(g)
      : { id: 'tracking', state: 'ok', label: 'Tracking worked all day' };
    const bots = checkBots(g, d.metric, { now: d.value, expected: d.expected });
    if (tracking.state === 'doubt' || bots.state === 'doubt') {
      night.skipped.push(`${d.metric}: ${tracking.state === 'doubt' ? tracking.label : bots.label}`);
      if (incident) continue;
      const gap = g.hours ? silentHours(g.hours) : null;
      if (tracking.state === 'doubt' && gap) {
        incident = true;
        const facts: IncidentFacts = {
          kind: 'tracking',
          metric: 'visits',
          dir: 'down',
          day,
          silent: { from: gap.from, hours: gap.hours, usual: Math.round(gap.usual) },
          level: 'sure',
          labels: [],
        };
        await say(
          `tracking-${day}`,
          facts,
          [complete, tracking],
          undefined,
          null,
          null,
          [data.seriesQuery],
          night,
          'visits',
        );
      } else if (bots.state === 'doubt' && d.dir === 'up' && g.bots) {
        incident = true;
        const facts: IncidentFacts = {
          kind: 'bots',
          metric: d.metric,
          dir: 'up',
          day,
          bots: { now: g.bots.now, usual: Math.round(g.bots.usualShare * d.expected) },
          level: 'sure',
          labels: [],
        };
        await say(
          `bots-${day}`,
          facts,
          [complete, tracking, bots],
          undefined,
          null,
          null,
          [data.seriesQuery],
          night,
          d.metric,
        );
      }
      continue;
    }

    const { rows, query } = await data.split(d.metric, day);
    const diag = contributions(rows, { now: d.value, expected: d.expected });

    const deploys = await data.deploys();
    const google = checkGoogle(await data.updates(), day, googleRelevant(d.metric, diag));
    const release = checkRelease(deploys, data.bounds(day), diag);
    const onePage = checkOnePage(diag);
    const calendar = checkCalendar(day, d, lastYearZ(data.lastYear[d.metric], day));
    if (calendar.state === 'doubt' && !calendar.holiday && calendar.label.startsWith('Normal for a')) {
      night.skipped.push(`${d.metric}: ${calendar.label}`);
      continue;
    }
    const checks: Array<Check & { earned?: boolean }> = [complete, tracking, bots, google, release, onePage, calendar];
    const level = levelOf(d, checks);

    const top = diag.top;
    const change = Math.abs(d.value - d.expected);
    const without = top ? d.value - top.delta : null;
    const doubt =
      level !== 'unsure'
        ? null
        : google.state === 'doubt' && google.update
          ? `a Google update (${google.update.name}) was rolling out, so it may not be your site`
          : calendar.state === 'doubt' && calendar.holiday
            ? `it was ${calendar.holiday}, when many people are away`
            : calendar.state === 'doubt'
              ? 'last year this date moved the same way'
              : release.state === 'doubt' && release.deploy
                ? `you released on ${weekdayName(dayOfMs(release.deploy.at, data, day))}, and I can’t tell yet if that did it`
                : google.state === 'unknown'
                  ? 'I couldn’t check whether a Google update was rolling out'
                  : null;
    const facts: ChangeFacts = {
      kind: 'change',
      metric: d.metric,
      dir: d.dir,
      day,
      value: d.value,
      expected: d.expected,
      low: d.low,
      high: d.high,
      pct: Math.round((change / Math.max(d.expected, 1)) * 100),
      times: Math.round((d.value / Math.max(d.expected, 1)) * 10) / 10,
      rare: d.rare,
      top: top
        ? {
            dim: top.dim,
            value: top.value,
            label: top.label,
            delta: Math.round(Math.abs(top.delta)),
            change: Math.round(change),
            normalWithout: without !== null && without >= d.low && without <= d.high,
          }
        : null,
      spread: !top && rows.length > 1,
      release:
        release.state === 'doubt' && release.deploy
          ? {
              day: dayOfMs(release.deploy.at, data, day),
              sha: release.deploy.sha,
              page: release.deploy.page,
              earned: !!release.earned,
            }
          : null,
      update: google.update ? { name: google.update.name } : null,
      doubt,
      level,
      labels: diag.labels,
    };
    const recent = x.s.values.slice(Math.max(0, x.s.values.length - 28));
    const band = { day, value: d.value, low: Math.round(d.low), high: Math.round(d.high), recent };
    await say(`${d.metric}-${d.dir}-${day}`, facts, checks, band, d, diag, [data.seriesQuery, query], night, d.metric);
  }
  return night;
}

function dayOfMs(at: number, data: NightData, day: string): string {
  for (let i = 0; i <= 14; i++) {
    const d = addDays(day, -i);
    const b = data.bounds(d);
    if (at >= b.dayStart && at < b.dayEnd) return d;
  }
  return day;
}
