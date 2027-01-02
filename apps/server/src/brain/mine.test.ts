import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FoundLink, KeptDomain, NextLink, SiteWeek } from '@ranktape/shared';
import type { Report } from '@ranktape/engine';

const { createSite, db } = await import('../db/app');
const { ch } = await import('../db/clickhouse');
const { createApp } = await import('../app');
const { createApiKey, createTeam, createUser } = await import('../auth/accounts');
const { library, setItem } = await import('../grow/traffic');
const { aiTasks } = await import('../grow/traffic-routes');
const { saveTest } = await import('../grow/store');
const { answerWeek, finishWeek, resting, weekHere, weekKept, weekLines, weekView, workWeek } = await import('./mine');
const { readWithoutYou, updateBetween } = await import('./numbers');
const { sendWeek } = await import('../night/send');
type Kept = import('./mine').Kept;
type Site = import('../db/app').Site;

/** A real test of the demo website, without what it says about old pages and copies. */
const REPORT = {
  ...(JSON.parse(
    readFileSync(new URL('../../../../scripts/fixtures/grow/after.json', import.meta.url), 'utf8'),
  ) as Report),
  made: undefined,
  aged: undefined,
};
const DAY = 86_400_000;
const MIN = 60_000;
/** A Monday. */
const NOW = Date.parse('2026-12-28T09:00:00Z');
let n = 0;
const stamp = Date.now().toString(36);
async function owner() {
  const user = await createUser({
    email: `week${++n}-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Week', user.id);
  const site = await createSite({ domain: `week${n}-${stamp}.example`, teamId: team.id });
  return { user, team, site };
}
async function checked(site: Site, at: number, old: number, towns: string[] = [], opened: string[] = []) {
  const url = (p: string) => `https://${site.domain}${p}`;
  const groups = towns.length
    ? [
        {
          shared: 'Plumber in ___',
          same: 0.9,
          pages: towns.map((t) => ({ url: url(`/${t}`), title: `Plumber in ${t}`, swap: t })),
        },
      ]
    : [];
  const summary = {
    issues: [],
    made: { read: 60, thin: 0, copies: towns.length, verdict: towns.length ? 'look' : 'fine', groups },
    aged: {
      read: 60,
      pages: Array.from({ length: old }, (_, i) => ({
        url: url(`/prices-${i}`),
        title: `Prices 2024 ${i}`,
        why: 'year',
        says: '2024',
        where: 'title',
      })),
    },
  };
  const id = `a${++n}-${stamp}`;
  await db.run(
    "INSERT INTO audits (id, site_id, status, trigger, started_at, finished_at, pages_limit, summary) VALUES (?, ?, 'done', 'weekly', ?, ?, 500, ?)",
    id,
    site.id,
    at - MIN,
    at,
    JSON.stringify(summary),
  );
  for (const p of opened)
    await db.run('INSERT INTO audit_pages (audit_id, url, status) VALUES (?, ?, 200)', id, url(p));
}
const states = (w: SiteWeek) => Object.fromEntries(w.looks.map((l) => [l.id, l.state]));
/** What the domain watch keeps for a site (linkmap/watch.ts), with places it could be linked from. */
async function strong(site: Site, next: string[], found: FoundLink[] = []) {
  const standing = { place: 7_000_000, strength: 15, links: 4 };
  const to = next.map(
    (host, i): NextLink => ({
      host,
      place: 900 + i,
      rivals: ['Contoso'],
      then: { place: 900_000 + i * 100_000, strength: 27 },
    }),
  );
  const doc: KeptDomain = {
    v: 1,
    at: NOW,
    host: site.domain,
    map: 'cc-main-2026-oct-nov-dec',
    of: 126_000_000,
    base: { ...standing, score: 4e-9, from: [], rest: { part: 0, many: 0 } },
    now: { ...standing, from: [], rest: { part: 0, many: 0 } },
    found,
    past: [],
    move: null,
    rivals: [],
    next: to,
    sent: {},
  };
  await library.write(site.id, 'domain', doc);
}
const itemState = async (site: Site, id: string) =>
  (await library.read<Record<string, { state: string }>>(site.id, 'states', {}))[id]?.state ?? 'open';

// There is no ClickHouse here, so every question to it fails: what a week looks like on the worst day.
const quiet = console.error;
beforeEach(() => {
  console.error = () => {};
});
afterAll(() => {
  console.error = quiet;
});

describe("a site's week", () => {
  test("what couldn't be read says so and is never good, and the parts that could still give a job", async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    const w = await workWeek(site, NOW);
    expect(w).toMatchObject({ v: 1, week: '2026-W53', answer: null, results: [], before: [] });
    expect(w.looks.map((l) => l.id)).toEqual(['google', 'place', 'named', 'links', 'old', 'made', 'after', 'build']);
    // This server has no map of the web, and says that instead of "nobody links to you".
    expect(states(w)).toEqual({
      google: 'unread',
      place: 'unread',
      named: 'off',
      links: 'off',
      old: 'act',
      made: 'good',
      after: 'unread',
      build: 'unread',
    });
    expect(w.job).toMatchObject({ id: 'old:/prices-0', title: 'Bring 2 pages up to date' });
    for (const l of w.looks) expect([l.id, l.because.length > 0, l.asks.endsWith('?')]).toEqual([l.id, true, true]);
    // The home test runner has never read Google's status page: it says so instead of "quiet".
    expect(w.google).toMatchObject({ state: 'unknown', coming: null });
  });

  test('not for me gives the next one at once, and none left is an answer too', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 7, ['delhi', 'pune', 'agra']);
    const w = await workWeek(site, NOW);
    expect([w.job!.id, w.more]).toEqual(['old:/prices-0', true]);
    const w2 = await answerWeek(site, w.job!.id, 'no', NOW + MIN);
    const w3 = await answerWeek(site, w2.job!.id, 'no', NOW + 2 * MIN);
    expect([w2.job!.id, w3.job!.id].sort()).toEqual(['made:plumber in ___', 'old:/prices-5']);
    const none = await answerWeek(site, w3.job!.id, 'no', NOW + 3 * MIN);
    expect([none.job, none.more]).toEqual([null, false]);
    // Worked out again the same week, and the week after: a refused job stays away.
    expect((await workWeek(site, NOW + 4 * MIN)).job).toBeNull();
    expect((await workWeek(site, NOW + 7 * DAY)).job).toBeNull();
    // Eight weeks on it may be asked once more.
    expect((await workWeek(site, NOW + 57 * DAY)).job).not.toBeNull();
    await expect(answerWeek(site, 'old:/nothing', 'no', NOW)).rejects.toThrow("not this week's job");
  });

  test('done rests the job; the next Monday brings another and keeps the last one to look back on', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 7);
    const w = await workWeek(site, NOW);
    const done = await answerWeek(site, w.job!.id, 'done', NOW + DAY);
    expect(done).toMatchObject({ job: { id: 'old:/prices-0' }, answer: { what: 'done', at: NOW + DAY } });
    // The day it is looked at stands there at once: 28 days of clicks, and three more until Google's numbers
    // are final.
    expect(done.results).toMatchObject([
      { week: '2026-W53', verdict: 'early', says: 'Too early to say. We look on 29 January.' },
    ]);
    // The same week it stays done, however often it is worked out.
    expect((await workWeek(site, NOW + 2 * DAY)).answer).toMatchObject({ what: 'done' });
    const next = await workWeek(site, NOW + 7 * DAY);
    expect(next).toMatchObject({ week: '2027-W01', job: { id: 'old:/prices-5' }, answer: null });
    expect(next.before).toMatchObject([
      { week: '2026-W53', job: 'Bring 5 pages up to date', done: true, states: { old: 'act' } },
    ]);
    expect(next.results).toMatchObject([{ week: '2026-W53', verdict: 'early', done: '2026-12-29' }]);
    // A press taken back.
    await answerWeek(site, 'old:/prices-5', 'done', NOW + 7 * DAY);
    const back = await answerWeek(site, 'old:/prices-5', 'open', NOW + 7 * DAY);
    expect([back.answer, back.results.map((r) => r.week)]).toEqual([null, ['2026-W53']]);
  });

  test('a site that keeps ChatGPT search out hears that first, and the next test sees it let in', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    const tested = (at: number, saw: string[], over: object = {}) =>
      saveTest(
        site,
        {
          ...REPORT,
          id: `r${++n}-${stamp}`,
          host: site.domain,
          url: `https://${site.domain}/`,
          startedAt: new Date(at - MIN).toISOString(),
          finishedAt: new Date(at).toISOString(),
          checks: [
            {
              id: 'ai-robots',
              section: 'read' as const,
              status: saw.length ? ('fail' as const) : ('pass' as const),
              weight: 5,
              title: '',
              why: '',
              evidence: saw.map((t) => ({ saw: `${t}: not allowed on /` })),
            },
          ],
          ...over,
        },
        'cli',
        at,
      );
    // GPTBot reads for training, and ChatGPT-User only comes when somebody asks: neither decides, so neither
    // is named.
    await tested(NOW - DAY, ['OAI-SearchBot', 'GPTBot', 'ChatGPT-User']);
    const w = await workWeek(site, NOW);
    expect(w.job).toMatchObject({
      id: 'named:shut',
      title: 'Let ChatGPT search in',
      measure: { what: 'shut', of: 'OAI-SearchBot', was: 1 },
    });
    // Nothing to do with the test of a copy on somebody's own computer.
    await tested(NOW + MIN, [], { local: true });
    expect((await workWeek(site, NOW + 2 * MIN)).answer).toBeNull();
    await tested(NOW + 2 * DAY, []);
    expect(await workWeek(site, NOW + 2 * DAY + MIN)).toMatchObject({
      job: { id: 'named:shut' },
      answer: { what: 'done', seen: true },
    });
    // A day later the test after it is the answer to what came of it.
    await tested(NOW + 4 * DAY, []);
    expect((await workWeek(site, NOW + 4 * DAY + MIN)).results).toMatchObject([
      { verdict: 'better', says: 'They can read you now.' },
    ]);
  });

  test('left without an answer two weeks in a row, a job makes room for others, and comes back later', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 7);
    const ids: Array<string | undefined> = [];
    for (let week = 0; week < 7; week++) ids.push((await workWeek(site, NOW + week * 7 * DAY)).job?.id);
    // Two weeks each. By the fifth Monday the first one has rested its three weeks, just as the second one
    // goes to rest.
    expect(ids).toEqual([
      'old:/prices-0',
      'old:/prices-0',
      'old:/prices-5',
      'old:/prices-5',
      'old:/prices-0',
      'old:/prices-0',
      'old:/prices-5',
    ]);
  });

  test("what the owner's AI was given last week and is still the thing to do is still with it", async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    const w = await workWeek(site, NOW);
    await answerWeek(site, w.job!.id, 'ai', NOW + MIN);
    expect((await aiTasks(site)).tasks).toMatchObject([{ id: 'old:/prices-0', how: w.job!.how }]);
    expect((await workWeek(site, NOW + 7 * DAY)).answer).toEqual({ what: 'ai', at: NOW + MIN });
    expect(await finishWeek(site, 'old:/something-else')).toBe(false);
    expect(await finishWeek(site, 'old:/prices-0', NOW + 8 * DAY)).toBe(true);
    expect((await weekKept(site.id))!.answer).toMatchObject({ what: 'done' });
    expect((await aiTasks(site)).tasks).toEqual([]);
  });

  test('an answer pressed while the week is being worked out is not lost', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 7);
    const w = await workWeek(site, NOW);
    const busy = workWeek(site, NOW + 6 * 3_600_000);
    await answerWeek(site, w.job!.id, 'done', NOW + MIN);
    expect((await busy).answer).toMatchObject({ what: 'done' });
    expect((await weekKept(site.id))!.answer).toMatchObject({ what: 'done' });
  });

  test('a place to be linked from stands on other screens too: said on one, it is said on all', async () => {
    const { site } = await owner();
    await strong(site, ['lists.example', 'press.example', 'blog.example']);
    const w = await workWeek(site, NOW);
    expect(w.looks.find((l) => l.id === 'links')).toMatchObject({
      state: 'act',
      short: '#7,000,000',
      go: { view: 'grow', params: { tab: 'domain' } },
    });
    expect(w.job).toMatchObject({
      id: 'links:lists.example',
      title: 'Get a link from lists.example',
      win: 'It would bring you from #7,000,000 to about #900,000.',
    });
    // Here first, then there.
    await answerWeek(site, 'links:lists.example', 'ai', NOW);
    expect(await itemState(site, 'map:lists.example')).toBe('ai');
    await answerWeek(site, 'links:lists.example', 'open', NOW);
    expect(await itemState(site, 'map:lists.example')).toBe('open');
    // There first, then here: not for me brings the next one at once.
    await setItem(site, 'map:lists.example', 'skip');
    expect(await weekKept(site.id)).toMatchObject({ job: { id: 'links:press.example' }, answer: null });
    await setItem(site, 'map:blog.example', 'done');
    expect((await weekKept(site.id))!.job!.id).toBe('links:press.example');
    await setItem(site, 'map:press.example', 'done');
    expect(await weekKept(site.id)).toMatchObject({ job: { id: 'links:press.example' }, answer: { what: 'done' } });
  });

  test('a link that is there was won, whoever pressed what', async () => {
    const { site } = await owner();
    await strong(site, ['lists.example']);
    expect((await workWeek(site, NOW)).job).toMatchObject({ id: 'links:lists.example' });
    await strong(
      site,
      [],
      [
        {
          host: 'lists.example',
          url: 'https://lists.example/best',
          how: 'visit',
          state: 'there',
          at: NOW + DAY,
          looked: NOW + DAY,
          place: 900,
          share: 0,
        },
      ],
    );
    expect((await workWeek(site, NOW + 2 * DAY)).answer).toEqual({ what: 'done', at: NOW + 2 * DAY, seen: true });
    expect((await workWeek(site, NOW + 7 * DAY)).results).toMatchObject([
      { look: 'links', verdict: 'better', says: 'lists.example links to you.' },
    ]);
  });

  test('a tool that is there was built, whoever pressed what', async () => {
    const { site } = await owner();
    // A database of visits that answers, and holds nothing: Google was never connected.
    const empty = spyOn(ch, 'query').mockImplementation((async () => ({ json: async () => [] })) as never);
    try {
      await library.write(site.id, 'tracked', [{ keyword: 'late fee calculator', addedAt: NOW, history: [] }]);
      await library.write(site.id, 'metrics', [
        { keyword: 'late fee calculator', volume: 1900, difficulty: 9, cpc: null, trend: [], source: 'x', at: NOW },
      ]);
      const w = await workWeek(site, NOW);
      expect(states(w)).toMatchObject({ build: 'act' });
      expect(w.job).toMatchObject({
        id: 'build:calculator:fee late',
        look: 'build',
        title: 'Make one small tool: “late fee calculator”',
      });
      // The next check of its pages finds it.
      await checked(site, NOW + DAY, 0, [], ['/late-fee-calculator']);
      const after = await workWeek(site, NOW + 2 * DAY);
      expect(after.answer).toEqual({ what: 'done', at: NOW + 2 * DAY, seen: true });
      expect(after.looks.find((l) => l.id === 'build')).toMatchObject({
        state: 'good',
        says: 'Nothing new. /late-fee-calculator is what “late fee calculator” asks for.',
      });
      expect((await workWeek(site, NOW + 7 * DAY)).results).toMatchObject([
        { look: 'build', what: 'place', verdict: 'early' },
      ]);
    } finally {
      empty.mockRestore();
    }
  });

  test('opened again, the kept week is shown at once; a new week is worked out first', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    expect(await weekKept(site.id)).toBeNull();
    const w = await weekView(site, NOW);
    expect((await weekView(site, NOW + MIN)).at).toBe(w.at);
    expect((await weekView(site, NOW + 7 * DAY)).week).toBe('2027-W01');
  });

  test('copies that are gone from the next check were mended, whoever pressed what', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 0, ['delhi', 'pune', 'agra']);
    expect((await workWeek(site, NOW)).job).toMatchObject({ id: 'made:plumber in ___' });
    await checked(site, NOW + DAY, 0);
    expect((await workWeek(site, NOW + 2 * DAY)).answer).toEqual({ what: 'done', at: NOW + 2 * DAY, seen: true });
    expect((await workWeek(site, NOW + 7 * DAY)).results).toMatchObject([{ what: 'copies' }]);
  });
});

test('the week begins where the website is', () => {
  const sunday = Date.parse('2026-12-27T20:00:00Z');
  expect(weekHere({ timezone: 'Asia/Kolkata' }, sunday)).toBe('2026-W53');
  expect(weekHere({ timezone: 'America/New_York' }, sunday)).toBe('2026-W52');
});

test('a job rests only as long as it should', () => {
  const job = (id: string) => ({ id }) as never;
  const week = (over: object) => ({ week: 'x', at: NOW, states: {}, job: null, answer: null, passed: [], ...over });
  const k = (past: object[]): Kept => ({ now: null, past: past.map(week) as Kept['past'] });
  expect([
    ...resting(
      k([
        { job: job('a'), answer: { what: 'done', at: NOW - 55 * DAY } },
        { job: job('b'), answer: { what: 'done', at: NOW - 57 * DAY } },
      ]),
      NOW,
    ),
  ]).toEqual(['a']);
  expect([
    ...resting(
      k([
        {
          passed: [
            { id: 'a', title: '', at: NOW - DAY },
            { id: 'b', title: '', at: NOW - 60 * DAY },
          ],
        },
      ]),
      NOW,
    ),
  ]).toEqual(['a']);
  // Two weeks in a row, both without an answer. One week, or one that the AI has, is not that.
  expect([
    ...resting(
      k([
        { job: job('a'), at: NOW - 7 * DAY },
        { job: job('a'), at: NOW - 14 * DAY },
      ]),
      NOW,
    ),
  ]).toEqual(['a']);
  expect([
    ...resting(
      k([
        { job: job('a'), at: NOW - 7 * DAY },
        { job: job('b'), at: NOW - 14 * DAY },
      ]),
      NOW,
    ),
  ]).toEqual([]);
  expect([
    ...resting(
      k([
        { job: job('a'), at: NOW - 7 * DAY, answer: { what: 'ai', at: NOW } },
        { job: job('a'), at: NOW - 14 * DAY },
      ]),
      NOW,
    ),
  ]).toEqual([]);
  expect([
    ...resting(
      k([
        { job: job('a'), at: NOW - 22 * DAY },
        { job: job('a'), at: NOW - 29 * DAY },
      ]),
      NOW,
    ),
  ]).toEqual([]);
});

test("pages AI read: only from answers that left the site out, never a rival's own page or one nobody can be added to", () => {
  const a = (named: boolean, sources: string[], others = ['Contoso']) => ({
    question: 'best app',
    engine: 'ChatGPT',
    at: 1,
    named,
    others,
    sources,
  });
  const places = readWithoutYou(
    [
      a(false, [
        'https://www.lists.example/best?utm_source=chatgpt',
        'https://lists.example/best#top',
        'https://blog.contoso.example/us',
        'https://en.wikipedia.org/wiki/App',
        'https://docs.mine.example/x',
      ]),
      a(false, ['https://www.lists.example/best', 'https://news.example/apps']),
      a(true, ['https://news.example/apps', 'https://other.example/']),
      a(false, ['https://quiet.example/'], []),
    ],
    'mine.example',
    ['contoso.example'],
  );
  expect(places.map((p) => [p.url, p.host, p.answers])).toEqual([
    ['https://www.lists.example/best', 'lists.example', 2],
    ['https://lists.example/best', 'lists.example', 1],
    ['https://news.example/apps', 'news.example', 1],
  ]);
});

describe('who gets it, and how', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (key: string | null, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  test('over the web: the owner reads and answers, a reader only reads, a stranger and a shared page get nothing', async () => {
    const { site, user, team } = await owner();
    await checked(site, Date.now() - DAY, 2);
    const read = (await createApiKey(team.id, 'Reads only', 'read', user.id)).key;
    const write = (await createApiKey(team.id, 'Writes', 'write', user.id)).key;
    const path = `/api/sites/${site.domain}/week`;
    const w = (await (await call(read, 'GET', path)).json()) as SiteWeek;
    expect(w.job!.id).toBe('old:/prices-0');
    expect((await call(read, 'POST', `${path}/answer`, { id: w.job!.id, answer: 'done' })).status).toBe(403);
    expect((await call(null, 'GET', path)).status).toBe(401);
    await db.run('UPDATE sites SET share_token = ? WHERE id = ?', `share-${stamp}`, site.id);
    site.share_token = `share-${stamp}`;
    expect((await call(null, 'GET', `${path}?share=share-${stamp}`)).status).toBeGreaterThanOrEqual(400);
    expect((await call(write, 'POST', `${path}/answer`, { id: 'old:/else', answer: 'done' })).status).toBe(409);
    expect((await call(write, 'POST', `${path}/answer`, { id: w.job!.id, answer: 'maybe' })).status).toBe(400);
    expect(
      ((await (await call(write, 'POST', `${path}/answer`, { id: w.job!.id, answer: 'done' })).json()) as SiteWeek)
        .answer!.what,
    ).toBe('done');
  });

  test("the owner's AI reads the week, is told the job first, and says it is done", async () => {
    const { site, user, team } = await owner();
    await checked(site, Date.now() - DAY, 2);
    const key = (await createApiKey(team.id, 'AI', 'write', user.id)).key;
    const tool = async (name: string, args: object) => {
      const r = await app.request('/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: { site: site.domain, ...args } },
        }),
      });
      const text = await r.text();
      const line = text.startsWith('{')
        ? text
        : text
            .split('\n')
            .find((l) => l.startsWith('data: '))!
            .slice(6);
      const said = (JSON.parse(line) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
      return JSON.parse(said.content[0]!.text) as Record<string, unknown>;
    };
    const w = await tool('week', {});
    expect(w).toMatchObject({
      this_weeks_job: { id: 'old:/prices-0', handed_by_owner: false },
      google: { state: 'unknown' },
    });
    expect((w.questions as unknown[]).length).toBe(8);
    expect((w.this_weeks_job as { how: string }).how).toContain("don't deploy");
    await answerWeek(site, 'old:/prices-0', 'ai');
    expect(await tool('next', {})).toMatchObject({ id: 'old:/prices-0', this_weeks_job: true, handed_by_owner: true });
    expect(await tool('finish_growth_task', { id: 'old:/prices-0' })).toMatchObject({
      ok: true,
      next: expect.stringContaining("this week's job"),
    });
    expect(await tool('week', {})).toMatchObject({ this_weeks_job: null, done_this_week: 'Bring 2 pages up to date' });
  });

  test('the weekly mail says the job while it waits, and nothing once it is done', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    expect(await weekLines(site, NOW)).toEqual([
      '',
      "This week's job: Bring 2 pages up to date.",
      '/prices-0 still says 2024 in its title.',
      'It is ready for your AI: open Grow.',
    ]);
    await answerWeek(site, 'old:/prices-0', 'done', NOW);
    expect(await weekLines(site, NOW)).toEqual([]);
  });

  test('of two Google updates in between, the one that moves places more is named', async () => {
    expect(await updateBetween('2026-11-26', '2026-12-24')).toBe('December 2026 core update');
    expect(await updateBetween('2026-12-19', '2026-12-24')).toBeNull();
    // Only a spam update ran here.
    expect(await updateBetween('2026-09-01', '2026-10-30')).toMatch(/spam/);
  });

  test('worked out by itself in the night after Sunday, once, and not for a site on a computer', async () => {
    const { site } = await owner();
    expect(await sendWeek(site, '2026-12-26', NOW)).toBe(false);
    expect(await sendWeek(site, '2026-12-27', NOW)).toBe(true);
    expect(await sendWeek(site, '2026-12-27', NOW)).toBe(false);
    expect((await db.get<{ id: string }>("SELECT id FROM jobs WHERE kind = 'week' AND site_id = ?", site.id))!.id).toBe(
      `week:${site.id}:2026-12-28`,
    );
    expect(await sendWeek({ ...site, domain: 'shop.local' }, '2026-12-27', NOW)).toBe(false);
  });

  test('everything goes with the website when it is deleted', async () => {
    const { site } = await owner();
    await checked(site, NOW - DAY, 2);
    await workWeek(site, NOW);
    const { deleteSite } = await import('../db/app');
    const { purgeAppData } = await import('../sites/purge');
    await deleteSite(site.id);
    await purgeAppData(site.id);
    expect(await library.read<unknown>(site.id, 'week', null)).toBeNull();
  });
});
