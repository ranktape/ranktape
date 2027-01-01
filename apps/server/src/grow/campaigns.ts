import { CHANNEL_LABELS, type Channel } from '@ranktape/shared';
import type { Site } from '../db/app';
import { db } from '../db/sql';
import { EVENTS, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { NET_REVENUE, SALE } from '../analytics/money';
import { scope, windowScope } from '../api/stats';
import { localDateKey, localMidnight, resolvePeriod } from '../api/period';
import { randomId } from '../lib/crypto';
import { HttpError } from '../lib/http';

export const BRICK_KINDS = ['channel', 'source', 'entry_path', 'utm_campaign'] as const;
type BrickKind = (typeof BRICK_KINDS)[number];
export interface Brick {
  kind: BrickKind;
  value: string;
}

export type Measure = 'people' | 'sales';

export const MAX_BRICKS = 6;
const MAX_CAMPAIGNS = 20;
export const MAX_DAYS = 180;
const MAX_GOAL = 140;
const MAX_VALUE = 300;
const MAX_TARGET = 10_000_000;
const NONE = 255;
const DAY = 86_400_000;

export interface Campaign {
  id: string;
  goal: string;
  measure: Measure;
  target: number;
  starts: string;
  ends: string;
  bricks: Brick[];
  createdAt: number;
}

export interface Counts {
  people: number;
  sales: number;
  money: number;
}

export interface BrickResult extends Counts {
  brick: Brick;
  label: string;
  before: Counts;
}

export interface CampaignResult extends Omit<Campaign, 'bricks'> {
  state: 'waiting' | 'running' | 'over';
  day: number;
  days: number;
  currency: string;
  total: Counts;
  before: Counts;
  bricks: BrickResult[];
  pace: number | null;
  measured: { from: string; to: string; beforeFrom: string } | null;
}

const ZERO: Counts = { people: 0, sales: 0, money: 0 };

export function brickLabel(b: Brick): string {
  if (b.kind === 'channel') return CHANNEL_LABELS[b.value as Channel] ?? b.value;
  if (b.kind === 'source') return `From ${b.value}`;
  if (b.kind === 'entry_path') return `Landed on ${b.value}`;
  return `Link tagged “${b.value}”`;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function dayNumber(s: string): number | null {
  const m = DAY_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return t / DAY;
}

export function checkCampaign(x: unknown): Omit<Campaign, 'id' | 'createdAt'> {
  const bad = (why: string): never => {
    throw new HttpError(400, why);
  };
  if (!x || typeof x !== 'object') bad('Send {"goal", "measure", "target", "starts", "ends", "bricks"}.');
  const o = x as Record<string, unknown>;
  const goal = typeof o.goal === 'string' ? o.goal.trim().replace(/\s+/g, ' ') : '';
  if (!goal) bad('Say what the campaign is for, in a few words.');
  if (goal.length > MAX_GOAL) bad(`Keep the goal under ${MAX_GOAL} characters.`);
  const measure =
    o.measure === 'sales'
      ? 'sales'
      : o.measure === 'people' || o.measure === undefined
        ? 'people'
        : bad('measure is "people" or "sales".');
  const target = Number(o.target);
  if (!Number.isInteger(target) || target < 1 || target > MAX_TARGET) bad('target is a whole number above 0.');
  const starts = typeof o.starts === 'string' ? o.starts : '';
  const ends = typeof o.ends === 'string' ? o.ends : '';
  const a = dayNumber(starts);
  const b = dayNumber(ends);
  if (a === null || b === null) bad('starts and ends are days like 2026-12-24.');
  if (b! < a!) bad('The last day comes after the first.');
  if (b! - a! + 1 > MAX_DAYS) bad(`A campaign lasts at most ${MAX_DAYS} days.`);
  if (!Array.isArray(o.bricks) || !o.bricks.length) bad('Pick at least one block.');
  const list = o.bricks as unknown[];
  if (list.length > MAX_BRICKS) bad(`At most ${MAX_BRICKS} blocks.`);
  const bricks: Brick[] = [];
  for (const r of list) {
    const k = (r as Record<string, unknown>)?.kind;
    const v = (r as Record<string, unknown>)?.value;
    if (!BRICK_KINDS.includes(k as BrickKind)) bad(`A block's kind is one of ${BRICK_KINDS.join(', ')}.`);
    if (typeof v !== 'string' || !v.trim() || v.length > MAX_VALUE) bad('Each block needs a value.');
    const value = (v as string).trim();
    if (k === 'channel' && !(value in CHANNEL_LABELS)) bad(`No channel called “${value}”.`);
    if (bricks.some((x) => x.kind === k && x.value === value)) bad('The same block is there twice.');
    bricks.push({ kind: k as BrickKind, value });
  }
  return { goal, measure, target, starts, ends, bricks };
}

export function brickSql(bricks: Brick[]): { expr: string; params: Record<string, string> } {
  if (!bricks.length) return { expr: String(NONE), params: {} };
  const params: Record<string, string> = {};
  const parts = bricks.map((b, i) => {
    if (!BRICK_KINDS.includes(b.kind)) throw new Error(`campaigns: no such block kind ${b.kind}`);
    params[`cb${i}`] = b.value;
    return `${b.kind} = {cb${i}:String}, ${i}`;
  });
  return { expr: `multiIf(${parts.join(', ')}, ${NONE})`, params };
}

export function campaignDays(
  c: Pick<Campaign, 'starts' | 'ends'>,
  tz: string,
  now: number,
): { state: CampaignResult['state']; day: number; days: number } {
  const a = dayNumber(c.starts)!;
  const b = dayNumber(c.ends)!;
  const today = dayNumber(localDateKey(new Date(now), tz))!;
  const days = b - a + 1;
  if (today < a) return { state: 'waiting', day: 0, days };
  if (today > b) return { state: 'over', day: days, days };
  return { state: 'running', day: today - a + 1, days };
}

interface PeopleRow {
  w: number;
  b: number;
  n: number;
}
interface MoneyRow {
  w: number;
  b: number;
  sales: number;
  money: number;
}

export function assemble(
  c: Campaign,
  people: PeopleRow[],
  money: MoneyRow[],
): { total: Counts; before: Counts; bricks: BrickResult[] } {
  const at = (w: number, i: number): Counts => ({
    people: Number(people.find((r) => Number(r.w) === w && Number(r.b) === i)?.n ?? 0),
    sales: Number(money.find((r) => Number(r.w) === w && Number(r.b) === i)?.sales ?? 0),
    money: Number(money.find((r) => Number(r.w) === w && Number(r.b) === i)?.money ?? 0),
  });
  const bricks = c.bricks.map((brick, i) => ({ brick, label: brickLabel(brick), ...at(1, i), before: at(0, i) }));
  const sum = (xs: Counts[]): Counts => ({
    people: xs.reduce((s, x) => s + x.people, 0),
    sales: xs.reduce((s, x) => s + x.sales, 0),
    money: Math.round(xs.reduce((s, x) => s + x.money, 0) * 100) / 100,
  });
  return { total: sum(bricks), before: sum(bricks.map((b) => b.before)), bricks };
}

export function paceOf(so: number, elapsedMs: number, wholeMs: number): number | null {
  if (elapsedMs < 2 * DAY || wholeMs <= elapsedMs) return null;
  return Math.round((so / elapsedMs) * wholeMs);
}

export async function campaignResult(site: Site, c: Campaign, now = Date.now()): Promise<CampaignResult> {
  const tz = site.timezone || 'UTC';
  const { state, day, days } = campaignDays(c, tz, now);
  const base = { ...c, state, day, days, currency: site.currency };
  if (state === 'waiting') {
    return {
      ...base,
      total: ZERO,
      before: ZERO,
      bricks: c.bricks.map((brick) => ({ brick, label: brickLabel(brick), ...ZERO, before: ZERO })),
      pace: null,
      measured: null,
    };
  }
  const p = resolvePeriod('custom', tz, new Date(now), { from: c.starts, to: c.ends });
  const before = { from: new Date(p.from.getTime() - (p.to.getTime() - p.from.getTime())), to: p.from };
  const { where, params, w } = await windowScope(site, [before, { from: p.from, to: p.to }]);
  const { expr, params: bp } = brickSql(c.bricks);
  const all = { ...params, ...bp };
  const [people, money] = await Promise.all([
    query<PeopleRow>(
      `SELECT w, b, count() AS n FROM (
         SELECT ${w} AS w, visitor_id, max(${OPENED_PAGE}) AS seen, minIf(${expr}, ${OPENED_PAGE}) AS b
         FROM ${EVENTS} WHERE ${where} GROUP BY w, visitor_id)
       WHERE seen AND b < ${NONE} GROUP BY w, b`,
      all,
    ),
    query<MoneyRow>(
      `SELECT ${w} AS w, ${expr} AS b, countIf(${SALE}) AS sales, round(${NET_REVENUE}, 2) AS money
       FROM ${EVENTS} WHERE ${where} AND type = 'revenue' GROUP BY w, b HAVING b < ${NONE}`,
      all,
    ),
  ]);
  const r = assemble(c, people, money);
  const whole = localMidnight(...dayAfter(c.ends), tz).getTime() - p.from.getTime();
  const pace =
    state === 'running'
      ? paceOf(c.measure === 'sales' ? r.total.sales : r.total.people, p.to.getTime() - p.from.getTime(), whole)
      : null;
  return {
    ...base,
    ...r,
    pace,
    measured: { from: p.from.toISOString(), to: p.to.toISOString(), beforeFrom: before.from.toISOString() },
  };
}

function dayAfter(s: string): [number, number, number] {
  const m = DAY_RE.exec(s)!;
  return [Number(m[1]), Number(m[2]), Number(m[3]) + 1];
}

interface Row {
  id: string;
  goal: string;
  measure: string;
  target: number;
  starts: string;
  ends: string;
  bricks: string;
  created_at: number;
}

const fromRow = (r: Row): Campaign => ({
  id: r.id,
  goal: r.goal,
  measure: r.measure === 'sales' ? 'sales' : 'people',
  target: Number(r.target),
  starts: r.starts,
  ends: r.ends,
  bricks: JSON.parse(r.bricks) as Brick[],
  createdAt: Number(r.created_at),
});

export async function listCampaigns(siteId: string): Promise<Campaign[]> {
  const rows = await db.all<Row>(
    'SELECT id, goal, measure, target, starts, ends, bricks, created_at FROM campaigns WHERE site_id = ? ORDER BY starts DESC, created_at DESC',
    siteId,
  );
  return rows.map(fromRow);
}

async function getCampaign(siteId: string, id: string): Promise<Campaign | null> {
  const r = await db.get<Row>(
    'SELECT id, goal, measure, target, starts, ends, bricks, created_at FROM campaigns WHERE site_id = ? AND id = ?',
    siteId,
    id,
  );
  return r ? fromRow(r) : null;
}

export async function saveCampaign(
  siteId: string,
  input: unknown,
  by: string | null,
  id?: string,
  now = Date.now(),
): Promise<Campaign> {
  const c = checkCampaign(input);
  if (id) {
    const had = await getCampaign(siteId, id);
    if (!had) throw new HttpError(404, 'No such campaign.');
    await db.run(
      'UPDATE campaigns SET goal = ?, measure = ?, target = ?, starts = ?, ends = ?, bricks = ? WHERE site_id = ? AND id = ?',
      c.goal,
      c.measure,
      c.target,
      c.starts,
      c.ends,
      JSON.stringify(c.bricks),
      siteId,
      id,
    );
    return { ...c, id, createdAt: had.createdAt };
  }
  const n = await db.get<{ n: number }>('SELECT count(*) AS n FROM campaigns WHERE site_id = ?', siteId);
  if (Number(n?.n ?? 0) >= MAX_CAMPAIGNS)
    throw new HttpError(400, `At most ${MAX_CAMPAIGNS} campaigns. Delete an old one first.`);
  const made = { ...c, id: randomId(12), createdAt: now };
  await db.run(
    'INSERT INTO campaigns (id, site_id, goal, measure, target, starts, ends, bricks, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    made.id,
    siteId,
    made.goal,
    made.measure,
    made.target,
    made.starts,
    made.ends,
    JSON.stringify(made.bricks),
    now,
    by,
  );
  return made;
}

export async function deleteCampaign(siteId: string, id: string): Promise<boolean> {
  const r = await db.run('DELETE FROM campaigns WHERE site_id = ? AND id = ?', siteId, id);
  return r.changes > 0;
}

interface BrickChoice extends Brick {
  label: string;
  people: number;
}

export async function brickChoices(site: Site, now = Date.now()): Promise<BrickChoice[]> {
  const p = resolvePeriod('30d', site.timezone || 'UTC', new Date(now));
  const { where, params } = await scope(site, p.from, p.to);
  const top = (kind: BrickKind, k: number) =>
    query<{ v: string; n: number }>(
      `SELECT ${kind} AS v, uniqIf(visitor_id, ${OPENED_PAGE}) AS n FROM ${EVENTS}
       WHERE ${where} AND ${kind} != '' GROUP BY v HAVING n > 0 ORDER BY uniqIf(visitor_id, ${OPENED_PAGE}) DESC LIMIT ${k}`,
      params,
    ).then((rows) =>
      rows.map(
        (r): BrickChoice => ({ kind, value: r.v, label: brickLabel({ kind, value: r.v }), people: Number(r.n) }),
      ),
    );
  const lists = await Promise.all([top('channel', 6), top('source', 8), top('entry_path', 8), top('utm_campaign', 6)]);
  const channelNames = new Set(Object.values(CHANNEL_LABELS));
  return lists.flat().filter((b) => !(b.kind === 'source' && channelNames.has(b.value)));
}
