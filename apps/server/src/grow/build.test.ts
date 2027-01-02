import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOOL_PAGES, type Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-build-'));
const { createApp } = await import('../app');
const { createApiKey, createTeam, createUser } = await import('../auth/accounts');
const { createSite, db } = await import('../db/app');
const { ch } = await import('../db/clickhouse');
const { buildPlan, buildSaid, toolPage, wordsOfKinds } = await import('./build');
const { library } = await import('./traffic');
const { LABS_SOURCE } = await import('./racing');
type Site = import('../db/app').Site;

const NOW = Date.parse('2026-12-28T09:00:00Z');
const DAY = 86_400_000;
const stamp = Date.now().toString(36);
let n = 0;
async function owner(name = 'Acme') {
  const user = await createUser({
    email: `build${++n}-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Build', user.id);
  return { user, team, site: await createSite({ domain: `build${n}-${stamp}.example`, name, teamId: team.id }) };
}

type Shown = { q: string; page: string; shown: number; place: number };
/** The database of visits, holding what Google showed the site for. null: Google was never connected. */
const google = (rows: Shown[] | null) =>
  spyOn(ch, 'query').mockImplementation((async ({ query: sql }: { query: string }) => ({
    json: async () =>
      sql.includes('max(date)')
        ? [{ d: rows ? '2026-12-24' : '1970-01-01' }]
        : sql.includes('w_query')
          ? (rows ?? []).map((r) => ({ w_query: r.q, w_page: r.page, w_shown: r.shown, w_place: r.place }))
          : [],
  })) as never);
let visits: ReturnType<typeof google>;
const shown = (rows: Shown[] | null) => {
  visits.mockRestore();
  visits = google(rows);
};
beforeEach(() => {
  visits = google(null);
});
afterEach(() => visits.mockRestore());
afterAll(() => db.run("DELETE FROM sites WHERE domain LIKE 'build%.example'"));

const calculators = (k: number) =>
  Array.from({ length: 10 }, (_, i) =>
    i < k
      ? { url: `https://t${i}.example/late-fee-calculator`, title: 'Late Fee Calculator' }
      : { url: `https://b${i}.example/blog/late-fees`, title: 'How late fees work' },
  );
const look = (site: Site, query: string, k: number, engine = 'Google, looked up by DataForSEO') =>
  library.write(site.id, 'serps', { [query]: { query, results: calculators(k), engine, at: NOW - DAY, looks: [] } });

describe('what one website has for the question', () => {
  test("Google's numbers, the searches it follows and the ones its lab found, in one list, each search once", async () => {
    const { site } = await owner();
    // The same search on two pages: all its times, and the page Google shows most.
    shown([
      { q: 'late fee calculator', page: `https://${site.domain}/blog/late-fees/`, shown: 300, place: 14.2 },
      { q: 'late fee calculator', page: `https://${site.domain}/`, shown: 60, place: 41 },
    ]);
    await library.write(site.id, 'tracked', [
      { keyword: 'Late Fee Calculator', addedAt: NOW, history: [] },
      { keyword: 'invoice terms', addedAt: NOW, history: [] },
    ]);
    await library.write(site.id, 'lab', {
      late: {
        seed: 'late',
        at: NOW,
        asked: 1,
        answered: 1,
        found: [{ text: 'how to calculate late fees', engines: ['google'], score: 9 }],
      },
    });
    await library.write(site.id, 'metrics', [
      {
        keyword: 'late fee calculator',
        volume: 1900,
        difficulty: 9,
        cpc: null,
        trend: [],
        source: 'Google Ads',
        at: NOW,
      },
    ]);
    const { plan, google: connected, own } = await buildPlan(site, NOW);
    expect([connected, own, plan.read, plan.wishes]).toEqual([true, 3, 3, 2]);
    expect(plan.ideas).toMatchObject([
      { id: 'calculator:fee late', shown: 360, volume: 1900, difficulty: 9, page: '/blog/late-fees', place: 14.2 },
    ]);
    expect(plan.ideas[0]!.searches.map((s) => s.q)).toEqual(['late fee calculator', 'how to calculate late fees']);
  });

  test("page one is Google's: what another search engine showed the owner's AI is not proof of it", async () => {
    const { site } = await owner();
    shown([{ q: 'late fee calculator', page: `https://${site.domain}/`, shown: 300, place: 40 }]);
    await look(site, 'late fee calculator', 0, 'Claude web search');
    expect((await buildPlan(site, NOW)).plan.ideas[0]!.seen).toBeNull();
    await look(site, 'late fee calculator', 7);
    expect((await buildPlan(site, NOW)).plan.ideas[0]!.seen).toMatchObject({ n: 7, of: 10, q: 'late fee calculator' });
    await look(site, 'late fee calculator', 1);
    expect((await buildPlan(site, NOW)).plan).toMatchObject({
      ideas: [],
      no: [{ q: 'late fee calculator', n: 1, why: 'other' }],
    });
  });

  test('a page that is the thing already, and a search for the site itself, are no ideas', async () => {
    const { site } = await owner('Fee Fox');
    shown([
      { q: 'late fee calculator', page: `https://${site.domain}/`, shown: 300, place: 40 },
      { q: 'fee fox calculator', page: `https://${site.domain}/`, shown: 900, place: 1 },
    ]);
    await db.run(
      "INSERT INTO audits (id, site_id, status, trigger, started_at, finished_at, pages_limit, summary) VALUES (?, ?, 'done', 'weekly', ?, ?, 500, '{}')",
      `b${n}-${stamp}`,
      site.id,
      NOW - DAY,
      NOW - DAY,
    );
    await db.run(
      'INSERT INTO audit_pages (audit_id, url, status, title) VALUES (?, ?, 200, ?)',
      `b${n}-${stamp}`,
      `https://${site.domain}/free/late-fee-calculator`,
      'Late fee calculator',
    );
    const { plan } = await buildPlan(site, NOW);
    expect([plan.ideas, plan.have]).toEqual([
      [],
      [
        {
          id: 'calculator:fee late',
          page: '/free/late-fee-calculator',
          q: 'late fee calculator',
          word: 'calculator',
          seen: null,
        },
      ],
    ]);
  });

  test('what rivals are found for counts when it is in reach and about this site, on its own Google', async () => {
    const { site } = await owner();
    const row = (q: string, place: number, difficulty: number, wants = 'buy') => ({
      q,
      place,
      move: 'same',
      url: `https://northwind.example/${place}`,
      title: q,
      seen: NOW - DAY,
      volume: 1000,
      cpc: null,
      competition: null,
      difficulty,
      wants,
      months: [],
      month: null,
    });
    await library.write(site.id, 'gaps', {
      at: 0,
      given: [{ name: 'Northwind', host: 'northwind.example' }],
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
    await library.write(
      site.id,
      'checks',
      ['Late payment: what to say', 'Payment reminder', 'Late fees on an invoice'].map((title, i) => ({
        page: `/p${i}`,
        status: 200,
        title,
        h1: '',
        links: [],
      })),
    );
    const hosts = {
      'northwind.example': {
        at: NOW,
        source: LABS_SOURCE,
        total: 9,
        rows: [
          row('late payment fee calculator', 3, 8),
          row('business name generator', 1, 20),
          row('payment calculator', 4, 88),
          row('northwind payment calculator', 1, 2),
          row('late fee checker', 27, 3),
          row('payment terms calculator', 2, 5, 'find'),
        ],
      },
    };
    await library.write(site.id, 'theirs', { market: '2840 en', hosts });
    const { plan, own } = await buildPlan(site, NOW);
    expect(own).toBe(4);
    expect(plan.ideas).toMatchObject([
      {
        name: 'late payment fee calculator',
        volume: 1000,
        difficulty: 8,
        rival: { host: 'northwind.example', name: 'Northwind', place: 3 },
      },
    ]);
    expect(plan.ideas).toHaveLength(1);
    // Another country's Google is another race.
    await library.write(site.id, 'theirs', { market: '2356 en', hosts });
    expect((await buildPlan(site, NOW)).own).toBe(0);
  });

  test('what the site itself was seen for counts when we bought it, and a list its AI sent stays out', async () => {
    const { site } = await owner();
    const own = {
      at: NOW,
      total: 1,
      rows: [
        {
          q: 'late fee calculator',
          place: 12,
          move: 'same',
          url: `https://${site.domain}/blog/late-fees`,
          title: '',
          seen: NOW,
          volume: 1900,
          cpc: null,
          competition: null,
          difficulty: 60,
          wants: 'buy',
          months: [],
          month: null,
        },
      ],
    };
    await library.write(site.id, 'theirs', {
      market: '2840 en',
      hosts: { [site.domain]: { ...own, source: LABS_SOURCE } },
    });
    expect((await buildPlan(site, NOW)).plan.ideas).toMatchObject([
      { name: 'late fee calculator', page: '/blog/late-fees', place: 12, rival: null },
    ]);
    // It may be Search Console's own list, and those words are never sent on to a supplier.
    await library.write(site.id, 'theirs', {
      market: '2840 en',
      hosts: { [site.domain]: { ...own, source: 'Search Console export (sent by your AI)' } },
    });
    expect((await buildPlan(site, NOW)).own).toBe(0);
  });

  test('nothing to go by is not "nothing to build"', async () => {
    const { site } = await owner();
    const facts = await buildPlan(site, NOW);
    expect(facts).toMatchObject({ google: false, own: 0, plan: { read: 0, ideas: [] } });
    expect(buildSaid(facts).next).toStartWith('There are no searches to go by yet.');
    shown([]);
    expect(buildSaid(await buildPlan(site, NOW)).next).toStartWith('No search near this site asks for a tool');
  });
});

const HTML = `<!doctype html><html><head><title>Late Fee Calculator | Acme</title><meta name="description" content="x"></head><body><nav><a href="/">Acme</a></nav><main><h1>Late fee calculator</h1>
<form><label for="a">Amount</label><input id="a" type="number" value="1200"><label for="d">Days late</label><input id="d" type="number" value="30"><button>Work it out</button></form>
<h2>How it is worked out</h2><p>The fee is the amount times the monthly rate, for each day late. For example, $1,200 paid 30 days late at 1.5% is $18.</p><p><a href="/pricing">See what Acme does with late invoices</a>, or read <a href="/blog/terms">about payment terms</a>.</p></main></body></html>`;
const web =
  (pages: Record<string, string>): Fetcher =>
  async (url) => ({
    status: url in pages ? 200 : 404,
    url,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: pages[url] ?? '',
    ms: 5,
    redirected: false,
  });

describe('checking the page once it is built', () => {
  test('opens the live page and says what passes, what to mend and why', async () => {
    const { site } = await owner();
    const open = web({
      [`https://${site.domain}/late-fee-calculator`]: HTML,
      [`https://${site.domain}/empty`]:
        '<html><head><title>Late fees</title></head><body><div id="root"></div></body></html>',
    });
    const good = await toolPage(site, { page: '/late-fee-calculator', search: 'late fee calculator' }, open);
    expect([good.verdict, good.reads_as, good.tests.filter((t) => t.verdict === 'fix')]).toEqual(['ready', 'tool', []]);
    expect(good.next).toStartWith('Ready.');
    const bad = await toolPage(site, { page: `https://www.${site.domain}/empty`, search: 'late fee calculator' }, open);
    expect(bad.verdict).toBe('fix');
    expect(bad.tests.find((t) => t.id === 'works')).toMatchObject({
      kind: 'must',
      verdict: 'fix',
      why: expect.stringContaining(`${TOOL_PAGES.inHtml} of the ${TOOL_PAGES.read} tools we read`),
    });
    expect(bad.next).toStartWith('Mend each `must`');
  });

  test('a page that is not there, or somebody else’s, is said plainly', async () => {
    const { site } = await owner();
    await expect(toolPage(site, { page: '/nope' }, web({}))).rejects.toThrow(
      "/nope didn't open (404). Put it live first, or check the address.",
    );
    await expect(toolPage(site, { page: 'https://other.example/x' }, web({}))).rejects.toThrow("other.example isn't");
  });
});

test("the owner's AI hears which rival is found for it, and how many small websites are", async () => {
  const { site } = await owner();
  shown([{ q: 'late fee calculator', page: `https://${site.domain}/`, shown: 300, place: 14 }]);
  await look(site, 'late fee calculator', 7);
  const { plan, ...rest } = await buildPlan(site, NOW);
  const idea = plan.ideas[0]!;
  // Without a map of the web nothing is said about sizes: a nought would read as "none of them is small".
  expect(buildSaid({ plan, ...rest }).ideas[0]!.page_one).not.toHaveProperty('on_a_smaller_website_than_this');
  const said = buildSaid({
    ...rest,
    plan: {
      ...plan,
      ideas: [
        {
          ...idea,
          smaller: 2,
          rival: { host: 'northwind.example', name: 'Northwind', place: 3, q: 'late fee calculator' },
        },
      ],
    },
  });
  expect(said.ideas[0]).toMatchObject({
    a_rival_is_found_for_it: { rival: 'northwind.example', place: 3, search: 'late fee calculator' },
    page_one: { tools: 7, of: 10, on_a_smaller_website_than_this: 2 },
  });
});

test("the owner's AI reads the ideas with the whole request, over the web, for its own site only", async () => {
  const { site, team, user } = await owner();
  shown([
    { q: 'late fee calculator', page: `https://${site.domain}/blog/late-fees`, shown: 300, place: 14 },
    { q: 'invoice number checker', page: `https://${site.domain}/`, shown: 90, place: 30 },
  ]);
  await look(site, 'late fee calculator', 7);
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const key = (await createApiKey(team.id, 'AI', 'read', user.id)).key;
  const tool = async (name: string, args: object) => {
    const r = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const text = await r.text();
    const line = text.startsWith('{')
      ? text
      : text
          .split('\n')
          .find((l) => l.startsWith('data: '))!
          .slice(6);
    return (JSON.parse(line) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  };
  const said = JSON.parse((await tool('what_to_build', { site: site.domain })).content[0]!.text);
  // The checker is only a guess nobody has looked at, and page one seldom shows one: it is not put forward.
  expect(said).toMatchObject({
    searches_that_wish_for_a_thing: 2,
    ideas: [
      {
        id: 'build:calculator:fee late',
        make: 'tool',
        put_it_on: '/blog/late-fees',
        page_one: { search: 'late fee calculator', tools: 7, of: 10 },
      },
    ],
  });
  expect(said.best).toMatchObject({ id: 'build:calculator:fee late', how: expect.stringContaining('above the text') });
  const other = await owner();
  expect((await tool('what_to_build', { site: other.site.domain })).isError).toBe(true);
  expect((await tool('check_tool_page', { site: other.site.domain, page: '/x' })).isError).toBe(true);
});

test('what stands there, in words', () => {
  expect(wordsOfKinds(['guide', 'guide', 'list', 'video', 'talk'])).toBe('2 articles, 1 list and 1 video');
  expect(wordsOfKinds(['shop'])).toBe('1 shop page');
  expect(wordsOfKinds([])).toBe('nothing');
});
