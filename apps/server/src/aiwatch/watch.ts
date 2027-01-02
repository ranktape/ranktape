import { createHash } from 'node:crypto';
import { db, findSite, type Site } from '../db/app';
import { publish } from '../live/live';
import { tell } from '../lib/fellback';
import { defineJob, enqueue } from '../ops/queue';
import { onItsOwn, SpendCapped } from '../spend/spend';
import {
  AI_ENGINES,
  boughtPaused,
  dataforseoOn,
  getAiTask,
  moneyShort,
  PRICE,
  postAiTask,
  type AiEngine,
  type AiTaskAnswer,
} from '../suppliers/dataforseo';
import { whoIs } from '../grow/traffic';
import { ownerOf, questionsOf, roomOf } from '../spend/room';
import { ENGINE_LABEL } from './answers';
import { readAnswer, squashName } from './read';
import { placeOf } from '../atlas/atlas';

const DAY = 86_400_000;
/** Where the questions are asked: the United States in English, until a site can choose (DataForSEO's codes). */
const LOCATION = 2840;
const LANGUAGE = 'en';
/** Each AI is asked once a week, the three on days of their own. */
const WEEK = 7;
/**
 * An answer counts until the same AI has answered again, and no longer than this many days: one missed week
 * is no hole.
 */
const HOLDS = 15;

export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** One question as a sentence: spaces tidied, at most 300 characters. */
function cleanQuestion(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
}

export const questionId = (engine: AiEngine, question: string, location = LOCATION, language = LANGUAGE) =>
  createHash('sha256')
    .update(`${engine}|${location}|${language}|${cleanQuestion(question).toLowerCase()}`)
    .digest('hex')
    .slice(0, 32);

interface QuestionRow {
  id: string;
  engine: AiEngine;
  question: string;
  location: number;
  language: string;
  every_days: number;
  next_at: number;
  last_at: number | null;
}

const questionRow = (id: string) =>
  db.get<QuestionRow>(
    'SELECT id, engine, question, location, language, every_days, next_at, last_at FROM ai_questions WHERE id = ?',
    id,
  );

// what a site watches

/** Start or stop watching one question, asked of every AI. Returns how many questions the site watches now. */
export async function watchQuestion(
  site: Site,
  raw: string,
  on: boolean,
  now = Date.now(),
): Promise<{ watching: number }> {
  const question = cleanQuestion(raw);
  if (question.length < 8)
    throw new Error('Write the question a buyer would ask, like "What is the best clipboard manager for Mac?"');
  const ids = AI_ENGINES.map((e) => questionId(e, question));
  if (!on) {
    await db.run('DELETE FROM ai_watch WHERE site_id = ? AND question_id = ANY(?::text[])', site.id, ids);
  } else {
    const [have, { plan }] = await Promise.all([questionsOf(ownerOf(site)), roomOf(site.team_id, now)]);
    if (!have.includes(question.toLowerCase()) && have.length >= plan.questions) {
      throw new Error(
        `This server follows ${plan.questions} questions for all websites together. Stop watching one first, or set AI_QUESTIONS higher.`,
      );
    }
    await db.insertMany(
      'ai_questions',
      ['id', 'engine', 'question', 'location', 'language', 'every_days', 'next_at', 'created_at'],
      AI_ENGINES.map((e, i) => [ids[i], e, question, LOCATION, LANGUAGE, WEEK, now, now]),
      '(id) DO NOTHING',
    );
    await db.insertMany(
      'ai_watch',
      ['site_id', 'question_id', 'added_at'],
      ids.map((id) => [site.id, id, now]),
      '(site_id, question_id) DO NOTHING',
    );
    // Someone else already watches it: their newest answers are this site's first readings, at no cost.
    await readLatestFor(site, ids);
  }
  publish(site.id, 'grow', { type: 'traffic' });
  return { watching: (await watchedQuestions(site.id)).length };
}

async function watchedQuestions(siteId: string): Promise<string[]> {
  const rows = await db.all<{ question: string }>(
    'SELECT DISTINCT q.question FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id WHERE w.site_id = ?',
    siteId,
  );
  return rows.map((r) => r.question);
}

// asking

async function buyersOf(
  ids: string[],
  now: number,
): Promise<Map<string, { site: string; pays: boolean; free: boolean }>> {
  const rows = await db.all<{ id: string; q: string; site_id: string; team_id: string | null }>(
    `SELECT w.question_id AS id, lower(q.question) AS q, w.site_id, s.team_id FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id JOIN sites s ON s.id = w.site_id
      WHERE s.deleted_at IS NULL AND w.question_id = ANY(?::text[]) ORDER BY w.added_at, w.site_id`,
    ids,
  );
  const owners = new Map<string, Promise<{ pays: boolean; free: boolean; asked: Set<string> }>>();
  const carried = (r: (typeof rows)[number]) => {
    const key = r.team_id ?? `site:${r.site_id}`;
    let o = owners.get(key);
    if (!o) {
      o = (async () => {
        const room = await roomOf(r.team_id, now);
        return {
          pays: true,
          free: false,
          asked: new Set(
            (await questionsOf(ownerOf({ id: r.site_id, team_id: r.team_id }))).slice(0, room.plan.questions),
          ),
        };
      })();
      owners.set(key, o);
    }
    return o;
  };
  const out = new Map<string, { site: string; pays: boolean; free: boolean }>();
  for (const r of rows) {
    if (out.get(r.id)?.pays) continue;
    const o = await carried(r);
    if (o.asked.has(r.q) && (o.pays || !out.has(r.id))) out.set(r.id, { site: r.site_id, pays: o.pays, free: o.free });
  }
  return out;
}

/**
 * Send the questions that are due to the queue: each asked once a day at most (the job's name has the day in
 * it). Returns how many were sent. Nothing happens while bought data is off.
 */
export async function planAsks(now = Date.now()): Promise<number> {
  if (!dataforseoOn()) return 0;
  // Nothing left to buy with: nothing is sent, so the log says it once here and not once per question.
  const paused = await boughtPaused({ fresh: true });
  if (paused) {
    console.warn(`[ai watch] ${paused} Questions wait.`);
    return 0;
  }
  const due = await db.all<{ id: string }>(
    'SELECT q.id FROM ai_questions q WHERE q.next_at <= ? AND EXISTS (SELECT 1 FROM ai_watch w WHERE w.question_id = q.id) ORDER BY q.next_at LIMIT 500',
    now,
  );
  const day = dayOf(now);
  const buyers = await buyersOf(
    due.map((d) => d.id),
    now,
  );
  let sent = 0;
  for (const { id } of due) {
    const buyer = buyers.get(id);
    if (
      buyer &&
      (await enqueue('ai-ask', { id: `ai:${id}:${day}`, payload: { qid: id, day, site: buyer.site } }, now)).added
    )
      sent++;
    // Not asked again before tomorrow; the answer, when it comes, sets the real next time.
    await db.run('UPDATE ai_questions SET next_at = ? WHERE id = ?', now + DAY - 3_600_000, id);
  }
  return sent;
}

async function ask(qid: string, day: string, site: string | null): Promise<void> {
  const q = await questionRow(qid);
  if (!q) return;
  if (await db.get('SELECT 1 AS x FROM ai_answers WHERE question_id = ? AND day = ?', qid, day)) return;
  let task: string;
  try {
    task = (await postAiTask(q.engine, { question: q.question, location: q.location, language: q.language, day }, site))
      .value;
  } catch (e) {
    if (e instanceof SpendCapped) {
      // A cap is hit: wait until it opens, never buy past it. Counted questions keep their place in line.
      await db.run('UPDATE ai_questions SET next_at = ? WHERE id = ?', e.opensAt, qid);
      // spend.ts has already said a balance stop in the log; a cap is said here.
      if (e.cap !== 'balance')
        console.warn(`[ai watch] waiting for the ${e.cap} cap to open: ${q.engine} "${q.question.slice(0, 60)}"`);
      return;
    }
    throw e;
  }
  // The answer is usually ready within minutes on the slow queue; the fetch waits longer each try
  // (ops/queue.ts).
  await enqueue('ai-get', {
    id: `aiget:${qid}:${day}`,
    payload: { qid, day, task },
    runAt: Date.now() + 90_000,
    maxTries: 9,
  });
}

async function fetchAnswer(qid: string, day: string, task: string): Promise<void> {
  const q = await questionRow(qid);
  if (!q) return;
  const answer = await getAiTask(q.engine, task);
  await saveAnswer(q, day, answer);
}

/**
 * How often one AI is asked one question, in days: every week, or every second one while under $5 is left to
 * spend on it.
 */
export const askEvery = (short: boolean): number => (short ? 2 * WEEK : WEEK);
/**
 * The next day that is this AI's turn at this question. The days are counted from 1970 and each AI has its
 * own one of the week, so the three never end up on the same day, whatever went wrong in between. The first
 * time all three are asked at once: their own days begin three to nine days later.
 */
export function nextAsk(q: Pick<QuestionRow, 'engine' | 'question'>, every: number, now: number): number {
  const first = parseInt(
    createHash('sha256').update(cleanQuestion(q.question).toLowerCase()).digest('hex').slice(0, 6),
    16,
  );
  const today = Math.floor(now / DAY);
  let days = every - WEEK + 3;
  while ((today + days + first + 2 * AI_ENGINES.indexOf(q.engine)) % WEEK) days++;
  return now + days * DAY - 3_600_000;
}

/** Keep an answer, set the question's next time, and read the answer for every site that watches it. */
export async function saveAnswer(q: QuestionRow, day: string, answer: AiTaskAnswer, now = Date.now()): Promise<number> {
  await db.run(
    'INSERT INTO ai_answers (question_id, day, markdown, sources, brands, model, searches, retrieved, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (question_id, day) DO NOTHING',
    q.id,
    day,
    answer.markdown,
    JSON.stringify(answer.sources),
    JSON.stringify(answer.brands),
    answer.model,
    answer.searches ? JSON.stringify(answer.searches) : null,
    answer.retrieved ? JSON.stringify(answer.retrieved) : null,
    now,
  );
  const every = askEvery(await moneyShort((await buyersOf([q.id], now)).get(q.id)));
  await db.run(
    'UPDATE ai_questions SET every_days = ?, last_at = ?, next_at = ? WHERE id = ?',
    every,
    now,
    nextAsk(q, every, now),
    q.id,
  );
  const watchers = await db.all<{ site_id: string }>('SELECT site_id FROM ai_watch WHERE question_id = ?', q.id);
  let read = 0;
  for (const { site_id } of watchers) {
    const site = await findSite(site_id);
    if (!site) continue;
    await readFor(site, q.id, day, answer, now);
    read++;
  }
  return read;
}

async function readFor(site: Site, qid: string, day: string, answer: AiTaskAnswer, now: number): Promise<void> {
  const who = await whoIs(site);
  const r = readAnswer(answer, { names: who.names, domain: site.domain, rivals: who.rivals });
  const place = placeOf(answer, site.domain);
  await db.run(
    `INSERT INTO ai_readings (site_id, question_id, day, named, recommended, position, others, sources, found, picked, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, question_id, day) DO UPDATE SET named = excluded.named, recommended = excluded.recommended, position = excluded.position, others = excluded.others, sources = excluded.sources, found = excluded.found, picked = excluded.picked, at = excluded.at`,
    site.id,
    qid,
    day,
    r.named,
    r.recommended,
    r.position,
    JSON.stringify(r.others),
    JSON.stringify(r.sources),
    place.found,
    place.picked,
    now,
  );
  publish(site.id, 'grow', { type: 'traffic' });
}

interface KeptAnswer {
  day: string;
  markdown: string;
  sources: string;
  brands: string;
  model: string;
  searches: string | null;
  retrieved: string | null;
  at: number;
}
/** An answer as we kept it, back as it came. */
function kept(a: KeptAnswer): AiTaskAnswer {
  const parse = <T>(t: string, empty: T): T => {
    try {
      return JSON.parse(t) as T;
    } catch {
      return empty;
    }
  };
  const answer: AiTaskAnswer = {
    markdown: a.markdown,
    sources: parse(a.sources, []),
    brands: parse(a.brands, []),
    model: a.model,
  };
  if (a.searches !== null) answer.searches = parse(a.searches, []);
  if (a.retrieved !== null) answer.retrieved = parse(a.retrieved, []);
  return answer;
}

/** The newest answer to each of these questions, read for a site that just started watching. */
async function readLatestFor(site: Site, ids: string[]): Promise<void> {
  for (const id of ids) {
    const a = await db.get<KeptAnswer>(
      'SELECT day, markdown, sources, brands, model, searches, retrieved, at FROM ai_answers WHERE question_id = ? ORDER BY day DESC LIMIT 1',
      id,
    );
    if (a) await readFor(site, id, a.day, kept(a), Number(a.at));
  }
}

/**
 * An owner can name their product after answers were already read, and then their own name stands among the
 * rivals. Those answers are read again from the text we kept: nothing is asked, nothing is bought.
 */
async function readAgainAsYou(site: Site, names: string[]): Promise<void> {
  const mine = new Set(names.map(squashName).filter((n) => n.length > 1));
  if (!mine.size) return;
  const like = names.filter((n) => n.trim().length > 1).map((n) => `%${n.trim().replace(/[\\%_]/g, '\\$&')}%`);
  const rows = await db.all<KeptAnswer & { question_id: string; others: string }>(
    `SELECT r.question_id, r.others, a.day, a.markdown, a.sources, a.brands, a.model, a.searches, a.retrieved, a.at
     FROM ai_readings r JOIN ai_answers a ON a.question_id = r.question_id AND a.day = r.day
     WHERE r.site_id = ? AND r.others ILIKE ANY(?::text[]) LIMIT 500`,
    site.id,
    like,
  );
  for (const r of rows) {
    const others = kept({ ...r, brands: r.others }).brands;
    if (others.some((o) => mine.has(squashName(o)))) await readFor(site, r.question_id, r.day, kept(r), Number(r.at));
  }
}

defineJob<{ qid: string; day: string; site?: string }>('ai-ask', {
  run: (job) => onItsOwn(() => ask(job.payload.qid, job.payload.day, job.payload.site ?? null)),
  concurrency: 4,
  leaseMs: 60_000,
  maxTries: 3,
  timeoutMs: 90_000,
});
defineJob<{ qid: string; day: string; task: string }>('ai-get', {
  run: (job) => fetchAnswer(job.payload.qid, job.payload.day, job.payload.task),
  concurrency: 4,
  leaseMs: 60_000,
  maxTries: 9,
  timeoutMs: 90_000,
});

/** Every 10 minutes, send what's due. Returns the stop. */
export function startAiWatch(): () => void {
  const run = () => void planAsks().catch((e) => console.error('[ai watch] plan', (e as Error).message));
  const first = setTimeout(run, 30_000);
  const timer = setInterval(run, 10 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/** Answers are kept 120 days (the readings, 13 months); questions nobody watches go after 30 days. */
export async function purgeAiWatch(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM ai_answers WHERE at < ?', now - 120 * DAY);
  await db.run('DELETE FROM ai_readings WHERE at < ?', now - 400 * DAY);
  await db.run(
    'DELETE FROM ai_questions q WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM ai_watch w WHERE w.question_id = q.id)',
    now - 30 * DAY,
  );
}

// the shelf

export interface AiShelf {
  /** bought data is connected, so the watch asks */
  on: boolean;
  max: number;
  used: number;
  watching: Array<{
    question: string;
    waits: boolean;
    engines: Array<{ engine: AiEngine; label: string; everyDays: number; lastAt: number | null }>;
  }>;
  /** the products on the chart: you first, then the most named */
  names: Array<{ name: string; you: boolean }>;
  /**
   * One per day since the first answer, oldest first: how many answers stood that day (each AI's newest to
   * each question), and how many of them named each product in `names`
   */
  days: Array<{ date: string; asked: number; counts: number[] }>;
  /** the most a day of asking costs, if no other website shares these questions */
  mostPerDayUsd: number;
}

/**
 * The answers read for a site from this day on, the oldest first, with the products each one named by their
 * squashed name.
 */
async function readingsFrom(site: Site, day: string) {
  const answered = await db.all<{ question_id: string; day: string; named: boolean | number; others: string }>(
    'SELECT question_id, day, named, others FROM ai_readings WHERE site_id = ? AND day >= ? ORDER BY day',
    site.id,
    day,
  );
  return answered.map((r) => {
    let others: string[] = [];
    try {
      others = JSON.parse(r.others) as string[];
    } catch (e) {
      tell('[aiwatch] reading the names an AI gave', site.domain, e);
    }
    // Written in two ways in one answer, it is one product: the first way is shown, in the place it was first
    // named.
    const names = new Map<string, string>();
    for (const x of others) if (!names.has(squashName(x))) names.set(squashName(x), x);
    return { ...r, names };
  });
}

/**
 * What each AI opened for this site's watched questions in the last four weeks, answer by answer
 * (grow/moves.ts).
 */
export async function pagesRead(site: Site, now = Date.now()): Promise<Array<{ question: string; sources: string[] }>> {
  const rows = await db.all<{ question: string; sources: string }>(
    'SELECT q.question, r.sources FROM ai_readings r JOIN ai_questions q ON q.id = r.question_id WHERE r.site_id = ? AND r.day >= ? ORDER BY r.day DESC LIMIT 2000',
    site.id,
    dayOf(now - 28 * DAY),
  );
  return rows.flatMap((r) => {
    try {
      return [{ question: r.question, sources: JSON.parse(r.sources) as string[] }];
    } catch (e) {
      tell('[aiwatch] reading the pages an AI opened', site.domain, e);
      return [];
    }
  });
}

/** Who was named how often in these days: every answer once, whatever day it is still shown on. */
export async function namedBetween(
  site: Site,
  from: string,
  to: string,
): Promise<{ asked: number; names: Array<{ name: string; you: boolean; times: number }> }> {
  const who = await whoIs(site);
  await readAgainAsYou(site, who.names);
  const rows = (await readingsFrom(site, from)).filter((r) => r.day <= to);
  const others = new Map<string, { name: string; times: number }>();
  for (const r of rows)
    for (const [key, name] of r.names)
      others.set(key, { name: others.get(key)?.name ?? name, times: (others.get(key)?.times ?? 0) + 1 });
  const top = [...others.values()].sort((a, b) => b.times - a.times).slice(0, 4);
  return {
    asked: rows.length,
    names: [
      { name: who.brand, you: true, times: rows.filter((r) => r.named).length },
      ...top.map((o) => ({ ...o, you: false })),
    ],
  };
}

/** Who the AIs named, day by day, for this site's watched questions. You're always on it, even at zero. */
export async function aiShelf(site: Site, now = Date.now(), days = 28): Promise<AiShelf> {
  const rows = await db.all<{ question: string; engine: AiEngine; every_days: number; last_at: number | null }>(
    'SELECT q.question, q.engine, q.every_days, q.last_at FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id WHERE w.site_id = ? ORDER BY w.added_at, q.engine',
    site.id,
  );
  const [mine, room] = await Promise.all([questionsOf(ownerOf(site)), roomOf(site.team_id, now)]);
  const asked = new Set(mine.slice(0, room.plan.questions));
  const byQuestion = new Map<string, AiShelf['watching'][number]>();
  for (const r of rows) {
    const q = byQuestion.get(r.question) ?? {
      question: r.question,
      waits: !asked.has(r.question.toLowerCase()),
      engines: [],
    };
    q.engines.push({
      engine: r.engine,
      label: ENGINE_LABEL[r.engine],
      everyDays: Number(r.every_days),
      lastAt: r.last_at === null ? null : Number(r.last_at),
    });
    byQuestion.set(r.question, q);
  }
  const who = await whoIs(site);
  await readAgainAsYou(site, who.names);
  const readings = await readingsFrom(site, dayOf(now - (days - 1 + HOLDS) * DAY));
  const totals = new Map<string, { name: string; n: number }>();
  const perDay = new Map<string, { asked: number; you: number; by: Map<string, number> }>();
  // Every day shows what was known that day: each AI's newest answer to each question, until it has answered
  // again.
  const stands = new Map<string, (typeof readings)[number]>();
  let next = 0;
  for (let i = days - 1; i >= 0; i--) {
    const date = dayOf(now - i * DAY);
    const oldest = dayOf(now - (i + HOLDS) * DAY);
    for (; next < readings.length && readings[next]!.day <= date; next++)
      stands.set(readings[next]!.question_id, readings[next]!);
    const d = { asked: 0, you: 0, by: new Map<string, number>() };
    for (const r of stands.values()) {
      if (r.day <= oldest) continue;
      d.asked++;
      if (r.named) d.you++;
      for (const [o, shown] of r.names) {
        d.by.set(o, (d.by.get(o) ?? 0) + 1);
        totals.set(o, { name: totals.get(o)?.name ?? shown, n: (totals.get(o)?.n ?? 0) + 1 });
      }
    }
    if (d.asked) perDay.set(date, d);
  }
  const top = [...totals.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 4);
  return {
    on: dataforseoOn(),
    max: room.plan.questions,
    used: mine.length,
    watching: [...byQuestion.values()],
    names: [{ name: who.brand, you: true }, ...top.map(([, t]) => ({ name: t.name, you: false }))],
    days: [...perDay.entries()].map(([date, d]) => ({
      date,
      asked: d.asked,
      counts: [d.you, ...top.map(([k]) => d.by.get(k) ?? 0)],
    })),
    mostPerDayUsd: Math.round((rows.length / WEEK) * PRICE.aiTask * 10_000) / 10_000,
  };
}
