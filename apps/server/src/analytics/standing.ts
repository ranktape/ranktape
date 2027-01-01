import type { SearchStretch } from '@ranktape/shared';
import { openDoors } from '@ranktape/shared/src/doors';
import { scoreOf, type Report } from '@ranktape/engine';
import type { Site } from '../db/app';
import { EVENTS, GSC, GSC_AI, query } from '../db/clickhouse';
import type { Period } from '../api/period';
import { scope, type Filters } from '../api/stats';
import { inGoogle } from '../getfound/map';
import { AI_SINCE, normalizePage, searchWindow } from '../gsc/gsc';
import { FINAL_READ } from '../gsc/fresh';
import { doorStatus } from '../grow/doors';
import { sitemapStatus } from '../grow/sitemap';
import { latestTest, listTests } from '../grow/store';
import { orElse } from '../lib/fellback';
import { OPENED_PAGE } from './counted';
import { NET_REVENUE } from './money';

export interface Platform {
  name: string;
  people: number;
  before: number;
  pages: number;
  pagesBefore: number;
  revenue: number;
}

export interface Platforms {
  all: Omit<Platform, 'name'>;
  each: Platform[];
  google: { clicks: number; before: number | null; shown: number; pages: number; pagesBefore: number | null } | null;
}

type EngineRow = { g: number; name: string; people: number; pages: number; money: number };

export async function platforms(site: Site, p: Period, filters: Filters = {}): Promise<Platforms> {
  const f: Filters = { ...filters, channel: 'ai_search' };
  const rowsOf = async (from: Date, to: Date) => {
    const { where, params } = await scope(site, from, to, f);
    return query<EngineRow>(
      `SELECT grouping(ai_engine) AS g, ai_engine AS name, uniqExactIf(visitor_id, ${OPENED_PAGE}) AS people, uniqIf(entry_path, ${OPENED_PAGE}) AS pages, round(${NET_REVENUE}, 2) AS money
       FROM ${EVENTS} WHERE ${where} GROUP BY GROUPING SETS ((ai_engine), ())`,
      params,
    );
  };
  const [now, before, google] = await Promise.all([
    rowsOf(p.from, p.to),
    rowsOf(p.prevFrom, p.prevTo),
    googleAi(site, p).catch(orElse(null, "[standing] Google's AI answers", site.domain)),
  ]);
  const was = new Map(before.filter((r) => !Number(r.g)).map((r) => [r.name, r]));
  const row = (r: EngineRow | undefined, old: EngineRow | undefined) => ({
    people: r?.people ?? 0,
    before: old?.people ?? 0,
    pages: r?.pages ?? 0,
    pagesBefore: old?.pages ?? 0,
    revenue: r?.money ?? 0,
  });
  const names = new Set([...now, ...before].filter((r) => !Number(r.g) && r.people > 0).map((r) => r.name));
  const current = new Map(now.filter((r) => !Number(r.g)).map((r) => [r.name, r]));
  return {
    all: row(
      now.find((r) => Number(r.g)),
      before.find((r) => Number(r.g)),
    ),
    each: [...names]
      .map((name) => ({ name: name || 'Other AI', ...row(current.get(name), was.get(name)) }))
      .sort((a, b) => b.people - a.people || b.before - a.before || a.name.localeCompare(b.name)),
    google,
  };
}

async function googleAi(site: Site, p: Period): Promise<Platforms['google']> {
  const w = await searchWindow(site, p);
  if (!w || w.to < AI_SINCE) return null;
  const rows = await query<{ cur: number; clicks: number; shown: number; pages: number }>(
    `SELECT date >= {from:Date} AS cur, sumIf(clicks, page = '') AS clicks, sumIf(impressions, page = '') AS shown, uniqIf(page, page != '' AND impressions > 0) AS pages
     FROM ${GSC_AI} FINAL WHERE site_id = {site:String} AND date >= {prevFrom:Date} AND date <= {to:Date} GROUP BY cur`,
    { site: site.id, ...w },
  );
  const now = rows.find((r) => Number(r.cur));
  if (!now?.shown && !now?.pages) return null;
  const old = w.prevFrom >= AI_SINCE ? rows.find((r) => !Number(r.cur)) : undefined;
  const compare = w.prevFrom >= AI_SINCE;
  return {
    clicks: now.clicks,
    before: compare ? (old?.clicks ?? 0) : null,
    shown: now.shown,
    pages: now.pages,
    pagesBefore: compare ? (old?.pages ?? 0) : null,
  };
}

export interface Dot {
  q: string;
  place: number;
  was: number | null;
  shown: number;
  clicks: number;
  page: string;
}

export const STEPS = [
  { id: 'first', upTo: 1.5 },
  { id: 'three', upTo: 3.5 },
  { id: 'one', upTo: 10.5 },
  { id: 'two', upTo: 20.5 },
  { id: 'back', upTo: Infinity },
] as const;
export type StepId = (typeof STEPS)[number]['id'];
export const stepOf = (place: number): StepId => STEPS.find((s) => place < s.upTo)!.id;

export interface Climb {
  from: string;
  to: string;
  steps: Record<StepId, { now: number; before: number }>;
  total: number;
  totalBefore: number;
  dots: Dot[];
  next: (Dot & { into: StepId }) | null;
}

const SEEN_ENOUGH = 5;
const MOST_DOTS = 60;

export function climbOf(
  w: { from: string; to: string },
  now: Array<{ q: string; place: number; shown: number; clicks: number; page: string }>,
  before: Array<{ q: string; place: number; shown: number }>,
): Climb | null {
  const enough = now.filter((r) => r.shown >= SEEN_ENOUGH);
  if (!enough.length) return null;
  const old = before.filter((r) => r.shown >= SEEN_ENOUGH);
  const was = new Map(old.map((r) => [r.q, r.place]));
  const steps = Object.fromEntries(STEPS.map((s) => [s.id, { now: 0, before: 0 }])) as Climb['steps'];
  for (const r of enough) steps[stepOf(r.place)].now++;
  for (const r of old) steps[stepOf(r.place)].before++;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const all = enough
    .map((r) => ({
      q: r.q,
      place: r1(r.place),
      was: was.has(r.q) ? r1(was.get(r.q)!) : null,
      shown: r.shown,
      clicks: r.clicks,
      page: r.page,
    }))
    .sort((a, b) => b.shown - a.shown || a.place - b.place || a.q.localeCompare(b.q));
  return {
    from: w.from,
    to: w.to,
    steps,
    total: enough.length,
    totalBefore: old.length,
    dots: all.slice(0, MOST_DOTS),
    next: stepsUp(all, 1)[0] ?? null,
  };
}

export function stepsUp(dots: Dot[], each: number): Array<Dot & { into: StepId }> {
  return (
    [
      ['two', 'one'],
      ['one', 'three'],
      ['three', 'first'],
      ['back', 'two'],
    ] as Array<[StepId, StepId]>
  ).flatMap(([from, into]) =>
    dots
      .filter((d) => stepOf(d.place) === from)
      .slice(0, each)
      .map((d) => ({ ...d, into })),
  );
}

export function movedUp(stretches: SearchStretch[]): Record<StepId, { of: number; up: number }> {
  const out = Object.fromEntries(STEPS.map((s) => [s.id, { of: 0, up: 0 }])) as Record<
    StepId,
    { of: number; up: number }
  >;
  const at = new Map(stretches.map((s) => [`${s.w} ${s.key}`, s.position]));
  const rank = (p: number) => STEPS.findIndex((s) => s.id === stepOf(p));
  for (const s of stretches) {
    const next = at.get(`${s.w - 1} ${s.key}`);
    if (next === undefined) continue;
    const step = out[stepOf(s.position)];
    step.of++;
    if (rank(next) < rank(s.position)) step.up++;
  }
  return out;
}

export async function climb(site: Site, p: Period): Promise<Climb | null> {
  const w = await searchWindow(site, p);
  if (!w) return null;
  const params = { site: site.id, ...w };
  const [now, before] = await Promise.all([
    query<{ q: string; page: string; clk: number; imp: number; pos: number }>(
      `SELECT query AS q, argMax(page, impressions) AS page, sum(clicks) AS clk, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}
       GROUP BY query ORDER BY imp DESC LIMIT 5000`,
      params,
    ),
    query<{ q: string; imp: number; pos: number }>(
      `SELECT query AS q, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {prevTo:Date} AND ${FINAL_READ}
       GROUP BY query ORDER BY imp DESC LIMIT 5000`,
      params,
    ),
  ]);
  const own = normalizePage(`https://${site.domain}/`).replace(/\/$/, '');
  const path = (page: string) => (page.startsWith(own) ? page.slice(own.length) || '/' : page);
  return climbOf(
    w,
    now.map((r) => ({ q: r.q, place: r.pos, shown: r.imp, clicks: r.clk, page: path(r.page) })),
    before.map((r) => ({ q: r.q, place: r.pos, shown: r.imp })),
  );
}

export interface Rings {
  score: { value: number; before: number | null; fixes: number } | null;
  pages: { listed: number; of: number } | null;
  doors: { open: number; of: number } | null;
  shut: boolean;
}

export async function rings(site: Site): Promise<Rings> {
  const [tests, latest, map, sitemap, doors] = await Promise.all([
    listTests(site.id, 2),
    latestTest(site.id),
    inGoogle(site.id),
    sitemapStatus(site),
    doorStatus(site.id),
  ]);
  const score = latest ? scoreOf(latest.report as Report) : null;
  const google = sitemap?.state === 'done' ? sitemap.google : null;
  return {
    score: score === null ? null : { value: score, before: tests[1]?.score ?? null, fixes: tests[0]?.fixes ?? 0 },
    pages: map ?? (google?.inspected ? { listed: google.listed, of: google.inspected } : null),
    doors: openDoors(doors),
    shut: Boolean(latest) && score === null,
  };
}
