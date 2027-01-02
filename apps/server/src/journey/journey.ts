import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, GSC, query } from '../db/clickhouse';
import { db } from '../db/sql';
import { OPENED_PAGE } from '../analytics/counted';
import { RENEWAL, SALE } from '../analytics/money';
import { changeResults } from '../grow/results';
import { integrationFor } from '../revenue/integrations';

export type StageId = 'day' | 'week' | 'month' | 'quarter' | 'year';

export const STAGES: Array<{ id: StageId; label: string; fromDay: number }> = [
  { id: 'day', label: 'Day 1', fromDay: 0 },
  { id: 'week', label: 'Week 1', fromDay: 7 },
  { id: 'month', label: 'Month 1', fromDay: 30 },
  { id: 'quarter', label: 'Month 3', fromDay: 90 },
  { id: 'year', label: 'Year 1', fromDay: 365 },
];

type MilestoneId =
  | 'visit'
  | 'test'
  | 'google-connected'
  | 'visits-100'
  | 'google-click'
  | 'ai-crawler'
  | 'ai-visit'
  | 'release'
  | 'sale'
  | 'named'
  | 'visits-1000'
  | 'helped'
  | 'renewal'
  | 'visits-10000'
  | 'year';

interface MilestoneDef {
  id: MilestoneId;
  stage: StageId;
  label: string;
  /** one step that gets there, for when it hasn't happened */
  how: string;
}

/** In the order a site usually meets them. */
export const MILESTONES: MilestoneDef[] = [
  { id: 'visit', stage: 'day', label: 'First visit counted', how: 'Add one line to your site: Settings → Install.' },
  { id: 'test', stage: 'day', label: 'First site test', how: 'Run the test on Grow → Fixes.' },
  { id: 'google-connected', stage: 'day', label: 'Google connected', how: 'Connect Search Console on Grow → Connect.' },
  { id: 'visits-100', stage: 'week', label: '100 visits', how: 'Tell people where they already look: Grow → Launch.' },
  {
    id: 'google-click',
    stage: 'week',
    label: 'First click from Google',
    how: 'Do the first job on Grow → Fixes. Google needs a few days.',
  },
  { id: 'ai-crawler', stage: 'week', label: 'First AI crawler read you', how: 'Let AI search in: Grow → AI doors.' },
  {
    id: 'ai-visit',
    stage: 'week',
    label: 'First visit from an AI answer',
    how: 'Answer what buyers ask AI: Grow → AI answers.',
  },
  {
    id: 'release',
    stage: 'month',
    label: 'First release measured',
    how: 'When a change goes live, run ranktape deploy, or tell your AI to.',
  },
  { id: 'sale', stage: 'month', label: 'First sale tied to its visit', how: 'Connect payments on Revenue → Connect.' },
  {
    id: 'named',
    stage: 'month',
    label: 'First AI answer that names you',
    how: "Have a buyer's question asked for you: Grow → AI answers.",
  },
  {
    id: 'visits-1000',
    stage: 'month',
    label: '1,000 visits',
    how: 'Build one page for a search people type: Grow → Keywords.',
  },
  {
    id: 'helped',
    stage: 'quarter',
    label: 'A release that helped',
    how: 'Change one thing at a time: Grow → Before / after.',
  },
  {
    id: 'renewal',
    stage: 'quarter',
    label: 'First customer who paid again',
    how: 'See where they first came from: Revenue → Who stays.',
  },
  {
    id: 'visits-10000',
    stage: 'quarter',
    label: '10,000 visits',
    how: 'Make more pages like the ones customers came from.',
  },
  { id: 'year', stage: 'year', label: 'One year of growing', how: 'Keep going.' },
];

export interface Milestone extends MilestoneDef {
  /** when it happened, or null */
  at: number | null;
}

export interface Journey {
  /** when the journey started: the first visit counted, or when the site was added */
  startedAt: number;
  day: number;
  stage: StageId;
  stages: Array<{ id: StageId; label: string; fromDay: number; done: number; of: number; current: boolean }>;
  milestones: Milestone[];
  next: Milestone | null;
  sentence: string;
}

const DAY = 86_400_000;

/** Which stage a day falls in. */
export function stageOf(day: number): StageId {
  let out: StageId = 'day';
  for (const s of STAGES) if (day >= s.fromDay) out = s.id;
  return out;
}

/**
 * Puts it together from the dates found. Pure, so the rules are tested without a database. `next` is the
 * first milestone not reached in the current stage or an earlier one; when those are all done, the first of
 * the stages after.
 */
export function buildJourney(
  found: Partial<Record<MilestoneId, number | null>>,
  siteCreated: number,
  now: number,
): Journey {
  const firstVisit = found.visit ?? null;
  const startedAt = Math.min(firstVisit ?? siteCreated, siteCreated);
  const day = Math.max(0, Math.floor((now - startedAt) / DAY));
  const stage = stageOf(day);
  const at = { ...found, year: day >= 365 ? startedAt + 365 * DAY : null };
  const milestones: Milestone[] = MILESTONES.map((m) => ({ ...m, at: at[m.id] ?? null }));
  const stageIndex = STAGES.findIndex((s) => s.id === stage);
  const reachable = (m: Milestone) => STAGES.findIndex((s) => s.id === m.stage) <= stageIndex;
  // A year comes only with time: it is next only when nothing else is left.
  const next =
    milestones.find((m) => !m.at && reachable(m) && m.id !== 'year') ??
    milestones.find((m) => !m.at && m.id !== 'year') ??
    milestones.find((m) => !m.at) ??
    null;
  const stages = STAGES.map((s) => {
    const mine = milestones.filter((m) => m.stage === s.id);
    return {
      id: s.id,
      label: s.label,
      fromDay: s.fromDay,
      done: mine.filter((m) => m.at).length,
      of: mine.length,
      current: s.id === stage,
    };
  });
  const reached = milestones.filter((m) => m.at).length;
  const sentence = `Day ${day + 1} with RankTape. ${reached} of ${milestones.length} milestones reached.${next ? ` Next: ${next.label.charAt(0).toLowerCase()}${next.label.slice(1)}.` : ' Every milestone reached.'}`;
  return { startedAt, day, stage, stages, milestones, next, sentence };
}

/** The first day the running total of visits reached each mark. */
export function crossings(days: Array<{ d: string; v: number }>, marks: number[]): Map<number, number> {
  const out = new Map<number, number>();
  let total = 0;
  for (const { d, v } of days) {
    total += Number(v);
    for (const m of marks) if (!out.has(m) && total >= m) out.set(m, Date.parse(`${d}T00:00:00Z`));
  }
  return out;
}

/** A ClickHouse min() over no rows is 1970: that means "never". */
const when = (t: string | number | null | undefined): number | null => {
  if (t === null || t === undefined || t === '') return null;
  const ms = typeof t === 'number' ? t : Date.parse(String(t).replace(' ', 'T') + (String(t).includes('Z') ? '' : 'Z'));
  return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) ? ms : null;
};

export async function journey(site: Site, now = Date.now()): Promise<Journey> {
  const p = { site: site.id };
  const [firsts, days, bots, google, test, release, named, gsc, results] = await Promise.all([
    query<{ visit: string; ai: string; sale: string; renewal: string }>(
      `SELECT minIf(ts, ${OPENED_PAGE}) AS visit, minIf(ts, ${OPENED_PAGE} AND ai_engine != '') AS ai,
              minIf(ts, ${SALE}) AS sale, minIf(ts, ${RENEWAL}) AS renewal
       FROM ${EVENTS} WHERE site_id = {site:String}`,
      p,
    ),
    query<{ d: string; v: number }>(
      `SELECT toString(toDate(ts)) AS d, uniqExact(session_id) AS v FROM ${EVENTS}
       WHERE site_id = {site:String} AND ${OPENED_PAGE} GROUP BY toDate(ts) ORDER BY toDate(ts)`,
      p,
    ),
    query<{ t: string; n: number }>(
      `SELECT min(ts) AS t, count() AS n FROM ${BOT_HITS} WHERE site_id = {site:String} AND category = 'ai'`,
      p,
    ),
    query<{ d: string; n: number }>(
      `SELECT toString(min(date)) AS d, count() AS n FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND clicks > 0`,
      p,
    ),
    db.get<{ at: number | null }>('SELECT min(created_at) AS at FROM grow_tests WHERE site_id = ?', site.id),
    db.get<{ at: number | null }>('SELECT min(at) AS at FROM deploys WHERE site_id = ?', site.id),
    db.get<{ at: number | null }>('SELECT min(at) AS at FROM ai_readings WHERE site_id = ? AND named', site.id),
    integrationFor(site.id, 'gsc'),
    changeResults(site, now).catch((e) => (console.error('[journey] results', (e as Error).message), [])),
  ]);
  const f = firsts[0];
  const marks = crossings(days, [100, 1000, 10000]);
  const helped = results
    .flatMap((r) =>
      r.checkpoints.filter((c) => c.verdict === 'helped').map((c) => Date.parse(`${c.ready_on}T00:00:00Z`)),
    )
    .sort((a, b) => a - b)[0];
  const num = (x: number | string | null | undefined) => (x === null || x === undefined ? null : Number(x) || null);
  const found: Partial<Record<MilestoneId, number | null>> = {
    visit: when(f?.visit),
    test: num(test?.at),
    'google-connected': gsc?.has_secret ? (num((gsc as { created_at?: number }).created_at) ?? now) : null,
    'visits-100': marks.get(100) ?? null,
    'google-click': Number(google[0]?.n) ? when(google[0]?.d) : null,
    'ai-crawler': Number(bots[0]?.n) ? when(bots[0]?.t) : null,
    'ai-visit': when(f?.ai),
    release: num(release?.at),
    sale: when(f?.sale),
    named: num(named?.at),
    'visits-1000': marks.get(1000) ?? null,
    helped: helped ?? null,
    renewal: when(f?.renewal),
    'visits-10000': marks.get(10000) ?? null,
  };
  return buildJourney(found, Number(site.created_at) || now, now);
}
