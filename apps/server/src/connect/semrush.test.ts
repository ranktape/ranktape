import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, kvGet } from '../db/app';
import { integrationFor, integrationHidden } from '../revenue/integrations';
import { keywordFrom, pathOf, readDueSemrush, semrushPages, setSemrushApi } from './semrush';

/** Bring your Semrush, against a stand-in Semrush that answers with the examples in Semrush's own v4 docs. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const asked: Array<{
  path: string;
  params: URLSearchParams;
  auth: string | null;
}> = [];
let refuse: number | null = null;
// The docs' own example answer for organic-search/keywords/monthly (seobook.com).
const DOCS_LIST = {
  meta: {
    request_id: '4fb1773ec2a8d61a0407f464599f897c',
    status_code: 200,
    success: true,
    url: 'seobook.com',
    effective_url: 'https://seobook.com',
    scope: 'ROOT_DOMAIN',
    country: 'US',
    device_type: 'DESKTOP',
    month: '2026-10',
    position_type: 'ORGANIC',
    limit: 10,
    offset: 0,
  },
  data: [
    {
      keyword: 'seo',
      position: 9,
      position_previous: 10,
      position_difference: 1,
      volume: 110000,
      cpc: { value: 14.82, currency: 'USD' },
      url: 'http://www.seobook.com/',
      traffic_percent: 17.53,
      traffic_cost_percent: 44.4,
      competition_density: 50,
      results: 0,
      trends: [81, 100],
      type: 'ORGANIC',
      traffic: 19283,
    },
    {
      keyword: 'seobook',
      position: 1,
      position_previous: 1,
      position_difference: 0,
      volume: 1300,
      cpc: { value: 4.54, currency: 'USD' },
      url: 'http://www.seobook.com/',
      traffic_percent: 5.52,
      traffic: 1040,
      type: 'ORGANIC',
    },
    {
      keyword: 'seo basics',
      position: 2,
      volume: 1600,
      url: 'http://www.seobook.com/learn-seo/seo-basics/',
      traffic: 210,
      type: 'ORGANIC',
    },
  ],
};
const standIn = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    asked.push({
      path: u.pathname,
      params: u.searchParams,
      auth: req.headers.get('authorization'),
    });
    if (refuse)
      return Response.json(
        {
          meta: { status_code: refuse },
          error: {
            code: refuse,
            message: 'API key is invalid',
            retryable: false,
          },
        },
        { status: refuse },
      );
    if (u.pathname.endsWith('/total'))
      return Response.json({
        meta: { status_code: 200, success: true, month: '2026-10' },
        data: { total: 15874 },
      });
    return Response.json(DOCS_LIST);
  },
});
beforeAll(() =>
  setSemrushApi(`http://localhost:${standIn.port}/apis/v4/domain-analytics/v1/organic-search/keywords/monthly`),
);
afterAll(() => {
  setSemrushApi(null);
  standIn.stop(true);
});
const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await work();
  } finally {
    console.error = was;
  }
};

async function workspace(tag: string) {
  const owner = await createUser({
    email: `sr-${tag}-${stamp}@example.com`,
    password: 'a long test password',
  });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({
    domain: `sr-${tag}-${stamp}.example.com`,
    teamId: team.id,
  });
  return { site, cookie: `rt_s=${await createSession(owner.id)}` };
}
const call = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      Cookie: cookie,
      Origin: config.appOrigin,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const KEY = 'sr4_0123456789abcdef0123456789';

describe('connecting Semrush', () => {
  test("one v4 key reads the month's searches once, the way Semrush's docs ask; the key stays encrypted", async () => {
    const w = await workspace('link');
    asked.length = 0;
    refuse = null;
    const r = await call(w.cookie, 'POST', `/api/sites/${w.site.id}/semrush`, {
      key: KEY,
      country: 'UK',
      device: 'MOBILE',
      size: 500,
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { link: unknown }).link).toMatchObject({
      country: 'gb',
      device: 'MOBILE',
      size: 500,
      month: '2026-10',
      total: 15874,
      status: 'ok',
    });
    expect(asked.map((a) => a.path.split('/').pop())).toEqual(['total', 'monthly']);
    for (const a of asked) {
      expect(a.auth).toBe(`Apikey ${KEY}`);
      // Semrush rejects "uk"; the UK is "gb". The whole site, organic results only.
      expect(
        Object.fromEntries(
          ['url', 'scope', 'country', 'device_type', 'position_type'].map((k) => [k, a.params.get(k)]),
        ),
      ).toEqual({
        url: w.site.domain,
        scope: 'ROOT_DOMAIN',
        country: 'GB',
        device_type: 'MOBILE',
        position_type: 'ORGANIC',
      });
    }
    expect(asked[1]!.params.get('limit')).toBe('500');
    const i = (await integrationFor(w.site.id, 'semrush'))!;
    expect(JSON.stringify(i.config)).not.toContain(KEY);
    expect(await integrationHidden(i.id, 'keyEnc')).toBe(KEY);
    expect((await kvGet<{ rows: unknown[] }>(`semrush:${w.site.id}`))!.rows).toHaveLength(3);

    // The card: Semrush's searches by the page that ranks. No ClickHouse in unit tests, so no visits yet.
    const g = (await (await quietly(async () => call(w.cookie, 'GET', `/api/sites/${w.site.id}/semrush`))).json()) as {
      pages: Array<{
        path: string;
        estimate: number;
        keywords: Array<{ keyword: string }>;
      }>;
    };
    expect(g.pages.map((p) => [p.path, p.estimate, p.keywords.map((k) => k.keyword)])).toEqual([
      ['/', 20323, ['seobook', 'seo']],
      ['/learn-seo/seo-basics', 210, ['seo basics']],
    ]);

    // A month isn't over: the loop doesn't spend the owner's units again.
    asked.length = 0;
    await readDueSemrush();
    expect(asked).toHaveLength(0);

    const gone = await call(w.cookie, 'DELETE', `/api/sites/${w.site.id}/semrush`);
    expect(gone.status).toBe(200);
    expect(await integrationFor(w.site.id, 'semrush')).toBeNull();
    expect(await kvGet(`semrush:${w.site.id}`)).toBeNull();
  });

  test('a key Semrush refuses: said plainly, and nothing is kept', async () => {
    const w = await workspace('refused');
    refuse = 401;
    const r = await quietly(async () =>
      call(w.cookie, 'POST', `/api/sites/${w.site.id}/semrush`, {
        key: KEY,
        country: 'us',
      }),
    );
    refuse = null;
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain("didn't accept this key: API key is invalid");
    expect(await integrationFor(w.site.id, 'semrush')).toBeNull();
  });

  test("what isn't a key or a country is refused before Semrush is asked", async () => {
    const w = await workspace('bad');
    asked.length = 0;
    for (const body of [{ key: 'short', country: 'us' }, { key: KEY, country: 'usa' }, { key: KEY }])
      expect((await call(w.cookie, 'POST', `/api/sites/${w.site.id}/semrush`, body)).status).toBe(400);
    expect(asked).toHaveLength(0);
  });
});

describe("reading Semrush's lines", () => {
  test('a line without a keyword or a position is left out; a first-month keyword has no previous position', () => {
    expect(keywordFrom({ position: 3 })).toBeNull();
    expect(keywordFrom({ keyword: 'x' })).toBeNull();
    expect(
      keywordFrom({
        keyword: 'seo basics',
        position: 2,
        volume: 1600,
        url: 'http://a.test/b/',
      }),
    ).toEqual({
      keyword: 'seo basics',
      position: 2,
      previous: null,
      volume: 1600,
      url: 'http://a.test/b/',
      traffic: 0,
      difficulty: null,
      intents: [],
    });
  });
  test('a page is its path, with or without the ending slash', () => {
    expect(pathOf('http://www.seobook.com/')).toBe('/');
    expect(pathOf('https://x.test/learn-seo/seo-basics/')).toBe('/learn-seo/seo-basics');
    expect(pathOf('https://x.test/a?b=1')).toBe('/a');
    expect(pathOf('not an address')).toBeNull();
  });
  test('pages are ordered by the visits Semrush expects, equal ones by path', async () => {
    const site = { id: 'none', domain: 'x.test' } as never;
    const row = (keyword: string, url: string, traffic: number) => ({
      keyword,
      position: 1,
      previous: null,
      volume: 10,
      url,
      traffic,
      difficulty: null,
      intents: [],
    });
    const pages = await quietly(() =>
      semrushPages(site, {
        month: '2026-10',
        read_at: 0,
        total: 3,
        rows: [row('b', 'https://x.test/b', 5), row('a', 'https://x.test/a', 5), row('c', 'https://x.test/c', 9)],
      }),
    );
    expect(pages.map((p) => p.path)).toEqual(['/c', '/a', '/b']);
  });
});
