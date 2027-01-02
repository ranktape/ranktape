import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '../spend/limits';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-aiwatch-'));

const { createSite, db, updateSite } = await import('../db/app');
const { setServerKey, removeServerKey } = await import('../ops/keys');
const { noteBalance, useFetch } = await import('../suppliers/dataforseo');
const { idle, jobOf, resetQueueForTests, tick } = await import('../ops/queue');
const w = await import('./watch');
const { watchedAnswers } = await import('./answers');

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (task: Record<string, unknown>) =>
  answer({ status_code: 20000, cost: task.cost ?? 0, tasks: [{ status_code: 20000, ...task }] });

const MARKDOWN = '1. **Maccy** – free.\n2. **Paste** — paid.\n3. **ClipFen**: native, no subscription.';

interface Seen {
  url: string;
  body: unknown;
}
let seen: Seen[] = [];
let ready = true;
let markdown = MARKDOWN;

function supplier() {
  useFetch(async (url, init) => {
    seen.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith('/task_post'))
      return answer({
        status_code: 20000,
        cost: 0.0012,
        tasks: [
          {
            id: `task-${seen.length}`,
            status_code: 20100,
            status_message: 'Task Created.',
            cost: 0.0012,
            result: null,
          },
        ],
      });
    if (url.includes('/task_get/advanced/')) {
      if (!ready)
        return answer({
          status_code: 20000,
          cost: 0,
          tasks: [{ id: 'x', status_code: 40602, status_message: 'Task In Queue.', cost: 0, result: null }],
        });
      if (url.includes('/serp/google/ai_mode/'))
        return ok({
          result: [
            {
              items: [
                {
                  type: 'ai_overview',
                  markdown,
                  items: [
                    {
                      type: 'ai_overview_element',
                      references: [
                        {
                          type: 'ai_overview_reference',
                          url: 'https://maccy.app/',
                          domain: 'maccy.app',
                          title: 'Maccy',
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        });
      return ok({
        result: [
          {
            markdown,
            model: 'gpt-x',
            sources: [{ url: 'https://clipfen.com/', domain: 'clipfen.com', title: 'ClipFen' }],
            brand_entities: [{ title: 'Maccy' }, { title: 'Paste' }, { title: 'ClipFen' }],
          },
        ],
      });
    }
    return answer({ status_code: 40400, status_message: 'Not Found.' }, 404);
  });
}

/** Run every due job of the queue, as the server would, with the clock at `at`. */
async function drain(at: number) {
  for (let i = 0; i < 10; i++) {
    if (!(await tick(at))) break;
    await idle();
  }
}

beforeEach(async () => {
  seen = [];
  ready = true;
  markdown = MARKDOWN;
  resetQueueForTests();
  for (const t of ['jobs', 'ai_questions', 'ai_watch', 'ai_answers', 'ai_readings', 'spend', 'bought_answers'])
    await db.run(`DELETE FROM ${t}`);
  // Other files in the same `bun test` process add these domains too, under other names and with their own
  // reports: this file starts each test from sites of its own.
  await db.run("DELETE FROM sites WHERE domain IN ('clipfen.com', 'maccy.app', 'paste.app')");
  await setServerKey('dataforseo_login', 'me@example.com');
  await setServerKey('dataforseo_password', 'an api password');
  supplier();
  // The account has money.
  noteBalance(100);
});
afterAll(async () => {
  useFetch(null);
  noteBalance(null);
  await removeServerKey('dataforseo_login');
  await removeServerKey('dataforseo_password');
});

describe('watching questions', () => {
  test('one question is asked of the three AIs; a site on its free days watches as many as the price list says; stopping removes all three', async () => {
    const site = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    expect(await w.watchQuestion(site, '  What is   the best clipboard manager for Mac? ', true)).toEqual({
      watching: 1,
    });
    const qs = await db.all<{ engine: string; question: string }>(
      'SELECT engine, question FROM ai_questions ORDER BY engine',
    );
    expect(qs).toEqual([
      { engine: 'ai_mode', question: 'What is the best clipboard manager for Mac?' },
      { engine: 'chatgpt', question: 'What is the best clipboard manager for Mac?' },
      { engine: 'gemini', question: 'What is the best clipboard manager for Mac?' },
    ]);
    const most = LIMITS.questions;
    const says = `This server follows ${most} questions`;
    for (let i = 2; i <= most; i++) await w.watchQuestion(site, `Which clipboard app number ${i} is best?`, true);
    expect(w.watchQuestion(site, 'One question too many for this site?', true)).rejects.toThrow(says);
    // The same question again is not a new one.
    expect(await w.watchQuestion(site, 'what is the best clipboard manager for mac?', true)).toEqual({
      watching: most,
    });
    expect(await w.watchQuestion(site, 'What is the best clipboard manager for Mac?', false)).toEqual({
      watching: most - 1,
    });
    expect(w.watchQuestion(site, 'short', true)).rejects.toThrow('the question a buyer would ask');
  });
});

describe('asking, the slow cheap way', () => {
  test('two sites, one question: bought once per AI, fetched when ready, read for each site', async () => {
    const a = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    const b = await createSite({ domain: 'maccy.app', name: 'Maccy' });
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    await w.watchQuestion(b, 'What is the best clipboard manager for Mac?', true);
    const now = Date.now();
    expect(await w.planAsks(now)).toBe(3);
    // Planned again the same day: nothing new.
    expect(await w.planAsks(now)).toBe(0);
    await drain(now);
    const posts = seen.filter((s) => s.url.endsWith('/task_post'));
    expect(posts.map((p) => p.url.replace('https://api.dataforseo.com/v3', '')).sort()).toEqual([
      '/ai_optimization/chat_gpt/llm_scraper/task_post',
      '/ai_optimization/gemini/llm_scraper/task_post',
      '/serp/google/ai_mode/task_post',
    ]);
    expect(posts.find((p) => p.url.includes('chat_gpt'))!.body).toEqual([
      {
        keyword: 'What is the best clipboard manager for Mac?',
        location_code: 2840,
        language_code: 'en',
        force_web_search: true,
      },
    ]);
    // The answer waits its turn: not fetched before 90 seconds.
    expect(seen.some((s) => s.url.includes('task_get'))).toBe(false);

    // Not ready on the first look: tried again later, quietly.
    ready = false;
    await drain(now + 100_000);
    const get = (await db.get<{ id: string }>("SELECT id FROM jobs WHERE kind = 'ai-get' LIMIT 1"))!;
    expect((await jobOf(get.id))!.error).toBe('not ready yet (40602)');
    ready = true;
    await drain(now + 1_000_000);
    expect(Number((await db.get<{ n: number }>('SELECT count(*)::int AS n FROM ai_answers'))!.n)).toBe(3);

    const forA = await watchedAnswers(a.id);
    expect(forA.length).toBe(3);
    expect(forA.find((x) => x.engine.startsWith('ChatGPT'))).toMatchObject({
      engine: 'ChatGPT, asked by RankTape',
      named: true,
      position: 3,
      others: ['Maccy', 'Paste'],
      sources: ['https://clipfen.com/'],
    });
    const forB = await watchedAnswers(b.id);
    expect(forB.find((x) => x.engine.startsWith('Google AI Mode'))).toMatchObject({
      named: true,
      recommended: true,
      position: 1,
      others: ['Paste', 'ClipFen'],
      sources: ['https://maccy.app/'],
    });

    // The shelf: this site first, even when another is named more.
    const shelf = await w.aiShelf(a, now + 1_000_000);
    expect(shelf.on).toBe(true);
    expect(shelf.names.map((n) => [n.name, n.you])).toEqual([
      ['ClipFen', true],
      ['Maccy', false],
      ['Paste', false],
    ]);
    // The day it was asked, also when the answers came in after midnight.
    expect(shelf.days).toEqual([{ date: w.dayOf(now), asked: 3, counts: [3, 3, 3] }]);
    expect(shelf.watching).toEqual([
      { question: 'What is the best clipboard manager for Mac?', waits: false, engines: expect.any(Array) },
    ]);
    // Three answers a week, in dollars a day.
    expect(shelf.mostPerDayUsd).toBe(0.0005);
    // Three tasks bought, at their real price.
    expect(
      Number(
        (await db.get<{ n: number }>(
          "SELECT COALESCE(sum(micros), 0)::bigint AS n FROM spend WHERE status <> 'released'",
        ))!.n,
      ),
    ).toBe(3_600);
  });

  test('a name given after the answers were read is still yours: never a rival with your own name', async () => {
    const a = await createSite({ domain: 'maccy.app', name: 'Clipboard helper' });
    markdown = '1. **Paste** — paid.\n2. **ClipFen**: native, no subscription.';
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    const now = Date.now();
    await w.planAsks(now);
    await drain(now);
    await drain(now + 1_000_000);
    const later = now + 1_000_000;
    expect((await w.aiShelf(a, later)).names.filter((n) => n.name === 'ClipFen')).toEqual([
      { name: 'ClipFen', you: false },
    ]);
    const posts = seen.length;
    const named = await updateSite(a.id, { name: 'ClipFen' });
    const shelf = await w.aiShelf(named, later);
    expect(shelf.names.filter((n) => n.name === 'ClipFen')).toEqual([{ name: 'ClipFen', you: true }]);
    expect(shelf.days.map((d) => d.counts[0])).toEqual([3]);
    const read = await watchedAnswers(a.id);
    expect(read.every((x) => x.named && !x.others.includes('ClipFen'))).toBe(true);
    // Read again from the text we kept: nothing was asked or bought.
    expect(seen.length).toBe(posts);
  });

  test("a site that starts watching a question someone else watches sees today's answers at once, free", async () => {
    const a = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    const now = Date.now();
    await w.planAsks(now);
    await drain(now);
    await drain(now + 100_000);
    const posts = seen.length;
    const late = await createSite({ domain: 'paste.app', name: 'Paste' });
    await w.watchQuestion(late, 'What is the best clipboard manager for Mac?', true);
    expect(seen.length).toBe(posts);
    const got = await watchedAnswers(late.id);
    expect(got.length).toBe(3);
    expect(got.every((x) => x.named && x.position === 2)).toBe(true);
  });

  test('nothing is asked while bought data is off', async () => {
    const a = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    await removeServerKey('dataforseo_login');
    expect(await w.planAsks()).toBe(0);
    expect((await w.aiShelf(a)).on).toBe(false);
  });
});

describe('a small balance lasts', () => {
  test('with nothing left, no question is sent, and the log says so once', async () => {
    const a = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    noteBalance(0.01);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await w.planAsks(Date.now())).toBe(0);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('balance has run out')).length).toBe(1);
    } finally {
      warn.mockRestore();
    }
    expect(seen.filter((x) => x.url.endsWith('/task_post')).length).toBe(0);
  });
});

describe('once a week each', () => {
  test('after the first day each AI has its own day of the week at a question, and the questions don’t all have the same ones', () => {
    const DAY = 86_400_000;
    const engines = ['chatgpt', 'gemini', 'ai_mode'] as const;
    const t0 = Date.UTC(2026, 11, 26, 9);
    const weekdays = new Set<string>();
    for (const question of [
      'What is the best clipboard manager for Mac?',
      'Which invoice app is free?',
      'How do I make a quote?',
      'Best habit tracker for students?',
      'Who sells the best oat milk?',
    ]) {
      const own = engines.map((engine) => {
        // All three on the first day, then as `nextAsk` says, for nine weeks.
        const days: number[] = [];
        for (let at = t0; at < t0 + 63 * DAY; at = w.nextAsk({ engine, question }, w.askEvery(false), at) + 3_600_000)
          days.push(Math.floor((at - t0) / DAY));
        expect(days[0]).toBe(0);
        expect(days[1]).toBeGreaterThanOrEqual(3);
        expect(days[1]).toBeLessThanOrEqual(9);
        expect([...new Set(days.slice(2).map((d, i) => d - days[i + 1]!))]).toEqual([7]);
        // Never more often than the cost sheet counts: fourteen answers a month for the three of them.
        expect(days.filter((d) => d < 30).length).toBeLessThanOrEqual(5);
        return days[1]! % 7;
      });
      expect(new Set(own).size).toBe(3);
      weekdays.add(own.join());
    }
    expect(weekdays.size).toBeGreaterThan(1);
  });

  test('with little left to spend it is every second week, on the same day of the week', () => {
    const DAY = 86_400_000;
    const q = { engine: 'gemini' as const, question: 'Which invoice app is free?' };
    const seat = w.nextAsk(q, 7, Date.UTC(2026, 11, 26, 9)) + 3_600_000;
    expect((w.nextAsk(q, 14, seat) + 3_600_000 - seat) / DAY).toBe(14);
    expect((w.nextAsk(q, 7, seat) + 3_600_000 - seat) / DAY).toBe(7);
  });

  test('an answer stands until the same AI has answered again, and a report counts it once', async () => {
    const DAY = 86_400_000;
    const a = await createSite({ domain: 'clipfen.com', name: 'ClipFen' });
    await w.watchQuestion(a, 'What is the best clipboard manager for Mac?', true);
    const row = async (engine: string) =>
      (await db.get<Record<string, unknown>>(
        'SELECT id, engine, question, location, language, every_days, next_at, last_at FROM ai_questions WHERE engine = ?',
        engine,
      ))! as never;
    const says = (markdown: string) => ({ markdown, sources: [], brands: [], model: '' });
    const t = Date.UTC(2026, 11, 1, 12);
    for (const e of ['chatgpt', 'gemini', 'ai_mode'])
      await w.saveAnswer(await row(e), '2026-12-01', says('1. **Paste**\n2. **Maccy**'), t);
    await w.saveAnswer(await row('gemini'), '2026-12-02', says('1. **ClipFen**\n2. **Maccy**'), t + DAY);
    const shelf = await w.aiShelf(a, t + 2 * DAY);
    const share = (name: string) => shelf.days.map((d) => d.counts[shelf.names.findIndex((n) => n.name === name)]);
    // The third day nobody was asked: what is known is still the newest answer of each.
    expect(shelf.days.map((d) => [d.date, d.asked])).toEqual([
      ['2026-12-01', 3],
      ['2026-12-02', 3],
      ['2026-12-03', 3],
    ]);
    expect([share('ClipFen'), share('Maccy'), share('Paste')]).toEqual([
      [0, 1, 1],
      [3, 3, 3],
      [3, 2, 2],
    ]);
    // Four answers were given, however many days they are shown.
    expect(await w.namedBetween(a, '2026-12-01', '2026-12-03')).toEqual({
      asked: 4,
      names: [
        { name: 'ClipFen', you: true, times: 1 },
        { name: 'Maccy', you: false, times: 4 },
        { name: 'Paste', you: false, times: 3 },
      ],
    });
    // One missed week is no hole, and an answer that is over two weeks old says nothing about today.
    expect((await w.aiShelf(a, t + 9 * DAY)).days.at(-1)).toMatchObject({ date: '2026-12-10', asked: 3 });
    expect((await w.aiShelf(a, t + 16 * DAY)).days.at(-1)).toMatchObject({ date: '2026-12-16', asked: 1 });
  });
});
