import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-bought-'));

const { createSite, db, getSite, updateSite } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { setServerKey, removeServerKey } = await import('../ops/keys');
const { adsKeyword, FALSE_ENGINE, noteBalance, useFetch, VOLUME_SOURCE, SERP_ENGINE, PRICE } = await import(
  '../suppliers/dataforseo'
);
const { idle, jobOf, resetQueueForTests, tick } = await import('../ops/queue');
const { ch } = await import('../db/clickhouse');
const { SpendCapped } = await import('../spend/spend');
const { LIMITS } = await import('../spend/limits');
const usual = { ...LIMITS };
const t = await import('./traffic');
const b = await import('./bought');
const { buildPlan, IDEA_LOOKS, lookForIdeas } = await import('./build');

/**
 * Bought data for every site, from fixtures shaped like DataForSEO's docs. Nothing here reaches DataForSEO or
 * the web.
 */

const DAY = 86_400_000;
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const task = (cost: number, result: unknown[]) =>
  answer({ status_code: 20000, cost, tasks: [{ status_code: 20000, status_message: 'Ok.', cost, result }] });

/**
 * Keywords Google Ads has no number for, and keywords it refuses (any task holding one is refused, at no
 * cost).
 */
const NO_DATA = new Set(['clipboard manager history']);
const REFUSED = new Set(['refused keyword']);

let volumeTasks: string[][] = [];
/** What a question about this many keywords costs. */
const facts = (n: number) => PRICE.labsTask + n * PRICE.labsRow;

let places: string[] = [];
let serps: string[] = [];
let place = 3;
/** The sites on Google's next pages, one list for each look. Empty: the usual ten. */
let pages: string[][] = [];
/** A look bought the slow way, at the price of their list, and the search each task is for. */
const SLOW = 0.0006;
let tasks: string[] = [];
/** What Google shows for a search. */
const shown = (kw: string) => {
  const sites = pages.shift();
  if (sites)
    return {
      items: sites.map((domain, i) => ({
        type: 'organic',
        rank_group: i + 1,
        rank_absolute: i + 1,
        url: `https://${domain}/`,
        domain,
        title: domain,
      })),
    };
  const items = Array.from({ length: 10 }, (_, i) => ({
    type: 'organic',
    rank_group: i + 1,
    rank_absolute: i + 2,
    url: i + 1 === place ? `https://clip.example/${kw.replace(/\s+/g, '-')}` : `https://rival${i}.example/`,
    domain: i + 1 === place ? 'clip.example' : `rival${i}.example`,
    title: `Result ${i + 1}`,
  }));
  return {
    items: [{ type: 'people_also_ask', rank_group: 1, rank_absolute: 1, url: '', title: 'Questions' }, ...items],
  };
};
/** The looks bought the slow way are ready: the queue fetches them and keeps them. */
const fetched = async (at = Date.now()) => {
  while (await tick(at + 180_000)) await idle();
};

function supplier() {
  useFetch(async (url, init) => {
    const body = init.body ? (JSON.parse(String(init.body)) as Array<Record<string, unknown>>) : null;
    if (url.endsWith('/appendix/user_data')) return task(0, [{ money: { balance: 100 } }]);
    if (url.endsWith('/keywords_data/google_ads/search_volume/live')) {
      const words = body![0]!.keywords as string[];
      volumeTasks.push(words);
      if (words.some((w) => REFUSED.has(w)))
        return answer({
          status_code: 20000,
          cost: 0,
          tasks_error: 1,
          tasks: [{ status_code: 40501, status_message: 'Invalid Field: keywords.', cost: 0, result: null }],
        });
      return task(
        PRICE.volumeTask,
        words.map((w) =>
          NO_DATA.has(w)
            ? {
                keyword: w,
                location_code: null,
                language_code: null,
                search_volume: null,
                cpc: null,
                competition: null,
                monthly_searches: null,
              }
            : {
                keyword: w,
                location_code: 2840,
                language_code: 'en',
                search_volume: w.length * 10,
                cpc: 1.25,
                competition: 'LOW',
                monthly_searches: [
                  { year: 2026, month: 10, search_volume: 90 },
                  { year: 2026, month: 11, search_volume: 100 },
                ],
              },
        ),
      );
    }
    if (url.endsWith('/dataforseo_labs/google/keyword_overview/live')) {
      const words = body![0]!.keywords as string[];
      volumeTasks.push(words);
      places.push(`${body![0]!.location_code} ${body![0]!.language_code}`);
      if (words.some((w) => REFUSED.has(w)))
        return answer({
          status_code: 20000,
          cost: 0,
          tasks_error: 1,
          tasks: [{ status_code: 40501, status_message: 'Invalid Field: keywords.', cost: 0, result: null }],
        });
      const items = words
        .filter((w) => !NO_DATA.has(w))
        .map((w) => ({
          keyword: w,
          keyword_info: {
            search_volume: w.length * 10,
            cpc: 1.25,
            competition_level: 'LOW',
            monthly_searches: [{ year: 2026, month: 11, search_volume: w.length * 10 }],
          },
          keyword_properties: { keyword_difficulty: 12 },
          search_intent_info: { main_intent: 'commercial' },
        }));
      return task(PRICE.labsTask + words.length * PRICE.labsRow, [{ items_count: items.length, items }]);
    }
    if (url.endsWith('/serp/google/web_mode/live/advanced')) {
      const kw = String(body![0]!.keyword);
      serps.push(kw);
      return task(PRICE.serpPage, [shown(kw)]);
    }
    if (url.endsWith('/serp/google/web_mode/task_post')) {
      const kw = String(body![0]!.keyword);
      serps.push(kw);
      return answer({
        status_code: 20000,
        cost: SLOW,
        tasks: [
          {
            id: `task-${tasks.push(kw)}`,
            status_code: 20100,
            status_message: 'Task Created.',
            cost: SLOW,
            result: null,
          },
        ],
      });
    }
    const id = /\/serp\/google\/web_mode\/task_get\/advanced\/task-(\d+)$/.exec(url)?.[1];
    if (id) return task(0, [shown(tasks[Number(id) - 1]!)]);
    return answer({ status_code: 40400, status_message: 'Not Found.' }, 404);
  });
}

beforeEach(async () => {
  Object.assign(LIMITS, { searches: 15, keywords: 250 });
  places = [];
  volumeTasks = [];
  serps = [];
  tasks = [];
  place = 3;
  pages = [];
  resetQueueForTests();
  for (const x of ['jobs', 'spend', 'bought_answers', 'bought_wants']) await db.run(`DELETE FROM ${x}`);
  await db.run("DELETE FROM sites WHERE domain LIKE '%.example'");
  await setServerKey('dataforseo_login', 'me@example.com');
  await setServerKey('dataforseo_password', 'an api password');
  supplier();
  noteBalance(100);
});
afterAll(async () => {
  Object.assign(LIMITS, usual);
  useFetch(null);
  noteBalance(null);
  await removeServerKey('dataforseo_login');
  await removeServerKey('dataforseo_password');
});

const metrics = async (siteId: string) => {
  const row = await db.get<{ value: string }>(
    "SELECT value FROM grow_library WHERE site_id = ? AND doc = 'metrics'",
    siteId,
  );
  return new Map(
    (row ? (JSON.parse(row.value) as Array<Record<string, unknown>>) : []).map((m) => [String(m.keyword), m]),
  );
};
const spent = async () =>
  Number(
    (await db.get<{ n: number }>("SELECT COALESCE(sum(micros), 0)::bigint AS n FROM spend WHERE status <> 'released'"))!
      .n,
  ) / 1e6;
const lab = (siteId: string, phrases: string[]) =>
  db.run(
    "INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, 'lab', ?, ?) ON CONFLICT (site_id, doc) DO UPDATE SET value = excluded.value",
    siteId,
    JSON.stringify({
      clipboard: {
        seed: 'clipboard',
        at: 1,
        asked: 1,
        answered: 1,
        found: phrases.map((text, i) => ({ text, engines: ['google'], score: 10 - i })),
      },
    }),
    Date.now(),
  );

describe("Google Ads' rules for a keyword", () => {
  test('80 characters and 10 words at most, lowercase, and only what is surely allowed: nothing is changed into another search', () => {
    expect(adsKeyword('  Clipboard   Manager  ')).toBe('clipboard manager');
    expect(adsKeyword('café près de moi')).toBe('café près de moi');
    expect(adsKeyword("what's 1/2 of 3.5 - $10 #1 & co: a_b")).toBe("what's 1/2 of 3.5 - $10 #1 & co: a_b");
    expect(adsKeyword('a'.repeat(80))).toBe('a'.repeat(80));
    expect(adsKeyword('a'.repeat(81))).toBeNull();
    expect(adsKeyword('one two three four five six seven eight nine ten')).not.toBeNull();
    expect(adsKeyword('one two three four five six seven eight nine ten eleven')).toBeNull();
    // Their list of refused symbols, a 4-byte character, another script, and "+" (it comes back as a space).
    for (const bad of [
      'best crm!',
      'crm @ home',
      '100% free',
      'crm (free)',
      'a, b',
      'is it good?',
      'a = b',
      'x ~ y',
      'a|b',
      'clip 📋',
      '剪贴板',
      'c++ editor',
      '"quoted"',
      '...',
    ])
      expect([bad, adsKeyword(bad)]).toEqual([bad, null]);
  });
});

describe("Google Ads' numbers for every site's keywords", () => {
  test('two sites share one task; each gets its own numbers back with the source and month, in the store the lab reads', async () => {
    const a = await createSite({ domain: 'clip.example', name: 'Clip' });
    const c = await createSite({ domain: 'paste.example', name: 'Paste' });
    await t.trackKeywords(a, ['clipboard manager']);
    await lab(a.id, ['clipboard manager mac', 'clipboard manager history', 'clipboard (free)']);
    await lab(c.id, ['clipboard manager mac', 'paste app']);
    const now = Date.now();
    const ra = await b.siteRound(a, now);
    const rc = await b.siteRound(c, now);
    // Nothing bought for numbers yet: they wait to fill a task. The followed search was looked up on Google.
    expect([ra.waiting, rc.waiting, volumeTasks.length]).toEqual([3, 2, 0]);
    expect(serps).toEqual(['clipboard manager']);
    expect((await b.buyWaiting(now)).tasks).toBe(0);
    // A day later the oldest has waited long enough: one task holds every site's keywords, each once.
    const r = await b.buyWaiting(now + DAY);
    expect(r).toEqual({ tasks: 1, keywords: 4, stopped: null });
    expect(volumeTasks).toEqual([
      ['clipboard manager', 'clipboard manager history', 'clipboard manager mac', 'paste app'],
    ]);
    const ma = await metrics(a.id);
    expect(ma.get('clipboard manager')).toMatchObject({
      volume: 170,
      cpc: 1.25,
      competition: 'LOW',
      difficulty: 12,
      source: VOLUME_SOURCE,
      month: '2026-11',
    });
    // No number from Google Ads: none is made up, and it isn't asked again this month.
    expect(ma.get('clipboard manager history')).toEqual({
      keyword: 'clipboard manager history',
      source: VOLUME_SOURCE,
      at: expect.any(Number),
    });
    expect(ma.has('paste app')).toBe(false);
    expect([...(await metrics(c.id)).keys()].sort()).toEqual(['clipboard manager mac', 'paste app']);
    expect(Number((await db.get<{ n: number }>('SELECT count(*)::int AS n FROM bought_wants'))!.n)).toBe(0);
    // The lab shows the number with where it came from.
    const shown = await t.savedLab(a, 'clipboard');
    expect(shown?.keywords.find((k) => k.text === 'clipboard manager mac')).toMatchObject({
      volume: 210,
      volumeSource: VOLUME_SOURCE,
      volumeMonth: '2026-11',
      adsCompetition: 'LOW',
    });
    expect(shown?.keywords.find((k) => k.text === 'clipboard manager history')?.volume).toBeUndefined();
    // Four keywords are asked for one by one ($0.012 and $0.00012 each), not as a $0.09 task made for a
    // thousand.
    expect(await spent()).toBeCloseTo(facts(4) + SLOW, 6);
  });

  test("words out of a site's own Search Console are never sent to anybody; a number already in the pool still helps them", async () => {
    const a = await createSite({ domain: 'clip.example' });
    const c = await createSite({ domain: 'paste.example' });
    await lab(a.id, ['clipboard manager mac']);
    await t.feedSearch(c, {
      queries: [
        { query: 'clipboard manager mac', page: '/mac', clicks: 1, impressions: 50, position: 8 },
        { query: 'asha rao paste app', page: '/', clicks: 3, impressions: 90, position: 2 },
      ],
    });
    const now = Date.now();
    await b.siteRound(a, now);
    expect((await b.siteRound(c, now)).waiting).toBe(0);
    await b.buyWaiting(now + DAY);
    expect(volumeTasks).toEqual([['clipboard manager mac']]);
    expect((await b.siteRound(c, now + DAY)).fromPool).toBe(1);
    expect([...(await metrics(c.id)).keys()]).toEqual(['clipboard manager mac']);
    // Following a search is the owner's own word, so it goes out like any other they type.
    await t.trackKeywords(c, ['asha rao paste app']);
    expect((await b.siteRound(c, now + DAY)).waiting).toBe(1);
  });

  test('a keyword any site asked about in the last 30 days comes from the pool, free, without waiting', async () => {
    const a = await createSite({ domain: 'clip.example' });
    const d = await createSite({ domain: 'third.example' });
    await lab(a.id, ['clipboard manager mac']);
    const now = Date.now();
    await b.siteRound(a, now);
    await b.buyWaiting(now + DAY);
    await lab(d.id, ['clipboard manager mac']);
    const before = await spent();
    const r = await b.siteRound(d, now + DAY);
    expect([r.fromPool, r.waiting, volumeTasks.length]).toEqual([1, 0, 1]);
    expect((await metrics(d.id)).get('clipboard manager mac')).toMatchObject({ volume: 210, source: VOLUME_SOURCE });
    expect(await spent()).toBe(before);
    // Bought again only after it went stale: the same site next week asks for nothing.
    expect((await b.siteRound(d, now + 8 * DAY)).waiting).toBe(0);
  });

  test("the keyword lab gets its numbers at once, from the site's own share, and never twice", async () => {
    const site = await createSite({ domain: 'now.example' });
    expect(await b.numbersNow(site, ['Invoice Maker', 'gst invoice', 'invoice maker'])).toBe(true);
    expect((await metrics(site.id)).get('invoice maker')).toMatchObject({
      volume: 130,
      difficulty: 12,
      competition: 'LOW',
    });
    expect(
      await db.get<{ site: string; n: number }>(
        'SELECT site_id AS site, count(*)::int AS n FROM spend GROUP BY site_id',
      ),
    ).toEqual({ site: site.id, n: 1 });
    expect(await spent()).toBeCloseTo(facts(2), 6);
    expect(await b.numbersNow(site, ['gst invoice'])).toBe(false);
    // Another site in the same country pays nothing for the same words.
    const other = await createSite({ domain: 'later.example' });
    expect(await b.numbersNow(other, ['gst invoice'])).toBe(true);
    expect(await spent()).toBeCloseTo(facts(2), 6);
  });

  test('a number belongs to one country: two sites on two Googles never share an answer', async () => {
    const us = await createSite({ domain: 'clip.example' });
    const pune = await createSite({ domain: 'pune.example' });
    await updateSite(pune.id, { settings: { market: { country: 'IN', language: 'en' } } });
    await lab(us.id, ['gst invoice']);
    await lab(pune.id, ['gst invoice']);
    const now = Date.now();
    await b.siteRound(us, now);
    await b.siteRound(getSite(pune.id)!, now);
    expect(await b.buyWaiting(now + DAY)).toEqual({ tasks: 2, keywords: 2, stopped: null });
    expect(places.sort()).toEqual(['2356 en', '2840 en']);
    expect((await metrics(pune.id)).get('gst invoice')).toMatchObject({ volume: 110, difficulty: 12 });
  });

  test("a number the owner's AI sent is never replaced by an older bought one, nor one whose age isn't known", async () => {
    const a = await createSite({ domain: 'clip.example' });
    const before = Date.now() - 1000;
    await t.feedMetrics(a, [{ keyword: 'clipboard manager', volume: 999, difficulty: 30 }], 'Ahrefs');
    const bought = (at: number) => ({
      keyword: 'clipboard manager',
      volume: 170,
      cpc: 1.25,
      competition: 'LOW',
      month: '2026-11',
      at,
    });
    expect(await t.keepBoughtNumbers(a.id, [bought(before)])).toBe(0);
    expect((await metrics(a.id)).get('clipboard manager')).toMatchObject({ volume: 999, source: 'Ahrefs' });
    // A newer bought number replaces it, and keeps how hard it is to rank, which Google Ads doesn't say.
    expect(await t.keepBoughtNumbers(a.id, [bought(Date.now() + 1000)])).toBe(1);
    expect((await metrics(a.id)).get('clipboard manager')).toMatchObject({
      volume: 170,
      difficulty: 30,
      source: VOLUME_SOURCE,
    });
    // Sent before numbers carried a time: kept, and never bought.
    await db.run(
      "UPDATE grow_library SET value = ? WHERE site_id = ? AND doc = 'metrics'",
      JSON.stringify([{ keyword: 'clipboard manager', volume: 5 }]),
      a.id,
    );
    expect(await t.keepBoughtNumbers(a.id, [bought(Date.now() + 5000)])).toBe(0);
    await t.trackKeywords(a, ['clipboard manager']);
    expect((await b.siteRound(a)).waiting).toBe(0);
    // And the owner's AI's numbers say where they came from.
    await t.feedMetrics(a, [{ keyword: 'paste app', volume: 40 }]);
    expect((await metrics(a.id)).get('paste app')).toMatchObject({ volume: 40, source: t.AI_NUMBERS });
  });

  test('a task DataForSEO refuses for one keyword is split until the rest are bought; the lone keyword is never paid for again', async () => {
    const a = await createSite({ domain: 'clip.example' });
    await lab(a.id, ['alpha one', 'beta two', 'refused keyword', 'delta four']);
    const now = Date.now();
    await b.siteRound(a, now);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    let r: Awaited<ReturnType<typeof b.buyWaiting>>;
    try {
      r = await b.buyWaiting(now + DAY);
    } finally {
      warn.mockRestore();
    }
    // 4 refused, 2 + 2: one refused, one bought; then 1 + 1: one bought, one refused alone.
    expect(volumeTasks.map((x) => x.length)).toEqual([4, 2, 2, 1, 1]);
    expect(r!.tasks).toBe(2);
    const m = await metrics(a.id);
    expect(['alpha one', 'beta two', 'delta four'].map((k) => m.get(k)?.volume)).toEqual([90, 80, 100]);
    expect(m.get('refused keyword')?.volume).toBeUndefined();
    // Only what was charged is on the ledger, and nobody waits any more.
    expect(await spent()).toBeCloseTo(facts(2) + facts(1), 6);
    expect(Number((await db.get<{ n: number }>('SELECT count(*)::int AS n FROM bought_wants'))!.n)).toBe(0);
    const other = await createSite({ domain: 'other.example' });
    await lab(other.id, ['refused keyword']);
    expect((await b.siteRound(other, now + DAY)).waiting).toBe(0);
  });

  test('while less than $5 is left, a part-full task waits a week instead of a day', async () => {
    const a = await createSite({ domain: 'clip.example' });
    await lab(a.id, ['clipboard manager mac']);
    const now = Date.now();
    await b.siteRound(a, now);
    noteBalance(4);
    expect((await b.buyWaiting(now + DAY)).tasks).toBe(0);
    expect((await b.planBought(now + DAY)).volumes).toBe(false);
    expect((await b.buyWaiting(now + 7 * DAY)).tasks).toBe(1);
  });

  test("a workspace's websites ask for as many keywords a month as its plan carries, together", async () => {
    const owner = await createUser({ email: `keywords-${Date.now()}@clip.example`, name: 'K' });
    const team = await createTeam('Clip team', owner.id);
    const a = await createSite({ domain: 'clip.example', teamId: team.id });
    const c = await createSite({ domain: 'paste.example', teamId: team.id });
    await lab(
      a.id,
      Array.from({ length: 200 }, (_, i) => `clipboard idea ${i}`),
    );
    await lab(
      c.id,
      Array.from({ length: 250 }, (_, i) => `paste idea ${i}`),
    );
    const now = Date.now();
    expect((await b.siteRound(a, now)).waiting).toBe(200);
    expect((await b.siteRound(c, now)).waiting).toBe(50);
    expect((await b.siteRound(c, now + 1)).waiting).toBe(0);
  });
});

describe("Google's results for followed searches", () => {
  test('weekly, as many of the followed as the plan carries are looked up, kept like results the AI sends, with the search named', async () => {
    const a = await createSite({ domain: 'clip.example' });
    const most = LIMITS.searches;
    const followed = Array.from({ length: most + 2 }, (_, i) => `clipboard search ${i}`);
    await t.trackKeywords(a, followed);
    const r = await b.siteRound(a);
    expect(r.searches).toBe(most);
    expect(serps).toEqual(followed.slice(0, most));
    // Bought now, read when they are ready.
    expect((await t.rankingsSaid(a, { limit: 50 })).searches.length).toBe(0);
    await fetched();
    const said = await t.rankingsSaid(a, { limit: 50 });
    expect(said.searches.length).toBe(most);
    // Their place among the ordinary results, not Google's raw position (a question box came first).
    expect(said.searches[0]).toMatchObject({ place: 3, search_used: SERP_ENGINE });
    expect(said.followed_not_looked_up_yet).toEqual(followed.slice(most));
    const v = await t.trafficView(a);
    expect(v.tracked.find((x) => x.keyword === 'clipboard search 0')).toMatchObject({
      position: 3,
      source: SERP_ENGINE,
    });
    expect(v.bought).toMatchObject({ on: true, stopped: null, weekly: followed.slice(0, most), engine: SERP_ENGINE });
    expect(await spent()).toBeCloseTo(most * SLOW, 6);
  });

  test('a search just followed is looked up the same minute: the first few of a month live, more in the slow queue, the rest in the weekly round', async () => {
    const team = await createTeam(
      'Clip people',
      (await createUser({ email: 'clip@example.com', password: 'a long password 1' })).id,
    );
    const site = await createSite({ domain: 'clip.example', name: 'Clip', teamId: team.id });
    LIMITS.searches = 100;
    const first = b.FIRST;
    const both = first.now + first.soon;
    const names = Array.from({ length: both + 5 }, (_, i) => `clip tool ${i}`);
    await t.trackKeywords(site, names);
    expect(await b.lookAtOnce(site, names)).toEqual(first);
    expect([serps.length, tasks.length]).toEqual([both, first.soon]);
    expect(await spent()).toBeCloseTo(first.now * PRICE.serpPage + first.soon * SLOW, 6);
    // The live ones have their place at once; the others once the queue has fetched them.
    const at = async () => (await b.rankingsPage(site)).rows.filter((r) => r.place === 3).length;
    expect(await at()).toBe(first.now);
    await fetched();
    expect(await at()).toBe(both);
    // The month's share is used up: pressing Follow buys nothing more, on this website or on the next one of
    // the workspace.
    expect(await b.lookAtOnce(site, names)).toEqual({ now: 0, soon: 0 });
    const second = await createSite({ domain: 'second.example', name: 'Second', teamId: team.id });
    await t.trackKeywords(second, ['paste tool']);
    expect(await b.lookAtOnce(second, ['paste tool'])).toEqual({ now: 0, soon: 0 });
    expect(serps).toHaveLength(both);
  });

  test('following the same search again, or stopping to follow it, buys nothing', async () => {
    const site = await createSite({ domain: 'clip.example', name: 'Clip' });
    await t.trackKeywords(site, ['clip history']);
    expect(await b.lookAtOnce(site, [' Clip History '])).toEqual({ now: 1, soon: 0 });
    expect(await b.lookAtOnce(site, ['clip history'])).toEqual({ now: 0, soon: 0 });
    expect(await b.lookAtOnce(site, ['never followed'])).toEqual({ now: 0, soon: 0 });
    await b.follow(site, ['clip history'], true);
    expect(serps).toEqual(['clip history']);
  });

  test("the Rankings page says it looks by itself, and until the first look is in it shows Google's own average", async () => {
    const site = await createSite({ domain: 'clip.example', name: 'Clip' });
    await t.trackKeywords(site, ['clip history', 'clip sync']);
    const page = await b.rankingsPage(site);
    expect(page.itself).toBe(true);
    expect(page.waiting.sort()).toEqual(['clip history', 'clip sync']);
    expect(page.waitingGoogle).toEqual({});
    expect(page.ideas).not.toContain('clip history');
    // No name of the company the places are bought from is on the page.
    expect(JSON.stringify(page).toLowerCase()).not.toContain('dataforseo');
  });

  test('"Check Google now" for one search; asked again the same day it is free, from the pool', async () => {
    const a = await createSite({ domain: 'clip.example' });
    await t.trackKeywords(a, ['clipboard manager']);
    const first = await t.checkGoogle(a, 'clipboard manager');
    expect(first).toMatchObject({
      search: 'clipboard manager',
      place: 3,
      engine: SERP_ENGINE,
      from: 'bought',
      cost_usd: PRICE.serpPage,
    });
    place = 1;
    const second = await t.checkGoogle(a, 'Clipboard Manager');
    expect([second.from, second.cost_usd, second.place, serps.length]).toEqual(['pool', 0, 3, 1]);
  });

  describe('a page of Google that is hard to believe', () => {
    const usual = ['a.test', 'b.test', 'clip.example', 'd.test', 'e.test', 'f.test'];
    const strange = ['s1.test', 's2.test', 's3.test', 's4.test', 'a.test', 's6.test'];
    /** A look a week ago, and what Google shows today: one list for each time it is asked. */
    const looks = async (...today: string[][]) => {
      const a = await createSite({ domain: 'clip.example' });
      await t.trackKeywords(a, ['clipboard manager']);
      pages = [usual];
      await t.checkGoogle(a, 'clipboard manager');
      await db.run('DELETE FROM bought_answers');
      serps = [];
      pages = [...today];
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const got = await t.checkGoogle(a, 'clipboard manager').catch((e: Error) => e.message);
        const row = (await t.rankingsView(a)).rows[0]!;
        return {
          got,
          asked: serps.length,
          place: row.place,
          looks: row.looks.map((l) => l.place),
          said: warn.mock.calls.map((c) => String(c[0])).filter((x) => x.includes('looked at twice')),
        };
      } finally {
        warn.mockRestore();
      }
    };

    test('a few sites moved: it is believed at once', async () => {
      const r = await looks(['b.test', 'clip.example', 'a.test', 'new.test', 'd.test', 'new2.test']);
      expect([r.asked, r.place, r.looks, r.said]).toEqual([1, 2, [3, 2], []]);
    });

    test('nearly every site replaced: looked at again, and the page that agrees with the look before is the true one', async () => {
      const r = await looks(strange, ['a.test', 'clip.example', 'b.test', 'd.test', 'x.test', 'f.test']);
      // Believed the first time, this owner would read "it left the first ten", which never happened.
      expect([r.asked, r.place, r.looks]).toEqual([2, 2, [3, 2]]);
      expect(r.got).toMatchObject({ place: 2, from: 'bought', cost_usd: 2 * PRICE.serpPage });
      expect(r.said[0]).toContain('kept 17% of its sites, so it was looked at twice: the first was wrong');
    });

    test('twice the same new page: Google really changed it', async () => {
      const r = await looks(strange, ['s2.test', 's1.test', 's3.test', 's4.test', 'a.test', 's9.test']);
      expect([r.asked, r.place, r.looks]).toEqual([2, null, [3, null]]);
      expect(r.said[0]).toContain('it really changed');
    });

    test('in the weekly round it is asked for once more too, live, and the one that agrees is kept', async () => {
      const a = await createSite({ domain: 'clip.example' });
      await t.trackKeywords(a, ['clipboard manager']);
      pages = [usual];
      await b.siteRound(a);
      await fetched();
      await db.run('DELETE FROM bought_answers');
      await db.run('DELETE FROM jobs');
      serps = [];
      pages = [strange, ['a.test', 'clip.example', 'b.test', 'd.test', 'x.test', 'f.test']];
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await b.siteRound(a);
        await fetched();
      } finally {
        warn.mockRestore();
      }
      const row = (await t.rankingsView(a)).rows[0]!;
      expect([serps, row.place, row.looks.map((l) => l.place)]).toEqual([
        ['clipboard manager', 'clipboard manager'],
        2,
        [3, 2],
      ]);
      expect(await spent()).toBeCloseTo(2 * SLOW + PRICE.serpPage, 6);
    });

    test('three different pages: nobody can say today, and the last look stands', async () => {
      const r = await looks(strange, ['t1.test', 't2.test', 't3.test', 't4.test', 't5.test', 't6.test']);
      expect(r.got).toBe(
        'Google gave three very different pages for "clipboard manager", so your place can\'t be told today. Nothing was saved, and the last look stands.',
      );
      expect([r.asked, r.place, r.looks]).toEqual([2, 3, [3]]);
    });
  });

  test("places read from Google's main page before 26 December 2026 were never true: no screen shows one, and those sites are read again at once", async () => {
    const a = await createSite({ domain: 'clip.example' });
    const mine = [
      { url: 'https://a.test/', title: 'A' },
      { url: 'https://clip.example/', title: 'Clip' },
    ];
    const day = (d: string) => Date.parse(`${d}T08:00:00Z`);
    const old = {
      query: 'clipboard manager',
      results: mine,
      engine: FALSE_ENGINE,
      at: day('2026-12-25'),
      looks: [{ at: day('2026-12-25'), place: 2, engine: FALSE_ENGINE }],
    };
    // Its AI's own look stays, without the false ones beside it.
    const ai = {
      query: 'paste app',
      results: mine,
      engine: 'Claude web search',
      at: day('2026-12-24'),
      looks: [
        { at: day('2026-12-23'), place: 9, engine: FALSE_ENGINE },
        { at: day('2026-12-24'), place: 2, engine: 'Claude web search' },
      ],
    };
    const save = (doc: string, value: unknown) =>
      db.run(
        'INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, ?, ?, ?)',
        a.id,
        doc,
        JSON.stringify(value),
        Date.now(),
      );
    await save('serps', { 'clipboard manager': old, 'paste app': ai });
    await save('tracked', [
      {
        keyword: 'clipboard manager',
        addedAt: 1,
        history: [
          { date: '2026-12-20', position: 14.2, source: 'Google' },
          { date: '2026-12-25', position: 2, source: FALSE_ENGINE },
        ],
      },
    ]);
    await save('bought', { at: Date.now() - DAY, month: '2026-12', asked: 0, market: '2840 en' });
    const v = await t.rankingsView(a);
    expect(v.rows.map((r) => [r.query, r.place, r.looks.length])).toEqual([['paste app', 2, 1]]);
    expect(v.waiting).toEqual(['clipboard manager']);
    expect((await t.trafficView(a)).tracked[0]).toMatchObject({ position: 14.2, source: 'Google' });
    // Its round was a day ago, and still it is due: that round read false pages. The next one is a week away
    // again. (Other test files' sites live in the same process: this looks at this site's own job.)
    const now = Date.now();
    const sent = async () => (await jobOf(`bought:${a.id}:${Math.floor(now / (7 * DAY))}`))?.state ?? null;
    await b.planBought(now);
    expect(await sent()).toBe('waiting');
    await db.run('DELETE FROM jobs');
    await b.siteRound(a, now);
    await fetched();
    expect((await t.rankingsView(a)).rows.find((r) => r.query === 'clipboard manager')).toMatchObject({
      place: 3,
      engine: SERP_ENGINE,
    });
    await db.run('DELETE FROM jobs');
    await b.planBought(now);
    expect(await sent()).toBeNull();
  });

  test('the writing brief buys the results it needs instead of asking for them; a cap stops it in one sentence', async () => {
    const a = await createSite({ domain: 'clip.example' });
    const nothing: Fetcher = async (url) => ({
      status: 404,
      url,
      headers: new Headers(),
      text: '',
      ms: 1,
      redirected: false,
    });
    const brief = await t.makeBrief(a, 'clipboard manager', undefined, nothing);
    expect(serps).toEqual(['clipboard manager']);
    expect(brief.results_from).toMatchObject({ engine: SERP_ENGINE });
    expect(brief.next ?? '').not.toContain('No search results');
    LIMITS.dataUsd = 0;
    try {
      const capped = await t.makeBrief(a, 'clipboard manager for teams', undefined, nothing);
      expect(serps.length).toBe(1);
      expect(capped.results_from).toBeNull();
      expect(capped.next).toStartWith('The data budget for this month is used up (DATA_BUDGET_USD).');
      // The cards say it too, in the same words, until it opens again.
      expect((await t.trafficView(a)).bought.stopped).toStartWith(
        'The data budget for this month is used up (DATA_BUDGET_USD).',
      );
    } finally {
      LIMITS.dataUsd = usual.dataUsd;
    }
  });

  test("a round the day's budget stopped isn't over: it goes on the next day where it stopped, and nothing is paid for twice", async () => {
    const a = await createSite({ domain: 'clip.example' });
    const followed = Array.from({ length: 4 }, (_, i) => `clipboard search ${i}`);
    await t.trackKeywords(a, followed);
    const now = Date.UTC(2026, 11, 26, 9);
    const sent = async (at: number) => {
      await b.planBought(at);
      return (await jobOf(`bought:${a.id}:${Math.floor(at / (7 * DAY))}`))?.state ?? null;
    };
    // Room for two: each is held at the live price, and settled at the slow one.
    LIMITS.dataUsd = 4 * (PRICE.serpPage + SLOW);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    setSystemTime(now);
    try {
      const first = await b.siteRound(a, now);
      expect(first.searches).toBe(2);
      expect(first.stopped).toStartWith('The data budget for this day is used up (DATA_BUDGET_USD).');
      expect(serps).toEqual(followed.slice(0, 2));
      // Not sent again while the budget is closed, and sent as soon as it opens: not a week later.
      expect(await sent(now + 3_600_000)).toBeNull();
      const midnight = Date.UTC(2026, 11, 27);
      expect(await sent(midnight - 1)).toBeNull();
      expect(await sent(midnight)).toBe('waiting');
      setSystemTime(midnight);
      // The pool keeps an answer for a day: by then it is gone, and the two searches already read still
      // aren't bought again.
      await db.run('DELETE FROM bought_answers');
      LIMITS.dataUsd = usual.dataUsd;
      const second = await b.siteRound(a, midnight);
      expect([second.searches, second.stopped]).toEqual([2, null]);
      expect(serps).toEqual(followed);
      // Now it is over, and the next one is a week away.
      await db.run('DELETE FROM jobs');
      expect(await sent(midnight + 6 * DAY)).toBeNull();
      expect(await sent(midnight + 7 * DAY)).toBe('waiting');
    } finally {
      setSystemTime();
      warn.mockRestore();
      LIMITS.dataUsd = usual.dataUsd;
    }
  });

  test('with the balance out, the cards say so and the round buys nothing', async () => {
    const a = await createSite({ domain: 'clip.example' });
    await t.trackKeywords(a, ['clipboard manager']);
    noteBalance(0.01);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await b.siteRound(a);
      expect(r.stopped).toBe('Bought data is paused: the DataForSEO balance has run out. Nothing was charged.');
      expect(serps).toEqual([]);
      expect((await t.trafficView(a)).bought.stopped).toBe(r.stopped);
      // The planner sends nothing at all, and says why once.
      expect(await b.planBought()).toEqual({ sites: 0, volumes: false });
      expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[bought] Bought data is paused')).length).toBe(1);
    } finally {
      warn.mockRestore();
    }
    expect(await spent()).toBe(0);
  });
});

describe("Google's page one for a thing the site could build", () => {
  const calculators = [
    'a.test/late-fee-calculator',
    'b.test/late-fee-calculator',
    'c.test/late-fee-calculator',
    'd.test',
    'e.test',
    'f.test',
    'g.test',
    'h.test',
    'i.test',
    'j.test',
  ];
  /** The database of visits, with what Google showed the site for in it. */
  const google = (searches: Array<[query: string, shown: number]>) =>
    spyOn(ch, 'query').mockImplementation((async ({ query: sql }: { query: string }) => ({
      json: async () =>
        sql.includes('max(date)')
          ? [{ d: '2026-12-23' }]
          : sql.includes('w_query')
            ? searches.map(([q, n]) => ({ w_query: q, w_page: '/', w_shown: n, w_place: 40 }))
            : [],
    })) as never);
  let db_: ReturnType<typeof google>;
  beforeEach(async () => {
    await db.run('DELETE FROM page_one');
    db_ = google([]);
  });
  afterEach(() => db_.mockRestore());

  test('what Google told us about the site never leaves this server: only a search typed here, or suggested by the open web, is looked at', async () => {
    const a = await createSite({ domain: 'clip.example' });
    db_.mockRestore();
    db_ = google([
      ['late fee calculator', 900],
      ['loan calculator', 400],
    ]);
    expect((await buildPlan(a)).plan.ideas.map((i) => [i.name, i.shown])).toEqual([
      ['late fee calculator', 900],
      ['loan calculator', 400],
    ]);
    expect(await lookForIdeas(a)).toEqual([]);
    expect(serps).toEqual([]);
    // The owner follows one of them: now it is theirs to ask about, and only that one is asked.
    await t.trackKeywords(a, ['loan calculator']);
    expect(await lookForIdeas(a)).toEqual(['loan calculator']);
    expect(serps).toEqual(['loan calculator']);
    // Another way of saying it, typed here, is asked in its own words and never in Google's.
    await lab(a.id, ['how to calculate late fees']);
    expect(await lookForIdeas(a)).toEqual(['how to calculate late fees']);
    expect(serps).toEqual(['loan calculator', 'how to calculate late fees']);
  });

  test('the ideas about the most people first, two a week; each is remembered, and counted for everybody without its words', async () => {
    const a = await createSite({ domain: 'clip.example' });
    const now = Date.now();
    await lab(a.id, ['late fee calculator', 'invoice number generator', 'heic to jpg', 'clipboard history']);
    await db.run(
      "INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, 'metrics', ?, ?)",
      a.id,
      JSON.stringify(
        [
          ['late fee calculator', 1900],
          ['invoice number generator', 700],
          ['heic to jpg', 90_000],
        ].map(([keyword, volume]) => ({ keyword, volume, difficulty: 10, cpc: null, trend: [], source: 'x', at: now })),
      ),
      now,
    );
    pages = [
      calculators,
      ['a.test', 'b.test', 'c.test', 'd.test', 'e.test', 'f.test', 'g.test', 'h.test', 'i.test', 'j.test'],
    ];
    expect(await lookForIdeas(a)).toEqual(['heic to jpg', 'late fee calculator']);
    expect([serps.length, IDEA_LOOKS]).toEqual([2, 2]);
    const { plan } = await buildPlan(a);
    expect(plan.ideas.map((i) => [i.name, i.seen?.n ?? null])).toEqual([
      ['heic to jpg converter', 3],
      ['invoice number generator', null],
    ]);
    expect(plan.no).toMatchObject([{ q: 'late fee calculator', n: 0, why: 'other' }]);
    // Next week: the one nobody has looked at yet, and none of the two again.
    expect(await lookForIdeas(a)).toEqual(['invoice number generator']);
    expect(await lookForIdeas(a)).toEqual([]);
    const counted = await db.all<{ sign: string; what: string; n: number }>(
      "SELECT sign, what, n FROM page_one WHERE what IN ('searches', 'tools3') ORDER BY sign, what",
    );
    expect(counted.map((r) => `${r.sign} ${r.what} ${r.n}`)).toEqual([
      'calculator searches 1',
      'converter searches 1',
      'converter tools3 1',
      'generator searches 1',
    ]);
  });

  test("it is part of the weekly round, after the searches the owner follows; the day's budget stops it, and it goes on the next day", async () => {
    const a = await createSite({ domain: 'clip.example' });
    await t.trackKeywords(a, ['clipboard manager']);
    await lab(a.id, ['late fee calculator']);
    await db.run(
      "INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, 'metrics', ?, ?)",
      a.id,
      JSON.stringify([
        {
          keyword: 'late fee calculator',
          volume: 1900,
          difficulty: 10,
          cpc: null,
          trend: [],
          source: 'x',
          at: Date.now(),
        },
      ]),
      Date.now(),
    );
    const now = Date.UTC(2026, 11, 26, 9);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    LIMITS.dataUsd = 4 * PRICE.serpPage;
    setSystemTime(now);
    try {
      const first = await b.siteRound(a, now);
      expect([serps, first.searches]).toEqual([['clipboard manager'], 1]);
      expect(first.stopped).toStartWith('The data budget for this day is used up (DATA_BUDGET_USD).');
      await expect(lookForIdeas(a, now)).rejects.toBeInstanceOf(SpendCapped);
      const midnight = Date.UTC(2026, 11, 27);
      setSystemTime(midnight);
      LIMITS.dataUsd = usual.dataUsd;
      expect((await b.siteRound(a, midnight)).stopped).toBeNull();
      expect(serps).toEqual(['clipboard manager', 'late fee calculator']);
    } finally {
      setSystemTime();
      LIMITS.dataUsd = usual.dataUsd;
      warn.mockRestore();
    }
  });

  test('a followed search counts too, once a quarter, and only when its pages are known', async () => {
    const a = await createSite({ domain: 'clip.example' });
    const count = async () =>
      Number(
        (await db.get<{ n: number }>("SELECT COALESCE(sum(n), 0)::int AS n FROM page_one WHERE what = 'searches'"))!.n,
      );
    await t.checkGoogle(a, 'clipboard manager');
    expect(await count()).toBe(0);
    await db.run('DELETE FROM bought_answers');
    await t.checkGoogle(a, 'clipboard shortcuts', { exact: true });
    expect(await count()).toBe(1);
    await db.run('DELETE FROM bought_answers');
    await t.checkGoogle(a, 'clipboard shortcuts', { exact: true });
    expect(await count()).toBe(1);
  });
});

describe('the plan', () => {
  test('each site is sent once a week; a task is sent when one is due; nothing while bought data is off', async () => {
    const a = await createSite({ domain: 'clip.example' });
    // Other test files' sites live in the same process: this looks at this site's own job.
    const jobFor = async (at: number) => (await jobOf(`bought:${a.id}:${Math.floor(at / (7 * DAY))}`))?.state ?? null;
    const now = Date.now();
    await b.planBought(now);
    expect(await jobFor(now)).toBe('waiting');
    await b.siteRound(a, now);
    await db.run('DELETE FROM jobs');
    await b.planBought(now + 3_600_000);
    expect(await jobFor(now + 3_600_000)).toBeNull();
    await b.planBought(now + 7 * DAY);
    expect(await jobFor(now + 7 * DAY)).toBe('waiting');
    await db.run(
      "INSERT INTO bought_wants (location, language, keyword, site_id, at, most) VALUES (2840, 'en', 'clipboard', ?, ?, 1000)",
      a.id,
      now,
    );
    expect((await b.planBought(now + 2 * 3_600_000)).volumes).toBe(false);
    expect((await b.planBought(now + DAY)).volumes).toBe(true);
    await removeServerKey('dataforseo_login');
    expect(await b.planBought(now + 30 * DAY)).toEqual({ sites: 0, volumes: false });
  });
});
