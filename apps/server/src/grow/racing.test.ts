import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

const { createSite, db, getSite, updateSite } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { setServerKey, removeServerKey } = await import('../ops/keys');
const { PRICE, SERP_ENGINE, noteBalance, useFetch, VOLUME_SOURCE } = await import('../suppliers/dataforseo');
const { theirSearches } = await import('../suppliers/labs');
const { marketOf, forgetMarkets } = await import('./market');
const { feedMetrics, feedSerp, gapsView, library } = await import('./traffic');
const r = await import('./racing');

const DAY = 86_400_000;
const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const task = (cost: number, result: unknown[]) =>
  answer({ status_code: 20000, cost, tasks: [{ status_code: 20000, status_message: 'Ok.', cost, result }] });

const row = (keyword: string, place: number, host: string, over: Record<string, unknown> = {}) => ({
  keyword_data: {
    keyword,
    keyword_info: {
      search_volume: 1000,
      cpc: 2.5,
      competition_level: 'MEDIUM',
      monthly_searches: [
        { year: 2026, month: 11, search_volume: 1100 },
        { year: 2026, month: 10, search_volume: 900 },
      ],
    },
    keyword_properties: { keyword_difficulty: 14 },
    search_intent_info: { main_intent: 'transactional' },
  },
  ranked_serp_element: {
    is_lost: false,
    last_updated_time: '2026-11-22 08:15:00 +00:00',
    serp_item: {
      type: 'organic',
      rank_group: place,
      rank_absolute: place + 2,
      url: `https://${host}/${keyword.replace(/ /g, '-')}`,
      title: `${keyword} | ${host}`,
      rank_changes: { previous_rank_absolute: 9, is_new: false, is_up: true, is_down: false },
    },
  },
  ...over,
});

let asked: Array<{ host: string; place: string; limit: number }> = [];
let theirs: Record<string, unknown[]> = {};

beforeEach(async () => {
  asked = [];
  forgetMarkets();
  for (const x of ['spend', 'bought_answers', 'bought_wants']) await db.run(`DELETE FROM ${x}`);
  await db.run("DELETE FROM sites WHERE domain LIKE '%.example'");
  await setServerKey('dataforseo_login', 'me@example.com');
  await setServerKey('dataforseo_password', 'an api password');
  noteBalance(100);
  theirs = {
    'mine.example': [row('invoice maker', 8, 'mine.example')],
    'rival.example': [
      row('invoice maker', 2, 'rival.example'),
      row('late fee calculator', 4, 'rival.example'),
      row('rival login', 1, 'rival.example'),
    ],
  };
  useFetch(async (url, init) => {
    const q = (JSON.parse(String(init.body)) as Array<Record<string, any>>)[0]!;
    if (!url.endsWith('/dataforseo_labs/google/ranked_keywords/live')) throw new Error(`not expected: ${url}`);
    asked.push({ host: q.target, place: `${q.location_code} ${q.language_code}`, limit: q.limit });
    const items = theirs[q.target] ?? [];
    return task(PRICE.labsTask + items.length * PRICE.labsRow, [
      { total_count: items.length * 10, items_count: items.length, items },
    ]);
  });
});
afterAll(async () => {
  useFetch(null);
  noteBalance(null);
  await removeServerKey('dataforseo_login');
  await removeServerKey('dataforseo_password');
});

/** Named without the background read, so a test decides when that happens. */
const withRival = async (domain = 'mine.example', settings: object = {}) => {
  const site = await createSite({ domain });
  await updateSite(site.id, { settings });
  await library.write(site.id, 'gaps', {
    at: 0,
    given: [{ name: 'Rival', host: 'rival.example' }],
    result: { read: [], gaps: [], kinds: [], aboutYou: [] },
  });
  return getSite(site.id)!;
};

describe('what a rival is found for', () => {
  test('each search keeps its place, its page, and the day Google was looked at; what cannot be checked is left out', async () => {
    theirs['rival.example'] = [
      row('invoice maker', 2, 'rival.example'),
      row('no day', 3, 'rival.example', {
        ranked_serp_element: { serp_item: { rank_group: 3, url: 'https://rival.example/' } },
      }),
      row('gone now', 5, 'rival.example', {
        ranked_serp_element: {
          is_lost: true,
          last_updated_time: '2026-11-22 08:15:00 +00:00',
          serp_item: { rank_group: 5 },
        },
      }),
    ];
    const site = await createSite({ domain: 'mine.example' });
    const got = await theirSearches({ host: 'www.Rival.example', market: { location: 2840, language: 'en' } }, site.id);
    expect(got.value.total).toBe(30);
    expect(got.value.rows).toEqual([
      {
        q: 'invoice maker',
        place: 2,
        move: 'up',
        url: 'https://rival.example/invoice-maker',
        title: 'invoice maker | rival.example',
        seen: Date.parse('2026-11-22T08:15:00Z'),
        volume: 1000,
        cpc: 2.5,
        competition: 'MEDIUM',
        difficulty: 14,
        wants: 'buy',
        months: [900, 1100],
        month: '2026-11',
      },
    ]);
    // Somebody else with the same rival pays nothing.
    const again = await theirSearches({ host: 'rival.example', market: { location: 2840, language: 'en' } }, null);
    expect(again.from).toBe('pool');
    expect(asked).toHaveLength(1);
  });

  test('the site and its rivals are read once a month, and stand on one track', async () => {
    const site = await withRival();
    const now = Date.now();
    expect(await r.readRace(site, now)).toEqual({ read: ['mine.example', 'rival.example'], stopped: null, until: 0 });
    expect(await r.readRace(site, now + 20 * DAY)).toEqual({ read: [], stopped: null, until: 0 });
    const v = await r.raceView(site);
    expect(v.sides).toEqual({ theirs: 1, behind: 1, ahead: 0 });
    // "rival login" is Rival's own name: not a race, and counted as left out.
    expect(v.names).toBe(1);
    const maker = v.rows.find((x) => x.q === 'invoice maker')!;
    expect(maker.you).toMatchObject({ place: 8, page: '/invoice-maker', from: 'seen' });
    expect(maker.rivals[0]).toMatchObject({ host: 'rival.example', place: 2 });
    expect(v.racers.map((x) => [x.host, x.pageOne, x.people])).toEqual([
      ['mine.example', 1, 1000],
      ['rival.example', 2, 2000],
    ]);
    expect(v.sources).toEqual([r.LABS_SOURCE]);
  });
});

describe('a rival that only has a page on somebody else’s website', () => {
  const mapped = async (rivals: Array<{ name: string; url: string }>) => {
    const site = await createSite({ domain: 'mine.example' });
    await library.write(site.id, 'profile', { at: Date.now(), areas: [{ name: 'Clipboard', rivals }] });
    return getSite(site.id)!;
  };

  test('is not raced as that website, the screen says so, and a project with an address of its own still races', async () => {
    const site = await mapped([
      { name: 'Flycut', url: 'https://github.com/TermiT/Flycut' },
      { name: 'Maccy', url: 'https://maccy.app' },
      { name: 'Ditto', url: 'https://ditto-cp.sourceforge.io/' },
      { name: 'CopyQ', url: 'https://hluk.github.io/CopyQ/' },
      { name: 'Paste', url: 'https://apps.apple.com/us/app/paste/id967805235' },
    ]);
    expect((await r.rivalsOf(site)).map((x) => x.host)).toEqual([
      'maccy.app',
      'ditto-cp.sourceforge.io',
      'hluk.github.io',
    ]);
    // What was read for it before isn't shown any more.
    await library.write(site.id, 'theirs', {
      market: '2840 en',
      hosts: {
        'github.com': {
          at: Date.now(),
          source: r.LABS_SOURCE,
          total: 90_770,
          rows: [
            {
              q: 'instagram downloader',
              place: 1,
              move: 'same',
              url: '',
              title: '',
              seen: Date.now(),
              volume: 1e6,
              cpc: null,
              competition: null,
              difficulty: 10,
              wants: null,
              months: [],
              month: null,
            },
          ],
        },
      },
    });
    const v = await r.raceView(site);
    expect(v.racers.map((x) => x.host)).not.toContain('github.com');
    expect(v.rows).toEqual([]);
    expect(v.sources).toEqual([]);
    expect(v.homeless).toEqual(['Flycut', 'Paste']);
    expect((await r.raceSaid(site)).not_raced).toContain('Flycut, Paste');
  });

  test('GitHub itself can be a rival: of a place to keep code', async () => {
    expect(
      (
        await r.rivalsOf(
          await mapped([
            { name: 'GitHub', url: 'https://github.com' },
            { name: 'GitLab', url: 'https://gitlab.com/' },
          ]),
        )
      ).map((x) => x.host),
    ).toEqual(['github.com', 'gitlab.com']);
  });

  test('named by hand or sent by an AI, it is left out and that is said', async () => {
    const site = await createSite({ domain: 'mine.example' });
    const got = await r.nameRivals(site, ['https://github.com/TermiT/Flycut', 'rival.example']);
    expect(got.rivals.map((x) => x.host)).toEqual(['rival.example']);
    expect(got.dropped).toEqual(['https://github.com/TermiT/Flycut']);
    await expect(
      r.saveTheirs(site, {
        rival: 'https://github.com/TermiT/Flycut',
        source: 'A tool',
        rows: [{ keyword: 'clipboard', place: 3 }],
      }),
    ).rejects.toThrow('a page on github.com');
  });
});

describe('which Google', () => {
  test("a site asks its own country's Google, and moving puts away what belonged to the old one", async () => {
    const site = await withRival();
    await r.readRace(site);
    await library.write(site.id, 'metrics', [
      { keyword: 'invoice maker', volume: 5, source: VOLUME_SOURCE, at: Date.now() },
    ]);
    await feedMetrics(site, [{ keyword: 'bill book', volume: 70 }], 'Ahrefs');
    await library.write(site.id, 'serps', {
      a: { query: 'a', results: [], engine: SERP_ENGINE, at: 1 },
      b: { query: 'b', results: [], engine: 'Claude web search', at: 1 },
    });
    const m = await r.moveMarket(site, 'IN');
    expect(m).toMatchObject({ country: 'IN', from: 'you' });
    while (r.isReading(site.id)) await Bun.sleep(5);
    expect([...new Set(asked.map((a) => a.place))]).toEqual(['2840 en', '2356 en']);
    expect((await library.read<Array<{ keyword: string }>>(site.id, 'metrics', [])).map((x) => x.keyword)).toEqual([
      'bill book',
    ]);
    expect(Object.keys(await library.read<object>(site.id, 'serps', {}))).toEqual(['b']);
    const v = await r.raceView(getSite(site.id)!);
    expect(v.market).toMatchObject({ country: 'IN', words: 'Google in India, in English' });
    expect(r.moveMarket(site, 'ZZ')).rejects.toThrow('no search numbers');
  });

  test('until the owner picks, and with nobody to count, it is the United States', async () => {
    const site = await createSite({ domain: 'new.example' });
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    expect(await marketOf(site)).toMatchObject({ country: 'US', from: 'start' });
    quiet.mockRestore();
  });
});

describe("sent by the owner's AI", () => {
  test("a list from another tool joins the race under that tool's name, and makes the site a rival", async () => {
    // Google shows this site for nothing yet.
    theirs = {};
    const site = await createSite({ domain: 'mine.example' });
    const got = await r.saveTheirs(site, {
      rival: 'https://www.other.example/pricing',
      source: 'Ahrefs, 24 December',
      total: '1,204',
      rows: [
        {
          keyword: 'Invoice Maker',
          position: 3,
          url: 'https://other.example/maker',
          volume: '1,900',
          kd: 21,
          intent: 'commercial',
        },
        { keyword: 'invoice maker', position: 9 },
        { keyword: 'no place' },
        { keyword: 'evil page', place: 5, url: 'https://phish.example/x' },
      ],
    });
    expect(got).toEqual({ rival: 'other.example', saved: 2, left_out: 2 });
    while (r.isReading(site.id)) await Bun.sleep(5);
    expect(await r.rivalsOf(site)).toEqual([{ name: 'Other', host: 'other.example' }]);
    const v = await r.raceView(site);
    expect(v.racers[1]).toMatchObject({ host: 'other.example', total: 1204 });
    expect(v.rows.find((x) => x.q === 'invoice maker')).toMatchObject({
      side: 'theirs',
      volume: 1900,
      difficulty: 21,
      wants: 'compare',
      rivals: [{ place: 3, from: 'seen' }],
    });
    // A page on another site is not theirs: the place stays, the address goes.
    expect(v.rows.find((x) => x.q === 'evil page')!.rivals[0]!.page).toBe('');
    expect(v.sources).toContain('Ahrefs, 24 December (sent by your AI)');
    // Their lists of pages were not read yet, and nothing says they were.
    expect((await gapsView(site)).read_at).toBeNull();
    expect(r.saveTheirs(site, { rival: 'other.example', rows: [{ keyword: 'x', place: 1 }] })).rejects.toThrow(
      'which tool',
    );
  });

  test('a place from another search engine is not a place on Google', async () => {
    const site = await withRival();
    const results = Array.from({ length: 10 }, (_, i) => ({
      url: `https://${i === 1 ? 'rival' : `s${i}`}.example/`,
      title: 'x',
    }));
    await feedSerp(site, { query: 'gst bill', results, engine: 'Bing' });
    expect((await r.raceView(site)).rows).toEqual([]);
    await feedSerp(site, { query: 'gst bill', results, engine: 'Google, by hand' });
    expect((await r.raceView(site)).rows[0]).toMatchObject({
      q: 'gst bill',
      side: 'theirs',
      rivals: [{ place: 2, from: 'looked' }],
    });
  });
});

test("what a search is worth: from this site's own clicks, never from searches for its own name, and only where you could climb", async () => {
  const site = await withRival('worthy.example');
  theirs['worthy.example'] = [row('invoice maker', 8, 'worthy.example'), row('receipt maker', 1, 'worthy.example')];
  await r.readRace(site);
  expect((await r.raceView(site)).rows.every((x) => x.worth === null)).toBe(true);
  const q = (query: string, position: number, clicks: number, impressions: number) => ({
    query,
    page: '/',
    position,
    clicks,
    impressions,
  });
  await library.write(site.id, 'search', {
    source: 'sent by your AI',
    at: Date.now(),
    queries: [q('worthy', 3, 900, 1000), q('bill template', 3, 100, 1000), q('invoice maker', 8, 20, 1000)],
    pages: [],
  });
  const rows = new Map((await r.raceView(site)).rows.map((x) => [x.q, x.worth]));
  // 1,000 people a month. 10% press it at 3 (90% would, had "worthy" been counted), 2% do today.
  expect(rows.get('invoice maker')).toEqual({ place: 3, visits: 80, money: null });
  expect(rows.get('late fee calculator')).toEqual({ place: 3, visits: 100, money: null });
  const said = (await r.raceSaid(site)).searches.find((x) => x.search === 'late fee calculator') as {
    worth_to_this_site?: string;
  };
  expect(said.worth_to_this_site).toBe(
    "about 100 more visits a month at place 3, from this site's own clicks at that place. A guess from the past, not a promise.",
  );
});

test('over the web: the owner names rivals and moves country, a reader only reads, a stranger gets nothing', async () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const stamp = Date.now().toString(36);
  const owner = await createUser({
    email: `race-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Race team', owner.id);
  const site = await createSite({ domain: 'mine.example', teamId: team.id });
  const cookie = `rt_s=${await createSession(owner.id)}`;
  const read = (await createApiKey(team.id, 'Reads only', 'read', owner.id)).key;
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost:3300/api/sites/${site.id}${path}`, {
        method,
        headers: { ...headers, origin: 'http://localhost:3300', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  try {
    expect((await call('GET', '/grow/race', {})).status).toBe(401);
    expect(
      (await call('PUT', '/grow/race/rivals', { authorization: `Bearer ${read}` }, { rivals: ['rival.example'] }))
        .status,
    ).toBe(403);
    const named = await call(
      'PUT',
      '/grow/race/rivals',
      { cookie },
      { rivals: ['rival.example', 'mine.example', 'not a site'] },
    );
    expect(named.status).toBe(200);
    expect(await named.json()).toEqual({
      rivals: [{ name: 'Rival', host: 'rival.example' }],
      dropped: ['mine.example', 'not a site'],
    });
    while (r.isReading(site.id)) await Bun.sleep(5);
    const v = (await (await call('GET', '/grow/race', { cookie })).json()) as Awaited<ReturnType<typeof r.raceView>>;
    expect(v.sides).toEqual({ theirs: 1, behind: 1, ahead: 0 });
    const said = (await (
      await call('GET', '/grow/traffic/race?side=theirs', { authorization: `Bearer ${read}` })
    ).json()) as Awaited<ReturnType<typeof r.raceSaid>>;
    expect(said.searches.map((x) => x.search)).toEqual(['late fee calculator']);
    expect(said.searches[0]).toMatchObject({
      people_a_month: 1000,
      difficulty: 14,
      you: null,
      rivals: [{ site: 'rival.example', place: 4, on: '2026-11-22' }],
    });
    // A search is taken on by somebody who works here, once, and only one that is on the list.
    expect((await call('POST', '/grow/race/took', { authorization: `Bearer ${read}` }, { q: 'x' })).status).toBe(403);
    expect((await call('POST', '/grow/race/took', { cookie }, {})).status).toBe(400);
    expect(await (await call('POST', '/grow/race/took', { cookie }, { q: 'never on the list' })).json()).toEqual({
      taken: false,
    });
    expect((await call('PUT', '/grow/race/market', { cookie }, { country: 'IN' })).status).toBe(200);
    while (r.isReading(site.id)) await Bun.sleep(5);
    expect((await call('PUT', '/grow/race/market', { cookie }, { country: 'ZZ' })).status).toBe(400);
  } finally {
    await db.run('DELETE FROM teams WHERE id = ?', team.id);
    await db.run('DELETE FROM users WHERE id = ?', owner.id);
  }
});

test('a search that was taken on keeps the place it had that day, and says nothing before four weeks', async () => {
  const site = await withRival('taker.example');
  theirs['taker.example'] = [row('invoice maker', 8, 'taker.example')];
  await r.readRace(site);
  const day = Date.now();
  expect(await r.takeMove(site, 'invoice maker', day - 30 * DAY)).toEqual({ taken: true });
  expect(await r.takeMove(site, 'late fee calculator', day)).toEqual({ taken: true });
  expect((await r.raceView(site)).taken).toEqual([
    { q: 'late fee calculator', at: day, was: null, now: null, came: 'early' },
    { q: 'invoice maker', at: day - 30 * DAY, was: 8, now: 8, came: 'same' },
  ]);
  // Google says 3 now: another ruler than the supplier's 8, and far enough from it to be a climb.
  await library.write(site.id, 'search', {
    source: 'sent by your AI',
    at: day,
    queries: [{ query: 'invoice maker', page: '/', position: 3, clicks: 1, impressions: 10 }],
    pages: [],
  });
  expect((await r.raceView(site)).taken.find((t) => t.q === 'invoice maker')).toMatchObject({
    was: 8,
    now: 3,
    came: 'up',
  });
});
