import { randomUUID } from 'node:crypto';
import {
  asMarkdown,
  countUp,
  nameInAddress,
  pool,
  pour,
  readRewrite,
  readRound,
  roundsOf,
  TASTER,
  whyNot,
  type BlindPage,
  type BlindResult,
  type Fetcher,
  type Glass,
  type Reason,
} from '@ranktape/engine';
import { db, type Site } from '../db/app';
import { publish } from '../live/live';
import { limits } from '../lib/ratelimit';
import { engineFetcher } from '../grow/fetcher';
import { whoIs } from '../grow/traffic';
import { pathOn } from '../grow/writing';

const THIN = 60;
const MOST_OTHERS = 7;
/** In one conversation: enough to see a pattern, short enough to answer in one go. */
export const CHAT_ROUNDS = 5;
const OPEN_FOR = 24 * 3_600_000;
const KEEP = 60;
/**
 * A second test of the same question is run against the same pages' words, or before and after can't be
 * compared.
 */
const SAME_TABLE = 7 * 86_400_000;

export class BlindError extends Error {}

interface Page {
  url: string;
  yours: boolean;
}
interface OpenTest {
  pages: Page[];
  glasses: Glass[];
  orders: number[][];
  words: string | null;
}
interface Count {
  url: string;
  yours: boolean;
  parts: number[];
  line: string;
}
interface DoneTest {
  pages: Count[];
  glasses: Glass[] | null;
  words: string | null;
  why: Reason[];
}
interface Row {
  id: string;
  question: string;
  page: string;
  how: string;
  state: string;
  data: string;
  created_at: number;
  done_at: number | null;
}

export const blindReads: { fetcher: Fetcher } = { fetcher: engineFetcher };

const clean = (s: string, most: number): string => s.replace(/\s+/g, ' ').trim().slice(0, most);
const wordsIn = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

async function openPage(url: string): Promise<BlindPage | { url: string; why: string }> {
  const r = await blindReads.fetcher(url, { timeoutMs: 10_000, maxBytes: 3_000_000 });
  if (r.error || r.status >= 400 || !r.text) return { url, why: r.error ?? `answered ${r.status}` };
  if (!/html|markdown|text\/plain/i.test(r.headers.get('content-type') ?? 'text/html'))
    return { url, why: 'not a page' };
  const markdown = /^\s*</.test(r.text) ? asMarkdown(r.text, r.url || url) : r.text;
  return wordsIn(markdown) < THIN ? { url, why: 'no words on it before its scripts run' } : { url, markdown };
}

/** The pages real AI answers to this question pointed at, when the site watches it. */
async function citedFor(site: Site, question: string): Promise<string[]> {
  const rows = await db.all<{ sources: string }>(
    `SELECT a.sources FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id JOIN ai_answers a ON a.question_id = q.id
     WHERE w.site_id = ? AND lower(q.question) = lower(?) ORDER BY a.at DESC LIMIT 6`,
    site.id,
    question,
  );
  return rows.flatMap((r) =>
    (JSON.parse(r.sources) as Array<string | { url?: string }>).map((s) => (typeof s === 'string' ? s : (s.url ?? ''))),
  );
}

const siteName = (url: string): string => nameInAddress(url) || (URL.canParse(url) ? new URL(url).host : url);

interface BlindOpen {
  test: string;
  question: string;
  how_to_answer: string;
  rounds: Array<{ round: number; prompt: string }>;
  compared_with: number;
  not_read: string[];
  /** in the new words, but nowhere on the page */
  not_on_your_page?: string[];
}

/** Starts a test for a connected AI: opens the pages, takes the names off, deals the rounds. */
export async function openBlind(
  site: Site,
  ask: { page: string; question: string; against?: string[]; words?: string },
  now = Date.now(),
): Promise<BlindOpen> {
  const question = clean(ask.question, 300);
  if (question.length < 8)
    throw new BlindError(
      'Say the question the way a person would type it, like "how much does a wedding photographer cost".',
    );
  const path = pathOn(site, ask.page);
  if (!limits.blind.take(site.id))
    throw new BlindError(
      'That is a lot of blind tests in a short time. Try again in an hour, or run `ranktape blind` on your computer, which has no limit.',
    );
  const words = ask.words?.trim().slice(0, 6000) || null;
  const mine = await openPage(`https://${site.domain}${path}`);
  if ('why' in mine)
    throw new BlindError(
      `${site.domain}${path} could not be read: ${mine.why}.${mine.why.startsWith('no words') ? ' Most AI apps read a page the way it arrives, so they see it empty. That comes first.' : ''}`,
    );

  const before = words ? await lastOf(site, question, now - SAME_TABLE) : null;
  const who = await whoIs(site);
  let pages: Page[];
  let glasses: Glass[];
  let missed: string[] = [];
  const own: BlindPage = { url: mine.url, markdown: words ?? mine.markdown, yours: true, names: who.names };
  if (before?.glasses && !ask.against?.length) {
    // The same words of the same pages as last time, with yours changed.
    pages = before.pages.map((p) => ({ url: p.url, yours: p.yours }));
    const at = pages.findIndex((p) => p.yours);
    glasses = before.glasses.map((g) => (g.page === at ? { page: at, text: pour(question, [own])[0]!.text } : g));
  } else {
    const wanted = ask.against?.length ? ask.against : await citedFor(site, question);
    const seen = new Set([siteName(own.url)]);
    const urls = wanted
      .filter(
        (u) => /^https?:\/\//i.test(u) && URL.canParse(u) && !seen.has(siteName(u)) && Boolean(seen.add(siteName(u))),
      )
      .slice(0, 12);
    const opened = await pool(urls, 6, openPage);
    const others = opened.filter((p): p is BlindPage => !('why' in p)).slice(0, MOST_OTHERS);
    missed = opened.flatMap((p) => ('why' in p ? [`${p.url}: ${p.why}`] : []));
    if (others.length < 2) {
      throw new BlindError(
        `The test needs at least two other pages that answer this question, and ${others.length === 1 ? 'one' : 'none'} could be read.${missed.length ? ` Not read: ${missed.join('; ')}.` : ''} Search the web for the question and send three to eight result addresses in against.`,
      );
    }
    const all = [own, ...others];
    pages = all.map((p) => ({ url: p.url, yours: Boolean(p.yours) }));
    glasses = pour(question, all);
  }
  const id = randomUUID();
  const dealt = roundsOf(question, glasses, CHAT_ROUNDS, now % 1_000_003);
  await db.run(
    'DELETE FROM blind_tests WHERE site_id = ? AND state = ? AND created_at < ?',
    site.id,
    'open',
    now - OPEN_FOR,
  );
  await db.run(
    'INSERT INTO blind_tests (id, site_id, question, page, how, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    question,
    path,
    'chat',
    'open',
    JSON.stringify({ pages, glasses, orders: dealt.map((r) => r.order), words } satisfies OpenTest),
    now,
  );
  const strange = words ? readRewrite(words, mine.markdown).invented : [];
  return {
    test: id,
    question,
    how_to_answer: `${TASTER} Answer every round on its own, as if you had never seen the others, and don't guess whose notes are whose. Then call send_blind_answers with the ${CHAT_ROUNDS} answers in order.`,
    rounds: dealt.map((r, i) => ({ round: i + 1, prompt: r.prompt })),
    compared_with: pages.length - 1,
    not_read: missed,
    ...(strange.length ? { not_on_your_page: strange } : {}),
  };
}

/** The answers are in: now the letters get their names back. */
export async function closeBlind(site: Site, id: string, answers: string[], now = Date.now()): Promise<BlindView> {
  const row = await db.get<Row>(
    'SELECT * FROM blind_tests WHERE id = ? AND site_id = ? AND state = ? AND created_at > ?',
    id,
    site.id,
    'open',
    now - OPEN_FOR,
  );
  if (!row) throw new BlindError('That test is finished or older than a day. Start a new one with blind_test.');
  const open = JSON.parse(row.data) as OpenTest;
  const said = open.orders.map((order, i) => (answers[i] ? readRound(answers[i], order) : null));
  const read = said.filter(Boolean).length;
  if (read < 3)
    throw new BlindError(
      `Only ${read} of ${open.orders.length} answers say which notes they used. After each sentence put the letter of the note it came from, like [B], and send all ${open.orders.length} again.`,
    );
  const pages: BlindPage[] = open.pages.map((p) => ({ url: p.url, markdown: '', yours: p.yours }));
  const result = countUp(row.question, pages, open.glasses, said);
  await finish(row.id, result, { glasses: open.glasses, words: open.words }, now);
  publish(site.id, 'blind', { question: row.question });
  return (await blindTests(site)).find((t) => t.question.toLowerCase() === row.question.toLowerCase())!;
}

function reasonsIn(r: BlindResult, glasses: Glass[] | null): Reason[] {
  if (!glasses || !r.you || !r.best || r.you.share >= r.best.share) return [];
  const text = (page: number) => glasses.find((g) => g.page === page)?.text ?? '';
  return whyNot(r.question, text(r.you.page), text(r.best.page));
}

async function finish(
  id: string,
  r: BlindResult,
  kept: { glasses: Glass[] | null; words: string | null },
  now: number,
): Promise<void> {
  const counts: Count[] = [];
  for (const p of r.pages)
    counts[p.page] = {
      url: p.url,
      yours: p.yours,
      parts: p.parts.map((x) => Math.round(x * 1000) / 1000),
      line: p.line.slice(0, 400),
    };
  const done: DoneTest = { pages: counts, glasses: kept.glasses, words: kept.words, why: reasonsIn(r, kept.glasses) };
  await db.run(
    'UPDATE blind_tests SET state = ?, data = ?, done_at = ? WHERE id = ?',
    'done',
    JSON.stringify(done),
    now,
    id,
  );
}

/**
 * What `ranktape blind` counted on the owner's computer. Checked by us, never trusted: it is drawn on a
 * screen.
 */
export async function keepBlind(site: Site, raw: unknown, now = Date.now()): Promise<BlindView> {
  const b = (raw ?? {}) as { page?: unknown; question?: unknown; before?: unknown; after?: unknown; words?: unknown };
  const question = clean(String(b.question ?? ''), 300);
  if (question.length < 8) throw new BlindError('That result has no question.');
  const path = pathOn(site, String(b.page ?? ''));
  const read = (x: unknown): BlindResult | null => {
    const pages = (x as { pages?: unknown } | null)?.pages;
    if (!Array.isArray(pages) || pages.length < 2 || pages.length > 12) return null;
    const rounds = Array.isArray((pages[0] as Count | undefined)?.parts) ? (pages[0] as Count).parts.length : 0;
    // A map deals three rounds a question and keeps going when one is lost.
    if (rounds < 2 || rounds > 50) return null;
    const rows = pages.map((p: Partial<Count>, page) => {
      const parts = Array.isArray(p.parts) ? p.parts.map(Number) : [];
      if (parts.length !== rounds || parts.some((v) => !(v >= 0 && v <= 1))) return null;
      const url = String(p.url ?? '').slice(0, 500);
      return {
        page,
        url,
        yours: p.yours === true,
        parts,
        by: parts.map(Boolean),
        picked: parts.filter(Boolean).length,
        share: parts.reduce((a, v) => a + v, 0) / rounds,
        line: clean(String(p.line ?? ''), 400),
        lineIn: 0,
      };
    });
    if (rows.some((r) => !r) || rows.filter((r) => r!.yours).length !== 1) return null;
    const pagesRead = rows as BlindResult['pages'];
    const inOrder = [...pagesRead].sort((a, c) => c.picked - a.picked || c.share - a.share);
    return {
      question,
      rounds,
      pages: inOrder,
      you: inOrder.find((p) => p.yours) ?? null,
      best: inOrder.find((p) => !p.yours) ?? null,
    };
  };
  const before = read(b.before);
  const after = b.after ? read(b.after) : null;
  if (!before || (b.after && !after))
    throw new BlindError('That result could not be read. Update the command and run it again.');
  if (!limits.blindKeep.take(site.id))
    throw new BlindError('That is a lot of results in a short time. Try again in an hour.');
  for (const [r, words, at] of [
    [before, null, now - 1],
    ...(after ? [[after, clean(String(b.words ?? ''), 3000) || null, now] as const] : []),
  ] as Array<[BlindResult, string | null, number]>) {
    const id = randomUUID();
    await db.run(
      'INSERT INTO blind_tests (id, site_id, question, page, how, state, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      site.id,
      question,
      path,
      'cli',
      'open',
      '{}',
      at,
    );
    await finish(id, r, { glasses: null, words }, at);
  }
  publish(site.id, 'blind', { question });
  return (await blindTests(site)).find((t) => t.question.toLowerCase() === question.toLowerCase())!;
}

async function lastOf(site: Site, question: string, since: number): Promise<DoneTest | null> {
  const row = await db.get<Row>(
    'SELECT * FROM blind_tests WHERE site_id = ? AND lower(question) = lower(?) AND state = ? AND how = ? AND done_at > ? ORDER BY done_at DESC LIMIT 1',
    site.id,
    question,
    'done',
    'chat',
    since,
  );
  return row ? (JSON.parse(row.data) as DoneTest) : null;
}

// for the screen

interface BlindRow {
  url: string;
  yours: boolean;
  parts: number[];
  picked: number;
  share: number;
  line: string;
}
interface BlindRun {
  at: number;
  rounds: number;
  rows: BlindRow[];
  words: string | null;
}
export interface BlindView {
  question: string;
  page: string;
  how: 'chat' | 'cli';
  now: BlindRun;
  /** the first test of this question done the same way, when there is more than one */
  first: BlindRun | null;
  why: Array<{ says: string; fix: string }>;
}

/** Every question tested, the newest first: how it stands, and how it began. */
export async function blindTests(site: Site): Promise<BlindView[]> {
  const rows = await db.all<Row>(
    'SELECT * FROM blind_tests WHERE site_id = ? AND state = ? ORDER BY done_at DESC LIMIT ?',
    site.id,
    'done',
    KEEP,
  );
  const byQuestion = new Map<string, BlindView>();
  const run = (r: Row, d: DoneTest): BlindRun => ({
    at: Number(r.done_at),
    rounds: d.pages[0]?.parts.length ?? 0,
    words: d.words,
    rows: d.pages
      .map((p) => ({
        url: p.url,
        yours: p.yours,
        parts: p.parts,
        picked: p.parts.filter(Boolean).length,
        share: p.parts.reduce((a, v) => a + v, 0) / Math.max(1, p.parts.length),
        line: p.line,
      }))
      .sort((a, b) => b.picked - a.picked || b.share - a.share),
  });
  for (const r of rows) {
    const d = JSON.parse(r.data) as DoneTest;
    const key = r.question.toLowerCase();
    const had = byQuestion.get(key);
    if (!had)
      byQuestion.set(key, {
        question: r.question,
        page: r.page,
        how: r.how === 'cli' ? 'cli' : 'chat',
        now: run(r, d),
        first: null,
        why: d.why.map(({ says, fix }) => ({ says, fix })),
      });
    else if (had.how === r.how) had.first = run(r, d);
  }
  return [...byQuestion.values()];
}

/**
 * What a connected AI is told next, once it has a count. "Win" is what a person would call it: used in as
 * many rounds as any.
 */
export function nextAfter(t: BlindView): string {
  const you = t.now.rows.find((r) => r.yours)!;
  const most = Math.max(...t.now.rows.filter((r) => !r.yours).map((r) => r.picked));
  const before = t.first?.rows.find((r) => r.yours);
  const write =
    'Write 50 to 90 words that answer the question in the first sentence, with facts that are on the page or that the owner gives you now. Never make one up. Show it to the owner, then call blind_test again with the same page and question and the new text in words.';
  if (you.picked >= most)
    return before
      ? 'Your words win now. Put them on the page if they are not there yet, then test another question.'
      : 'Your words already win here. Test another question.';
  if (!before) return write;
  if (you.share > before.share)
    return `Better than the first time (${Math.round(before.share * 100)}% of the answers then, ${Math.round(you.share * 100)}% now), and others are still used more. Ask the owner for one fact readers want and the page lacks, add it, and test once more. If there is none, put these words on the page with the owner's yes.`;
  return 'No better than the first time, so keep the words the page had. Another try is worth it only with a fact the page does not have yet: ask the owner for one.';
}
