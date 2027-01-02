import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FetchResult, Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-find-'));

const { createSite } = await import('../db/app');
const { findAreas, meaning, modelOf, routesIn } = await import('./find');

/** A pretend website: each address answers what the map says; anything else is "not found". */
function fakeSite(pages: Record<string, Partial<FetchResult> & { text?: string }>): {
  fetcher: Fetcher;
  asked: string[];
} {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url, o = {}) => {
    asked.push(url + (o.manual ? ' (manual)' : ''));
    const p = pages[url];
    return {
      status: p?.status ?? 404,
      url,
      headers: p?.headers ?? new Headers(),
      text: p?.text ?? '',
      ms: 1,
      redirected: false,
    };
  };
  return { fetcher, asked };
}

describe('what a word means', () => {
  test('app and role words become areas; ordinary pages stay the public website', () => {
    expect(meaning('admin')).toEqual({ kind: 'staff', role: 'Admins' });
    expect(meaning('Seller')).toEqual({ kind: 'role', role: 'Sellers' });
    expect(meaning('dashboard')).toEqual({ kind: 'app', role: 'Signed-in users' });
    expect(meaning('login')).toEqual({ kind: 'signin', role: 'Signing in' });
    for (const w of ['blog', 'pricing', 'docs', 'about', 'api', 'static', 'admins-guide'])
      expect(meaning(w)).toBeNull();
  });

  test("an app's code names its routes, even the ones no page links to", () => {
    const js =
      'n("/dashboard/projects");const r=[{path:"/admin",children:[{path:"seller"}]}];fetch("/api/x");x=`/vendor/${id}`;y="/blog/a";z="/_next/x.js"';
    expect([...routesIn(js)].sort()).toEqual(['admin', 'dashboard', 'seller', 'vendor']);
  });

  test("the home page's own words say what kind of business it is", () => {
    expect(modelOf('<h1>Become a seller</h1><p>Sell on our marketplace</p><a>Pricing</a>')).toEqual({
      kind: 'marketplace',
      words: ['become a seller', 'sell on', 'marketplace'],
    });
    expect(modelOf('<button>Start for free</button> <p>$9 per month</p>')?.kind).toBe('saas');
    expect(modelOf('<script>"add to cart"</script><p>Hello</p>')).toBeNull();
  });
});

describe('finding the parts of a website', () => {
  test('each clue is named where it came from, and the numbers are the real visits', async () => {
    const site = await createSite({ domain: 'market.test', timezone: 'UTC' });
    const B = 'https://market.test';
    const { fetcher, asked } = fakeSite({
      [`${B}/robots.txt`]: {
        status: 200,
        text: 'User-agent: *\nDisallow: /admin/\nDisallow: /api/\nDisallow: /cart\n',
      },
      [`${B}/`]: {
        status: 200,
        text: '<html><h1>Become a seller</h1><a href="/login">Log in</a><a href="https://app.market.test/">Open app</a><a href="/blog">Blog</a><a href="https://evil.test/admin">x</a><script src="/assets/main.js"></script><script src="https://cdn.other.test/lib.js"></script></html>',
      },
      [`${B}/assets/main.js`]: { status: 200, text: 'const routes=["/seller/items","/dashboard","/blog/x"];' },
      [`${B}/login`]: { status: 200, text: '<form><input type=password></form>' },
      'https://app.market.test/': { status: 200, text: '<script type="module" src="/app.js"></script>' },
      'https://app.market.test/app.js': { status: 200, text: 'go("/admin/users");' },
      [`${B}/admin`]: { status: 302, headers: new Headers({ location: '/login?next=/admin' }) },
      [`${B}/seller`]: { status: 200, text: '<div id=root></div>' },
    });
    const found = await findAreas(site, {
      fetcher,
      visits: async () => ({
        rows: [
          { h: 'market.test', w: '', views: 900, people: 400 },
          { h: 'market.test', w: 'seller', views: 120, people: 14 },
          { h: 'app.market.test', w: 'projects', views: 300, people: 50 },
          { h: 'market.test', w: 'blog', views: 200, people: 150 },
        ],
        total: { views: 1520, people: 470 },
      }),
      roles: async () => [{ name: 'seller', people: 14 }],
    });

    const by = Object.fromEntries(found.areas.map((a) => [a.where, a]));
    expect(by['/admin']).toMatchObject({ kind: 'staff', role: 'Admins', clues: ['robots', 'door'] });
    expect(by['/login']).toMatchObject({ kind: 'signin', clues: ['links'] });
    expect(by['app.market.test']).toMatchObject({
      kind: 'app',
      role: 'Signed-in users',
      clues: ['links', 'visits'],
      views: 300,
      people: 50,
    });
    expect(by['app.market.test/admin']).toMatchObject({ kind: 'staff', clues: ['code'] });
    expect(by['/seller']).toMatchObject({
      kind: 'role',
      role: 'Sellers',
      clues: ['code', 'visits'],
      views: 120,
      people: 14,
    });
    expect(by['/dashboard']).toMatchObject({ kind: 'app', clues: ['code'] });
    // A blog, a cart and the API are the public website, never an area.
    for (const w of ['/blog', '/cart', '/api']) expect(by[w]).toBeUndefined();
    // Sign-in first, then the app, then staff, then other roles.
    expect(found.areas.map((a) => a.kind)).toEqual(
      [...found.areas.map((a) => a.kind)].sort(
        (a, b) => ['signin', 'app', 'staff', 'role'].indexOf(a) - ['signin', 'app', 'staff', 'role'].indexOf(b),
      ),
    );
    expect(found.model).toEqual({ kind: 'marketplace', words: ['become a seller'] });
    expect(found.roles).toEqual([{ name: 'seller', people: 14 }]);
    expect(found.total).toEqual({ views: 1520, people: 470 });
    expect(found.read).toEqual({ robots: true, home: true, scripts: 2, visits: true });
    // Another website's links and scripts are never opened.
    expect(asked.some((u) => u.includes('evil.test') || u.includes('cdn.other.test'))).toBe(false);
    // A page coming back proves nothing about a sign-in, so it isn't claimed.
    expect(by['/seller']!.clues).not.toContain('door');
  });

  test('a website we cannot reach says so, and still shows what visits and roles say', async () => {
    const site = await createSite({ domain: 'down.test', timezone: 'UTC' });
    const found = await findAreas(site, {
      fetcher: fakeSite({}).fetcher,
      visits: async () => null,
      roles: async () => [],
    });
    expect(found).toMatchObject({
      model: null,
      areas: [],
      read: { robots: false, home: false, scripts: 0, visits: false },
    });
  });
});
