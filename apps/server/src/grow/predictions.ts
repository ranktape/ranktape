import { PREDICTION } from '@ranktape/shared/src/labels';
import { db, type Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { OPENED_PAGE } from '../analytics/counted';
import { randomId, sha256Hex } from '../lib/crypto';
import { pagePath } from './deploys';
import type { ChangeResult, Checkpoint } from './results';

export const MEASURES = ['page_visits', 'google', 'ai', 'sales'] as const;
export type Measure = (typeof MEASURES)[number];
type Direction = 'up' | 'down';
export const WINDOWS = [7, 14, 28] as const;
export type Window = (typeof WINDOWS)[number];
export type Grade = 'right' | 'wrong' | 'cant_tell';

/** How each measure is said, short. */
const MEASURE_WORDS: Record<Measure, string> = {
  page_visits: 'Visits to the page',
  google: 'Visits from Google',
  ai: 'Visits from AI answers',
  sales: 'Money from sales',
};

/** Visits each side of a window needs before a move means anything (the same bar results.ts uses for visits). */
const MIN_COUNT = 20;
const MAX_SIZE = 1000;
const DAY = 86_400_000;

export interface PredictionInput {
  measure: Measure;
  direction: Direction;
  /** the smallest move predicted, in whole percent (20 = at least 20%) */
  size: number;
  page: string;
  days: Window;
}

export interface Prediction extends PredictionInput {
  id: string;
  site_id: string;
  deploy_id: string;
  author: 'owner' | 'agent';
  at: number;
  /** the hash of this site's prediction before this one ('' for the first) */
  prev: string;
  hash: string;
  /** the website's id on the server where this was locked, when it came from another one ('' otherwise) */
  born?: string;
}

export class PredictionError extends Error {}

/** What a caller sent, checked. Throws a PredictionError that says, in plain words, what to send instead. */
export function cleanPrediction(raw: unknown): PredictionInput {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const measure = String(r.measure ?? '') as Measure;
  if (!MEASURES.includes(measure)) throw new PredictionError(`measure must be one of ${MEASURES.join(', ')}.`);
  const direction = String(r.direction ?? '') as Direction;
  if (direction !== 'up' && direction !== 'down') throw new PredictionError('direction must be up or down.');
  const size = Number(r.size);
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIZE)
    throw new PredictionError(`size is the smallest move, in whole percent, from 1 to ${MAX_SIZE}.`);
  if (direction === 'down' && size > 100) throw new PredictionError('Nothing falls more than 100%.');
  const page = pagePath(String(r.page ?? ''));
  if (!page) throw new PredictionError('page is the page the release is about, like /pricing.');
  const days = r.days === undefined || r.days === null ? 28 : Number(r.days);
  if (!WINDOWS.includes(days as Window)) throw new PredictionError('days must be 7, 14 or 28.');
  return { measure, direction, size, page, days: days as Window };
}

/**
 * The hash of everything a prediction says, when it was said, and what came before it. Fixed order: never
 * reorder.
 */
export function predictionHash(p: Omit<Prediction, 'hash'>): string {
  return sha256Hex(
    JSON.stringify([
      PREDICTION,
      p.born || p.site_id,
      p.deploy_id,
      p.measure,
      p.direction,
      p.size,
      p.page,
      p.days,
      p.author,
      p.at,
      p.prev,
    ]),
  );
}

const COLUMNS = 'id, site_id, deploy_id, measure, direction, size, page, days, author, at, prev, hash, born';

function fromRow(r: Prediction): Prediction {
  return { ...r, size: Number(r.size), days: Number(r.days) as Window, at: Number(r.at) };
}

/**
 * Locks one prediction to a release. A release has at most one; trying again says so and changes nothing. Two
 * locks for one site at the same moment can't both follow the same row: the later one reads the newest row
 * again and follows it.
 */
export async function lockPrediction(
  siteId: string,
  deployId: string,
  input: PredictionInput,
  author: Prediction['author'],
  now = Date.now(),
): Promise<Prediction> {
  const p = cleanPrediction(input);
  for (let attempt = 0; ; attempt++) {
    if (await db.get('SELECT 1 AS one FROM predictions WHERE deploy_id = ?', deployId))
      throw new PredictionError('This release already has a prediction, and a prediction can never be changed.');
    const last = await db.get<{ hash: string }>(
      'SELECT hash FROM predictions WHERE site_id = ? ORDER BY seq DESC LIMIT 1',
      siteId,
    );
    const body: Omit<Prediction, 'hash'> = {
      id: randomId(14),
      site_id: siteId,
      deploy_id: deployId,
      ...p,
      author,
      at: now,
      prev: last?.hash ?? '',
    };
    const row: Prediction = { ...body, hash: predictionHash(body) };
    try {
      await db.run(
        `INSERT INTO predictions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        row.id,
        row.site_id,
        row.deploy_id,
        row.measure,
        row.direction,
        row.size,
        row.page,
        row.days,
        row.author,
        row.at,
        row.prev,
        row.hash,
      );
      return row;
    } catch (e) {
      if (attempt >= 2 || !/unique|duplicate/i.test((e as Error).message)) throw e;
      console.error(
        '[predictions] another prediction was locked at the same moment, trying again',
        siteId,
        (e as Error).message,
      );
    }
  }
}

/** Every prediction of a site, oldest first, each checked against its own hash and the one before it. */
export async function sitePredictions(
  siteId: string,
): Promise<{ rows: Array<Prediction & { intact: boolean }>; chain: boolean }> {
  const rows = (
    await db.all<Prediction>(`SELECT ${COLUMNS} FROM predictions WHERE site_id = ? ORDER BY seq`, siteId)
  ).map(fromRow);
  return checkChain(rows);
}

/**
 * intact: this row still hashes to what it said when it was locked. chain: every row follows the one before
 * it, so none was changed, removed or slipped in between.
 */
export function checkChain(rows: Prediction[]): { rows: Array<Prediction & { intact: boolean }>; chain: boolean } {
  let chain = true;
  let prev = '';
  const out = rows.map((r) => {
    const { hash, ...body } = r;
    const intact = predictionHash(body) === hash;
    if (!intact || r.prev !== prev) chain = false;
    prev = r.hash;
    return { ...r, intact };
  });
  return { rows: out, chain };
}

// grading

const pct = (x: number) => `${Math.abs(Math.round(x * 100))}%`;
const moved = (x: number) =>
  Math.round(x * 100) === 0 ? 'stayed the same' : `went ${x > 0 ? 'up' : 'down'} ${pct(x)}`;
const addDays = (key: string, n: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const shortDay = (key: string) =>
  new Date(Date.parse(`${key}T00:00:00Z`)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export interface Graded {
  grade: Grade;
  /** one plain sentence: what happened against what was said */
  why: string;
  before: number | null;
  after: number | null;
  /** after vs before, as a share (0.31 = 31% more) */
  change: number | null;
  ready_on: string | null;
}

/**
 * The release's own numbers for a measure, from its checkpoint. Page visits are counted separately
 * (pageVisits).
 */
function sides(
  p: PredictionInput,
  cp: Checkpoint,
  page: { before: number; after: number } | null,
): { before: number; after: number } | null {
  if (p.measure === 'page_visits') return page;
  if (!cp.before || !cp.after) return null;
  const key = p.measure === 'sales' ? 'money' : p.measure;
  return { before: cp.before[key], after: cp.after[key] };
}

/**
 * Right: it moved the way that was said, by at least the size said, and further than the site's own visits
 * usually swing between two such windows (the checkpoint's normal: the same yardstick results.ts judges
 * visits by). Wrong: it moved less than said, or the other way. Can't tell yet: the days haven't passed,
 * there were too few visits to count, or it moved enough but no more than the site's normal ups and downs.
 *
 * `read`: for a prediction about visits from AI answers or from Google, when that engine first read the page
 * after the release (the Seen-It Clock): { at: null } if it hasn't, null if RankTape can't see that engine's
 * reads on this site. An engine that never read the new page in those days can't have answered from it, so
 * that is "can't tell yet", never "wrong".
 */
export function gradePrediction(
  p: PredictionInput,
  change: ChangeResult | undefined,
  page: { before: number; after: number } | null,
  read: { at: number | null } | null = null,
): Graded {
  const none = { before: null, after: null, change: null };
  if (!change)
    return {
      grade: 'cant_tell',
      why: 'RankTape has no result for this release: it went live more than 90 days ago, or too many releases came after it.',
      ...none,
      ready_on: null,
    };
  const cp = change.checkpoints.find((c) => c.days === p.days);
  if (!cp)
    return { grade: 'cant_tell', why: `There is no ${p.days}-day result for this release.`, ...none, ready_on: null };
  const ready = cp.ready_on;
  if (cp.verdict === 'too_early')
    return {
      grade: 'cant_tell',
      why: `Graded on ${shortDay(ready)}, when its ${p.days} days have passed.`,
      ...none,
      ready_on: ready,
    };
  // The verdict's own sentence says which: too few visits, too little history, or a site that moves too much
  // by itself.
  if (cp.verdict === 'too_few')
    return { grade: 'cant_tell', why: cp.said || 'Too few visits before and after to tell.', ...none, ready_on: ready };
  const s = sides(p, cp, page);
  if (!s) return { grade: 'cant_tell', why: 'RankTape could not count it for these days.', ...none, ready_on: ready };
  const counted = { before: s.before, after: s.after };
  if (p.measure === 'sales' ? s.before <= 0 : s.before < MIN_COUNT || s.after < MIN_COUNT) {
    return {
      grade: 'cant_tell',
      why:
        p.measure === 'sales'
          ? 'There were no sales before it to compare with.'
          : `Too few to tell: ${s.before} before, ${s.after} after (each side needs ${MIN_COUNT}).`,
      ...counted,
      change: null,
      ready_on: ready,
    };
  }
  const gated = p.measure === 'google' || p.measure === 'ai';
  if (gated && read && (read.at === null || read.at >= Date.parse(`${ready}T00:00:00Z`))) {
    const who = p.measure === 'google' ? 'Google did not' : 'No AI';
    return {
      grade: 'cant_tell',
      why: `${who} read the new ${p.page} in these days, so ${p.measure === 'google' ? 'search' : 'AI answers'} could not reflect it.`,
      ...counted,
      change: null,
      ready_on: ready,
    };
  }
  const ch = (s.after - s.before) / Math.max(s.before, 1);
  const r = Math.round(ch * 1000) / 1000;
  const sign = p.direction === 'up' ? 1 : -1;
  const said = `you said ${p.direction} at least ${p.size}%`;
  const enough = sign * ch >= p.size / 100;
  const normal = cp.normal ?? { expected: 0, band: 0.25, pairs: 0 };
  const beyond = sign * (ch - normal.expected) > normal.band;
  if (enough && beyond)
    return { grade: 'right', why: `It ${moved(ch)}; ${said}.`, ...counted, change: r, ready_on: ready };
  if (enough)
    return {
      grade: 'cant_tell',
      why: `It ${moved(ch)}, as said, but this site's visits often move that much on their own.`,
      ...counted,
      change: r,
      ready_on: ready,
    };
  return { grade: 'wrong', why: `It ${moved(ch)}; ${said}.`, ...counted, change: r, ready_on: ready };
}

/**
 * Visits that opened one page in a checkpoint's two windows, by the site's own dates (the windows results.ts
 * uses).
 */
export async function pageVisits(
  site: Site,
  page: string,
  day: string,
  days: number,
): Promise<{ before: number; after: number }> {
  const tz = site.timezone || 'UTC';
  const b0 = addDays(day, -days);
  const a0 = addDays(day, 1);
  const a1 = addDays(a0, days);
  // A day of room either side in UTC; the site's own date decides which window a visit is in.
  const from = Date.parse(`${b0}T00:00:00Z`) - DAY;
  const to = Date.parse(`${a1}T00:00:00Z`) + DAY;
  const rows = await query<{ visits_before: number | string; visits_after: number | string }>(
    `SELECT uniqIf(session_id, d >= toDate({b0:String}) AND d < toDate({day:String})) AS visits_before,
            uniqIf(session_id, d >= toDate({a0:String}) AND d < toDate({a1:String})) AS visits_after
     FROM (SELECT session_id, toDate(ts, {tz:String}) AS d FROM ${EVENTS}
           WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND ${OPENED_PAGE} AND path = {page:String})`,
    { site: site.id, tz, page, b0, day, a0, a1, from: chTime(from), to: chTime(to) },
  );
  return { before: Number(rows[0]?.visits_before ?? 0), after: Number(rows[0]?.visits_after ?? 0) };
}

/**
 * The prediction in words: "Visits from Google up at least 10% in 28 days", "Visits to /pricing up at least
 * 20% in 7 days".
 */
export const predictionWords = (p: PredictionInput) =>
  `${p.measure === 'page_visits' ? `Visits to ${p.page}` : MEASURE_WORDS[p.measure]} ${p.direction} at least ${p.size}% in ${p.days} days`;
