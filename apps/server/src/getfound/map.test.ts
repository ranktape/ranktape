import { describe, expect, test } from 'bun:test';
import type { Fetcher } from '@ranktape/engine';
import { rings } from '../analytics/standing';
import { createApp } from '../app';
import { config } from '../config';
import { createSite, db, type Site } from '../db/app';
import { cacheAccessToken } from '../gsc/gsc';
import { discover } from '../growth/indexnow';
import { allowedBy, ROBOTS } from '../lib/robots';
import { saveIntegration } from '../revenue/integrations';
import { answerOf, take, toAsk } from './life';
import { pagesInGoogle } from './agent';
import type { PageFacts } from './gate';
import { askAbout, handOver, keepGate, keepMap, keepMaps, mapView, takeBack, turn } from './map';
import { linksIn, looksPrivate, mapXml, open, printOf, type MapPage } from './pages';

/**
 * The map nobody has to make, against a website and a Google that answer as their references say. This Google
 * does what the real one does and a mock usually doesn't: it opens our page to look for its tag, takes a map
 * from another address only from someone who owns both, and reads the map it was given.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const NOW = Date.UTC(2026, 11, 23, 12);
const DAY = 86_400_000;

// a website
type Answer = { status?: number; html?: string; to?: string; headers?: Record<string, string> };
function website(domain: string, pages: Record<string, Answer | string>) {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url) => {
    const u = new URL(url);
    asked.push(u.pathname);
    const p = pages[u.pathname];
    const a: Answer = typeof p === 'string' ? { html: p } : (p ?? { status: 404 });
    return {
      status: a.status ?? 200,
      url: a.to ? new URL(a.to, url).href : url,
      headers: new Headers({ 'content-type': 'text/html', ...a.headers }),
      text: a.html ?? '',
      ms: 1,
      redirected: Boolean(a.to),
      truncated: false,
    };
  };
  return { pages, asked, fetcher, domain };
}
const link = (...to: string[]) => to.map((t) => `<a class="x" href="${t}">read</a>`).join('');

// Google
type State = Record<string, unknown>;
function google(domain: string, o: { level?: string; scopes?: 'read' | 'all' } = {}) {
  const TAG = 'tAg_-1234567890abcdefghijklmnop';
  const owned = new Map([[`sc-domain:${domain}`, o.level ?? 'siteOwner']]);
  const proven = new Set<string>();
  const maps = new Map<string, string>();
  const calls: string[] = [];
  /** what it says about each page */
  const says: Record<string, State> = {};
  let questions = 0;
  const g = {
    owned,
    maps,
    calls,
    says,
    get questions() {
      return questions;
    },
    most: Infinity,
    fetch: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push(`${method} ${decodeURIComponent(url)}`);
      const no = (status: number, message = 'no') => Response.json({ error: { code: status, message } }, { status });
      if (url.includes('/siteVerification/')) {
        if (o.scopes === 'read') return no(403, 'Request had insufficient authentication scopes.');
        if (url.endsWith('/token'))
          return Response.json({ method: 'META', token: `<meta name="google-site-verification" content="${TAG}" />` });
        // It comes and looks, as Google does.
        const seen = await app.request(new URL(body.site.identifier).pathname);
        const html = await seen.text();
        if (seen.status !== 200 || !html.slice(0, html.indexOf('</head>')).includes(`content="${TAG}"`))
          return no(400, 'The necessary verification token could not be found on your site.');
        proven.add(body.site.identifier);
        return Response.json({ id: encodeURIComponent(body.site.identifier), site: body.site });
      }
      if (url.includes('urlInspection')) {
        if (++questions > g.most) return no(429, 'Quota exceeded');
        return Response.json({
          inspectionResult: {
            indexStatusResult: says[new URL(body.inspectionUrl).pathname] ?? {
              verdict: 'NEUTRAL',
              coverageState: 'URL is unknown to Google',
            },
          },
        });
      }
      const [, property, file] = /\/webmasters\/v3\/sites\/([^/]+)(?:\/sitemaps\/(.+))?$/.exec(url) ?? [];
      const where = decodeURIComponent(property ?? '');
      if (file) {
        if (!owned.has(where)) return no(403);
        const at = decodeURIComponent(file);
        if (method === 'PUT') {
          if (!at.startsWith(where)) return no(400, 'not in this property');
          maps.set(at, await (await app.request(new URL(at).pathname)).text());
          return new Response(null, { status: 204 });
        }
        return maps.has(at) ? Response.json({ path: at, lastDownloaded: new Date(NOW).toISOString() }) : no(404);
      }
      if (method === 'PUT')
        return proven.has(where) ? (owned.set(where, 'siteOwner'), new Response(null, { status: 204 })) : no(403);
      if (method === 'DELETE') return owned.delete(where) ? new Response(null, { status: 204 }) : no(404);
      return owned.has(where) ? Response.json({ siteUrl: where, permissionLevel: owned.get(where) }) : no(404);
    }) as unknown as typeof fetch,
    /** Would Google take this map's pages? Only from someone who owns our address and the website, both. */
    takes: () =>
      [...maps]
        .filter(
          ([at]) =>
            owned.get(at.replace(/sitemap\.xml$/, '')) === 'siteOwner' &&
            owned.get(`sc-domain:${domain}`) === 'siteOwner',
        )
        .flatMap(([, xml]) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!)),
  };
  return g;
}

let n = 0;
async function site(): Promise<Site> {
  return createSite({ domain: `map-${++n}-${Date.now().toString(36)}.com`, timezone: 'UTC' });
}
async function connect(s: Site, canSubmit = true) {
  const i = await saveIntegration(s.id, 'gsc', {
    secret: 'refresh',
    config: { via: 'oauth', property: `sc-domain:${s.domain}`, properties: [], canSubmit },
  });
  cacheAccessToken(i.id, 'token', 3600);
}
/** What ClickHouse would say: pages opened by so many people, and pages Google showed. */
const house = (people: Record<string, number> = {}, shown: string[] = []) =>
  (async (sql: string) =>
    sql.includes('m_people')
      ? Object.entries(people).map(([m_path, m_people]) => ({ m_path, m_people }))
      : shown.map((m_page) => ({ m_page }))) as never;
const keep = (
  s: Site,
  w: ReturnType<typeof website>,
  o: { now?: number; people?: Record<string, number>; shown?: string[] } = {},
) =>
  keepMap(s, {
    fetcher: w.fetcher,
    now: o.now ?? NOW,
    origin: `https://${s.domain}/`,
    house: house(o.people, o.shown),
  });
const inMap = async (s: Site) => {
  const row = (await db.get<{ key: string }>('SELECT key FROM site_maps WHERE site_id = ?', s.id))!;
  // Another key asks past the ten minutes a map is remembered: keepMap forgets it on every change.
  const res = await app.request(`/map/${row.key}/sitemap.xml`);
  return res.status === 200
    ? [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname)
    : res.status;
};

describe('what gets a page into Google, learned from the site itself', () => {
  test('24 pages, and Google keeps those that others link to: the site is read, asked about, and told so', async () => {
    const s = await site();
    // Each page speaks of its own thing; the first 14 are linked from three more pages, the other 10 only
    // from the list.
    const names = Array.from({ length: 24 }, (_, k) => `/guide-${k}`);
    const said = (k: number) => Array.from({ length: 220 }, (_, i) => `word${k}x${i}`).join(' ');
    const pages: Record<string, string> = {
      '/': `<h1>Home</h1>${link('/all')}`,
      '/all': `<h1>All guides</h1>${link(...names)}`,
    };
    for (const [k, p] of names.entries())
      pages[p] =
        `<title>Guide ${k} about ${k % 2 ? 'kettles' : 'teapots'}</title><p>${said(k)}</p>${link(...[1, 2, 3].map((d) => names[(k + d) % 14]!))}`;
    const w = website(s.domain, pages);
    const facts = new Map<string, PageFacts>();
    const both = (async (sql: string) =>
      sql.includes('f_path') ? [...facts.values()].map((f) => ({ ...f, f_path: f.path })) : []) as never;
    await keepMap(s, {
      fetcher: w.fetcher,
      now: NOW,
      origin: `https://${s.domain}/`,
      house: both,
      keepFacts: async (_, list) => list.forEach((f) => facts.set(f.path, f)),
    });
    expect(facts.size).toBe(26);

    // Before Google has said anything, there is nothing to compare.
    expect(await keepGate(s, { house: both, now: NOW })).toBeNull();
    const g = google(s.domain);
    await connect(s);
    for (const [k, p] of ['/', '/all', ...names].entries())
      g.says[p] =
        k < 16
          ? { verdict: 'PASS', coverageState: 'Submitted and indexed' }
          : {
              verdict: 'NEUTRAL',
              coverageState: 'Crawled - currently not indexed',
              lastCrawlTime: '2026-12-20T00:00:00Z',
            };
    await askAbout(s, { google: g.fetch, now: NOW });
    await keepGate(s, { house: both, now: NOW });

    const v = (await mapView(s, NOW))!.gate!;
    expect([v.what, v.with, v.without]).toEqual(['links', { kept: 14, of: 14 }, { kept: 1, of: 11 }]);
    expect(v.pages.map((p) => p.path).sort()).toEqual(names.slice(14).sort());
    // Asked to link: pages about the same thing that Google keeps.
    for (const p of v.pages) {
      const mine = Number(p.path.split('-')[1]) % 2;
      expect(p.from!.length).toBe(3);
      for (const f of p.from!)
        expect([f, Number(f.split('-')[1]) % 2, Number(f.split('-')[1]) < 14]).toEqual([f, mine, true]);
    }
    expect(await pagesInGoogle(s, NOW)).toMatchObject({
      what_gets_in: { rule: `${v.sides[0]}: 14 of 14 kept. Fewer: 1 of 11 kept.` },
    });

    // Google keeps them all: the old rule is gone, not left standing.
    for (const p of names) g.says[p] = { verdict: 'PASS', coverageState: 'Submitted and indexed' };
    await askAbout(s, { google: g.fetch, now: NOW + 3 * DAY });
    await keepGate(s, { house: both, now: NOW + 3 * DAY });
    expect((await mapView(s, NOW + 3 * DAY))!.gate).toBeNull();
  });
});

describe('which pages go on a public list', () => {
  test('an address that belongs to one person, or opens a door, never does', () => {
    for (const p of [
      '/share/3f9c2b7ae01d4c55',
      '/invite/eyJhbGciOiJIUzI1NiJ9',
      '/u/maya@bluekettle.com',
      '/u/maya%40bluekettle.com',
      '/doc/550e8400-e29b-41d4-a716-446655440000',
      '/invoice/1048213',
      '/reset/aB3xK9mQ2pL7vN4t',
      '/f/%E0%A4%A',
      '/k/abcdefghijklmnopqrstuvwxyzabcdefgh',
    ])
      expect([p, looksPrivate(p)]).toEqual([p, true]);
    for (const p of [
      '/',
      '/pricing',
      '/blog/how-to-index-a-new-website-in-2026',
      '/blog/2026/12/first-post',
      '/products/blue-kettle-1500ml',
      '/docs/v2/getting_started',
      '/h%C3%B4tel',
      '/internationalization',
      '/a/b/c',
    ])
      expect([p, looksPrivate(p)]).toEqual([p, false]);
  });

  test('links are read from the page, on this site only', () => {
    expect(
      linksIn(
        `<a href="/a">x</a><a href='b?x=1#y'>x</a><a href=/c>x</a><a href="https://other.com/d">x</a><a href="mailto:x@y.z">x</a><a href="/logo.png">x</a><a href="/account">x</a><link href="/e">`,
        'https://s.com/blog/',
      ),
    ).toEqual(['/a', '/blog/b', '/c']);
  });

  test('what a page answers a stranger decides', async () => {
    const w = website('s.com', {
      '/ok': '<p>hi</p>',
      '/hid': '<meta name="robots" content="noindex">',
      '/head': { headers: { 'x-robots-tag': 'noindex' } },
      '/old': { to: '/new' },
      '/copy': '<link rel="canonical" href="https://s.com/ok">',
      '/self': '<link rel="canonical" href="https://s.com/self/">',
      '/down': { status: 503 },
      '/file': { headers: { 'content-type': 'application/pdf' } },
      '/www': { to: 'https://www.s.com/www' },
    });
    const is = async (p: string) => (await open(`https://s.com${p}`, w.fetcher)).is;
    expect(
      await Promise.all(['/ok', '/hid', '/head', '/old', '/copy', '/self', '/down', '/file', '/none', '/www'].map(is)),
    ).toEqual(['ok', 'hidden', 'hidden', 'moved', 'double', 'ok', 'broken', 'hidden', 'broken', 'ok']);
  });

  test('a print of the words: new words change it, code and moving numbers do not', () => {
    const p = printOf('<script>a()</script><h1>Kettles</h1><p>12 people here</p>');
    expect(printOf('<script nonce="z">b()</script><h1 class="n">Kettles</h1> <p>98 people here</p><!-- x -->')).toBe(p);
    expect(printOf('<h1>Teapots</h1><p>12 people here</p>')).not.toBe(p);
  });
});

describe('the map keeps itself', () => {
  test('from links, from Google, and from pages people open that no crawler sees', async () => {
    const s = await site();
    const w = website(s.domain, {
      '/': link('/a', '/hidden'),
      '/a': link('/deep/b'),
      '/deep/b': 'x',
      '/hidden': '<meta name="robots" content="noindex">',
      '/spa': 'x',
      '/two': 'x',
      '/share/3f9c2b7ae01d4c55': 'x',
      '/shown': 'x',
      '/gone': { status: 404 },
    });
    const r = await keep(s, w, {
      people: { '/spa': 9, '/two': 2, '/share/3f9c2b7ae01d4c55': 40, '/gone': 5 },
      shown: [`${s.domain}/shown`, `blog.${s.domain}/x`],
    });
    expect(r).toMatchObject({ count: 5, changed: true, down: false });
    expect(await inMap(s)).toEqual(['/', '/spa', '/a', '/deep/b', '/shown']);
    // The private link was not even opened.
    expect(w.asked).not.toContain('/share/3f9c2b7ae01d4c55');
    expect((await keep(s, w, { now: NOW + 1000 }))?.changed).toBe(false);
  });

  test('a part the owner marked as their app stays out, whoever opens it', async () => {
    const s = await site();
    s.settings.watch = {
      areas: [{ where: '/studio', role: 'Users', count: true, rec: false }],
      roles: [],
      at: 1,
    } as never;
    const w = website(s.domain, { '/': link('/studio/new', '/pricing'), '/pricing': 'x', '/studio/new': 'x' });
    await keep(s, w, { people: { '/studio/board': 50 } });
    expect(await inMap(s)).toEqual(['/', '/pricing']);
  });

  test('an outage never empties it', async () => {
    const s = await site();
    const pages: Record<string, Answer | string> = {
      '/': link('/a', '/b', '/c', '/d'),
      '/a': 'a',
      '/b': 'b',
      '/c': 'c',
      '/d': 'd',
    };
    const w = website(s.domain, pages);
    await keep(s, w);
    for (const p of Object.keys(pages)) pages[p] = { status: 502 };
    expect(await keep(s, w, { now: NOW + 8 * DAY })).toMatchObject({ down: true, count: 5 });
    pages['/'] = link('/a', '/b', '/c', '/d');
    expect(await keep(s, w, { now: NOW + 9 * DAY })).toMatchObject({ down: true, count: 5 });
    expect((await inMap(s)) as string[]).toHaveLength(5);
    // A page that is really gone leaves.
    Object.assign(pages, { '/a': 'a', '/b': 'b', '/c': 'c', '/d': { status: 404 } });
    await keep(s, w, { now: NOW + 10 * DAY });
    expect(await inMap(s)).toEqual(['/', '/a', '/b', '/c']);
  });

  test('a small website whose home page is down keeps its map, and is looked at again in an hour', async () => {
    const s = await site();
    const pages: Record<string, Answer | string> = { '/': link('/a'), '/a': 'a' };
    const w = website(s.domain, pages);
    await keep(s, w);
    pages['/'] = { status: 500 };
    pages['/a'] = { status: 404 };
    expect(await keep(s, w, { now: NOW + 20 * DAY })).toMatchObject({ down: true, count: 2 });
    expect(await inMap(s)).toEqual(['/', '/a']);
    expect(
      Number((await db.get<{ built_at: number }>('SELECT built_at FROM site_maps WHERE site_id = ?', s.id))!.built_at),
    ).toBe(NOW + 19 * DAY + 3_600_000);
  });

  test('a date only for words we saw change, and none for a page that changes by itself', async () => {
    const s = await site();
    const pages: Record<string, string> = { '/': link('/a', '/clock'), '/a': 'one', '/clock': 'aa' };
    const w = website(s.domain, pages);
    await keep(s, w);
    const xml = async () =>
      (
        await app.request(
          `/map/${(await db.get<{ key: string }>('SELECT key FROM site_maps WHERE site_id = ?', s.id))!.key}/sitemap.xml`,
        )
      ).text();
    expect(await xml()).not.toContain('lastmod');
    for (let i = 1; i <= 3; i++) {
      pages['/clock'] = 'b'.repeat(i);
      if (i === 2) pages['/a'] = 'two';
      await keep(s, w, { now: NOW + i * 8 * DAY });
    }
    const x = await xml();
    expect(x).toContain(`<loc>https://${s.domain}/a</loc><lastmod>2027-01-08</lastmod>`);
    expect(x).toContain(`<loc>https://${s.domain}/clock</loc></url>`);
  });

  test('a page somebody opens for the first time is found through the page above it, the same day', async () => {
    const s = await site();
    const pages: Record<string, string> = { '/': link('/blog'), '/blog': link('/blog/one'), '/blog/one': 'x' };
    const w = website(s.domain, pages);
    await keep(s, w);
    pages['/blog'] = link('/blog/one', '/blog/two');
    pages['/blog/two'] = 'x';
    await discover(s, new URL(`https://${s.domain}/blog/two`));
    await Bun.sleep(20);
    expect(
      (await db.get<{ stale_at: number }>('SELECT stale_at FROM site_maps WHERE site_id = ?', s.id))?.stale_at,
    ).toBeGreaterThan(0);
    await keep(s, w, { now: Date.now() });
    expect(await inMap(s)).toContain('/blog/two');
  });
});

describe('into Google, with nothing on their website', () => {
  test('one yes: our address is made theirs, the map goes there, and the website is only ever read', async () => {
    const s = await site();
    const w = website(s.domain, { '/': link('/a'), '/a': 'x' });
    const g = google(s.domain);
    await connect(s);
    await turn(s, { fetcher: w.fetcher, now: NOW, origin: `https://${s.domain}/`, house: house(), google: g.fetch });
    expect(g.takes().sort()).toEqual([`https://${s.domain}/`, `https://${s.domain}/a`]);
    const sent = () => g.calls.filter((c) => c.startsWith('PUT') && c.includes('/sitemaps/')).length;
    await turn(s, {
      fetcher: w.fetcher,
      now: NOW + DAY,
      origin: `https://${s.domain}/`,
      house: house(),
      google: g.fetch,
    });
    expect(sent()).toBe(1);
    w.pages['/'] = link('/a', '/b');
    w.pages['/b'] = 'x';
    await turn(s, {
      fetcher: w.fetcher,
      now: NOW + 2 * DAY,
      origin: `https://${s.domain}/`,
      house: house(),
      google: g.fetch,
    });
    expect(sent()).toBe(2);
    expect(g.calls.filter((c) => c.includes('webResource')).length).toBe(1);
    expect(g.takes()).toContain(`https://${s.domain}/b`);
    expect((await mapView(s, NOW + 2 * DAY))?.google).toMatchObject({ state: 'sent', read: NOW });
  });

  test('a guest of the property is told so, and nothing is made', async () => {
    const s = await site();
    const g = google(s.domain, { level: 'siteFullUser' });
    await connect(s);
    await keep(s, website(s.domain, { '/': 'x' }));
    expect(await handOver(s, { google: g.fetch, now: NOW })).toBe('not_owner');
    expect(g.calls.some((c) => c.startsWith('PUT') || c.startsWith('POST'))).toBe(false);
    expect((await mapView(s, NOW))?.google).toMatchObject({ state: 'trouble', says: expect.stringContaining('guest') });
  });

  test('without the yes to prove, it asks for it; reading alone asks for nothing', async () => {
    const s = await site();
    const g = google(s.domain, { scopes: 'read' });
    await connect(s);
    await keep(s, website(s.domain, { '/': 'x' }));
    expect(await handOver(s, { google: g.fetch, now: NOW })).toBe('permission');
    await connect(s, false);
    g.calls.length = 0;
    expect(await handOver(s, { google: g.fetch, now: NOW })).toBe('no_google');
    expect(g.calls).toEqual([]);
  });

  test('a website whose own sitemap has every page is left alone; one that misses a page is not', async () => {
    const s = await site();
    const g = google(s.domain);
    await connect(s);
    await keep(s, website(s.domain, { '/': link('/a'), '/a': 'x' }));
    const own = (paths: string[]) =>
      db.run(
        'INSERT INTO grow_sitemap (site_id, result, finished_at) VALUES (?, ?, ?) ON CONFLICT (site_id) DO UPDATE SET result = excluded.result',
        s.id,
        JSON.stringify({
          state: 'done',
          found: true,
          total: paths.length,
          pages: paths.map((path) => ({ path, state: 'ok' })),
          google: {},
        }),
        NOW,
      );
    await own(['/', '/a/']);
    expect(await handOver(s, { google: g.fetch, now: NOW })).toBe('own_list');
    await own(['/']);
    expect(await handOver(s, { google: g.fetch, now: NOW })).toBe('sent');
  });

  test('disconnected, our address is theirs no more', async () => {
    const s = await site();
    const g = google(s.domain);
    await connect(s);
    await keep(s, website(s.domain, { '/': 'x' }));
    await handOver(s, { google: g.fetch, now: NOW });
    expect(g.owned.size).toBe(2);
    await takeBack(s.id, g.fetch);
    expect([...g.owned.keys()]).toEqual([`sc-domain:${s.domain}`]);
    const { key } = (await db.get<{ key: string }>('SELECT key FROM site_maps WHERE site_id = ?', s.id))!;
    expect(await (await app.request(`/map/${key}/`)).text()).not.toContain('google-site-verification');
  });

  test('our address: open to search engines, never a result, nothing at a made-up or deleted one', async () => {
    const s = await site();
    await keep(s, website(s.domain, { '/': 'x' }));
    const { key } = (await db.get<{ key: string }>('SELECT key FROM site_maps WHERE site_id = ?', s.id))!;
    const res = await app.request(`/map/${key}/sitemap.xml`);
    expect([res.status, res.headers.get('content-type'), res.headers.get('x-robots-tag')]).toEqual([
      200,
      'application/xml; charset=utf-8',
      'noindex',
    ]);
    expect(allowedBy(ROBOTS, `/map/${key}/sitemap.xml`)).toBe(true);
    for (const bad of ['nope', 'x'.repeat(16), "'%20OR%201=1"])
      expect((await app.request(`/map/${bad}/sitemap.xml`)).status).toBe(404);
    await db.run('UPDATE sites SET deleted_at = ? WHERE id = ?', NOW, s.id);
    expect((await app.request(`/map/${key}/`)).status).toBe(404);
  });
});

describe("a page's life in Google", () => {
  const U = 'https://s.com/a';
  test('its enums decide, not its words', () => {
    const at = '2026-12-20T10:00:00Z';
    const of = (r: Parameters<typeof answerOf>[1]) => {
      const a = answerOf(U, r);
      return [a.stage, a.stop];
    };
    expect(of({ verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: at })).toEqual(['kept', null]);
    expect(of({ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' })).toEqual(['unknown', null]);
    expect(of({ verdict: 'NEUTRAL', coverageState: 'Discovered - currently not indexed' })).toEqual(['known', null]);
    expect(
      of({
        verdict: 'NEUTRAL',
        coverageState: 'Crawled - currently not indexed',
        lastCrawlTime: at,
        pageFetchState: 'SUCCESSFUL',
        googleCanonical: U + '/',
      }),
    ).toEqual(['read', null]);
    expect(of({ verdict: 'NEUTRAL', indexingState: 'BLOCKED_BY_META_TAG', lastCrawlTime: at })).toEqual([
      'stopped',
      'noindex',
    ]);
    expect(of({ verdict: 'NEUTRAL', robotsTxtState: 'DISALLOWED' })).toEqual(['stopped', 'robots']);
    expect(of({ verdict: 'FAIL', pageFetchState: 'SOFT_404', lastCrawlTime: at })).toEqual(['stopped', 'empty']);
    expect(
      of({
        verdict: 'NEUTRAL',
        pageFetchState: 'SUCCESSFUL',
        googleCanonical: 'https://s.com/b',
        userCanonical: U,
        lastCrawlTime: at,
      }),
    ).toEqual(['stopped', 'double']);
  });

  test('who is asked about first: the new, then the not kept, then the kept, and never the same one twice a day', () => {
    const p = (path: string, o: Partial<MapPage> = {}): MapPage => ({
      path,
      by: [],
      people: 0,
      since: 0,
      is: 'ok',
      at: 1,
      ...o,
    });
    const g = (stage: 'kept' | 'read', days: number) => ({
      google: { stage, said: '', asked: NOW - days * DAY, read: null },
    });
    const pages = [
      p('/kept-old', g('kept', 8)),
      p('/kept-loved', { ...g('kept', 3), people: 5 }),
      p('/kept-new', g('kept', 3)),
      p('/read', g('read', 2)),
      p('/read-today', g('read', 0.5)),
      p('/new'),
      p('/broken', { is: 'broken' }),
      p('/was-kept', { is: 'broken', ...g('kept', 8) }),
    ];
    expect(toAsk(pages, NOW, 10).map((x) => x.path)).toEqual([
      '/new',
      '/read',
      '/kept-old',
      '/was-kept',
      '/kept-loved',
    ]);
    expect(toAsk(pages, NOW, 1).map((x) => x.path)).toEqual(['/new']);
  });

  test('a page that left Google is told with its reason and the release in between', async () => {
    const s = await site();
    const w = website(s.domain, { '/': link('/a', '/b'), '/a': 'x', '/b': 'x' });
    const g = google(s.domain);
    await connect(s);
    await keep(s, w);
    for (const p of ['/', '/a', '/b'])
      g.says[p] = { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-22T00:00:00Z' };
    expect(await askAbout(s, { google: g.fetch, now: NOW })).toMatchObject({ asked: 3 });
    for (const [id, at, message] of [
      ['before', NOW - DAY, 'Before'],
      ['broke', NOW + 2 * DAY, 'New header\n\nlong'],
      ['later', NOW + 3 * DAY, 'Later'],
      ['after', NOW + 9 * DAY, 'After'],
    ] as const)
      await db.run(
        'INSERT INTO deploys (id, site_id, source, message, at) VALUES (?, ?, ?, ?, ?)',
        `${s.id}-${id}`,
        s.id,
        'manual',
        message,
        at,
      );
    g.says['/a'] = {
      verdict: 'NEUTRAL',
      coverageState: "Excluded by 'noindex' tag",
      indexingState: 'BLOCKED_BY_META_TAG',
      lastCrawlTime: '2026-12-26T00:00:00Z',
    };
    await askAbout(s, { google: g.fetch, now: NOW + 8 * DAY });
    const v = (await mapView(s, NOW + 8 * DAY))!;
    expect(v.stages).toMatchObject({ kept: 2, stopped: 1 });
    expect(v.left).toEqual([
      {
        path: '/a',
        at: NOW + 8 * DAY,
        from: NOW,
        why: 'The page itself says "don\'t list me"',
        fix: 'Take the noindex tag (or the X-Robots-Tag header) off this page.',
        release: { says: 'New header', at: NOW + 2 * DAY },
      },
    ]);
    // "Pages Google has" on Home is this map's own count, never another list's: the demo said 10 of 12 there
    // and 22 of 35 here.
    expect((await rings(s)).pages).toEqual({ listed: 2, of: 3 });
    // Told once: with its way back, and not again among the pages held back.
    expect(v.held).toEqual([]);
    // The owner's AI hears the same, with the release said as "in between", never as the cause.
    expect(await pagesInGoogle(s, NOW + 8 * DAY)).toMatchObject({
      pages: 3,
      asked_google_about: 3,
      in_google: 2,
      stopped: 1,
      held_back: [],
      left_google: [
        {
          page: '/a',
          why: 'The page itself says "don\'t list me"',
          fix: expect.stringContaining('noindex'),
          release_in_between: { what: 'New header' },
        },
      ],
    });
    // Back in: it left nothing behind but its history.
    g.says['/a'] = { verdict: 'PASS', coverageState: 'Submitted and indexed' };
    await askAbout(s, { google: g.fetch, now: NOW + 10 * DAY });
    const back = (await mapView(s, NOW + 10 * DAY))!;
    expect([back.left, back.joined, back.stages.kept]).toEqual([[], 1, 3]);
  });

  test("Google's daily limit is respected, and when it says enough, it is enough", async () => {
    const s = await site();
    const names = Array.from({ length: 30 }, (_, i) => `/p-${String.fromCharCode(97 + (i % 26))}${i > 25 ? 'x' : ''}`);
    const w = website(s.domain, { '/': link(...names), ...Object.fromEntries(names.map((p) => [p, 'x'])) });
    const g = google(s.domain);
    await connect(s);
    await keep(s, w);
    g.most = 7;
    await askAbout(s, { google: g.fetch, now: NOW });
    expect(g.questions).toBeLessThanOrEqual(10);
    expect((await mapView(s, NOW))!.stages).toMatchObject({ unknown: 7, unasked: 24 });
    await db.run("UPDATE site_maps SET asked = 800, asked_day = '2026-12-23' WHERE site_id = ?", s.id);
    const before = g.questions;
    await askAbout(s, { google: g.fetch, now: NOW + 1000 });
    expect(g.questions).toBe(before);
  });

  test('the same answer twice is no move', () => {
    const p: MapPage = { path: '/a', by: [], people: 0, since: 0, is: 'ok', at: 1 };
    const kept = answerOf(U, { verdict: 'PASS', coverageState: 'Submitted and indexed' });
    expect(take(p, kept, 1)).toMatchObject({ was: 'new', now: 'kept' });
    expect(take(p, kept, 2)).toBeNull();
  });
});

test("everyone gets a turn a day; a website on somebody's own computer is never opened", async () => {
  const [a, b] = [
    await site(),
    await createSite({ domain: `map-own-${Date.now().toString(36)}.localhost`, timezone: 'UTC' }),
  ];
  const w = website(a.domain, { '/': 'x' });
  await db.run('UPDATE site_maps SET built_at = ?', NOW);
  const others = await db.all<{ id: string }>(
    'SELECT id FROM sites WHERE id <> ? AND id <> ? AND id NOT IN (SELECT site_id FROM site_maps)',
    a.id,
    b.id,
  );
  for (const o of others)
    await db.run(
      'INSERT INTO site_maps (site_id, key, built_at) VALUES (?, ?, ?)',
      o.id,
      `other-${o.id}`.slice(0, 40),
      NOW,
    );
  const d = { fetcher: w.fetcher, house: house(), tired: () => false };
  // A server with its hands full opens nobody's pages, and nobody loses their turn by it.
  expect([await keepMaps(NOW, { ...d, tired: () => true }), w.asked.length]).toEqual([0, 0]);
  expect(await keepMaps(NOW, d)).toBe(1);
  expect(w.asked.length).toBeGreaterThan(0);
  expect(await keepMaps(NOW + 1000, d)).toBe(0);
  expect(await keepMaps(NOW + DAY + 2000, d)).toBeGreaterThanOrEqual(1);
});

test('the map is what the sitemaps protocol says: whole addresses, escaped, home first', () => {
  const xml = mapXml(
    'https://s.com/x',
    [
      { path: '/a&b', is: 'ok' },
      { path: '/', is: 'ok' },
      { path: '/no', is: 'moved' },
    ].map((p) => ({ by: [], people: 0, since: 0, at: 1, ...p })) as MapPage[],
  );
  expect([...xml.matchAll(/<loc>([^<]+)/g)].map((m) => m[1])).toEqual(['https://s.com/', 'https://s.com/a&amp;b']);
  expect(config.mapUrl.startsWith('http')).toBe(true);
});
