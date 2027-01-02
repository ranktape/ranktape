import { describe, expect, test } from 'bun:test';
import { hidesFromGoogle as hides, type Fetcher } from '@ranktape/engine';
import { createApp } from '../app';
import { createSite, db } from '../db/app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { purgeAppData } from '../sites/purge';
import { firstLook } from './first';
import { autoGap, checkPage, dismissRisks, listingTags, noteAutoLook, searchRisks, watchPages } from './guard';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

const stamp = Date.now().toString(36);
async function site(tag: string) {
  const user = await createUser({ email: `guard-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  return createSite({ domain: `guard-${tag}-${stamp}.example.com`, teamId: team.id });
}

type Page = { status?: number; html?: string; to?: string; headers?: Record<string, string> };

/** A pretend website. `to` is where the address sends people; a page that isn't listed answers "not found". */
function web(pages: Record<string, Page>, seen: string[] = []): Fetcher {
  return async (url) => {
    const first = new URL(url);
    seen.push(first.pathname);
    let u = first;
    let p = pages[u.pathname];
    for (let hop = 0; p?.to && hop < 5; hop++) {
      u = new URL(p.to, u);
      p = pages[u.pathname];
    }
    const status = p ? (p.status ?? 200) : 404;
    return {
      status,
      url: u.toString(),
      headers: new Headers({ 'content-type': 'text/html', ...(p?.headers ?? {}) }),
      text: p?.html ?? '<title>x</title>',
      ms: 1,
      redirected: u.href !== first.href,
    };
  };
}

const fine: Page = { html: '<html><head><title>Fine</title><link rel="canonical" href="/self"></head></html>' };

describe('reading the tags that decide if a page may be listed', () => {
  test('robots and canonical, however the tag is written', () => {
    expect(listingTags('<META NAME="ROBOTS" CONTENT="NOINDEX, follow">').robots).toEqual(['NOINDEX, follow']);
    expect(listingTags("<meta content='noindex' name='googlebot'/>").robots).toEqual(['noindex']);
    expect(listingTags('<meta name=robots content=noindex>').robots).toEqual(['noindex']);
    expect(listingTags('<meta name="description" content="noindex is a word here">').robots).toEqual([]);
    expect(listingTags('<metadata name="robots" content="noindex">').robots).toEqual([]);
    expect(listingTags('<link href="https://a.example/Page" rel="canonical">').canonical).toBe(
      'https://a.example/Page',
    );
    expect(listingTags('<link rel="stylesheet" href="/a.css"><link rel=canonical href=/x>').canonical).toBe('/x');
    expect(listingTags('no tags at all')).toEqual({ robots: [], canonical: '' });
  });

  test('which words hide a page from Google', () => {
    expect(hides('noindex')).toBe(true);
    expect(hides('NOINDEX, NOFOLLOW')).toBe(true);
    expect(hides('none')).toBe(true);
    expect(hides('googlebot: noindex')).toBe(true);
    expect(hides('index, follow')).toBe(false);
    expect(hides('max-image-preview:none, max-snippet:-1')).toBe(false);
    expect(hides('otherbot: noindex')).toBe(false);
    expect(hides('otherbot: nofollow, noindex')).toBe(false);
    expect(hides('otherbot: noindex, googlebot: nofollow')).toBe(false);
    expect(hides('unavailable_after: 25 Jun 2030 15:00:00 PST')).toBe(false);
    expect(hides('')).toBe(false);
  });

  test('a page written to waste our time is read at once', () => {
    const took = stopwatch();
    listingTags('<meta name=robots '.repeat(16_000));
    listingTags('<link ' + 'a'.repeat(300_000));
    listingTags('<meta ' + 'x=" '.repeat(70_000));
    expect(took()).toBeLessThan(250);
  });
});

describe('what one page is now', () => {
  const base = 'https://shop.example';
  const at = (pages: Record<string, Page>, path: string) => checkPage(base, path, { fetcher: web(pages) });

  test('fine, gone, sent home, moved', async () => {
    const pages = {
      '/': fine,
      '/a': fine,
      '/old': { to: '/' },
      '/moved': { to: '/new' },
      '/new': fine,
      '/lost': { to: '/404' },
      '/404': fine,
      '/slash': { to: '/slash/' },
      '/slash/': fine,
    };
    expect(await at(pages, '/a')).toEqual({ state: 'ok', detail: '' });
    expect(await at(pages, '/nothing')).toEqual({ state: 'gone', detail: '404' });
    expect(await at(pages, '/old')).toEqual({ state: 'home', detail: '/' });
    expect(await at(pages, '/moved')).toEqual({ state: 'moved', detail: '/new' });
    expect(await at(pages, '/lost')).toEqual({ state: 'gone', detail: '/404' });
    expect(await at(pages, '/slash')).toEqual({ state: 'ok', detail: '' });
    expect(await at(pages, '/A')).toEqual({ state: 'gone', detail: '404' });
  });

  test('the home page under another name is not a removed page', async () => {
    const pages = { '/': fine, '/index.html': { to: '/' }, '/en': { to: '/' }, '/home': { to: '/' } };
    for (const p of ['/index.html', '/en', '/home']) expect((await at(pages, p))?.state).toBe('moved');
  });

  test('hidden by a tag, by a header, by a canonical tag, by robots.txt', async () => {
    const pages = {
      '/': fine,
      '/tag': { html: '<head><meta name="robots" content="noindex"></head>' },
      '/header': { ...fine, headers: { 'x-robots-tag': 'noindex' } },
      '/preview': { ...fine, headers: { 'x-robots-tag': 'max-image-preview:none' } },
      '/copy': { html: '<head><link rel="canonical" href="https://www.shop.example/"></head>' },
      '/own': { html: '<head><link rel="canonical" href="https://shop.example/own"></head>' },
    };
    expect(await at(pages, '/tag')).toEqual({ state: 'hidden', detail: 'noindex' });
    expect(await at(pages, '/header')).toEqual({ state: 'hidden', detail: 'noindex (header)' });
    expect((await at(pages, '/preview'))?.state).toBe('ok');
    expect(await at(pages, '/copy')).toEqual({ state: 'copy', detail: 'canonical' });
    expect((await at(pages, '/own'))?.state).toBe('ok');
    // the home page naming itself is right
    expect(
      (
        await checkPage(base, '/', {
          fetcher: web({ '/': { html: '<link rel="canonical" href="https://shop.example/">' } }),
        })
      )?.state,
    ).toBe('ok');

    const { parseRobots } = await import('@ranktape/engine');
    const seen: string[] = [];
    const robots = parseRobots('User-agent: *\nDisallow: /tag\n\nUser-agent: RankTapeBot\nDisallow: /own\n');
    expect(await checkPage(base, '/tag', { fetcher: web(pages, seen), robots })).toEqual({
      state: 'blocked',
      detail: 'robots.txt',
    });
    // told to stay out ourselves: we don't open it, and we don't guess
    expect(await checkPage(base, '/own', { fetcher: web(pages, seen), robots })).toBeNull();
    expect(seen).toEqual([]);
  });

  test("when we can't tell, we say nothing", async () => {
    for (const status of [0, 401, 403, 429, 500, 503]) expect(await at({ '/wall': { status } }, '/wall')).toBeNull();
  });

  test('an address made to send us somewhere else stays on the site', async () => {
    const seen: string[] = [];
    const asked: string[] = [];
    const fetcher: Fetcher = async (url, o) => (asked.push(url), web({}, seen)(url, o));
    await checkPage(base, '//elsewhere.example/x', { fetcher });
    await checkPage(base, '/\\elsewhere.example', { fetcher });
    for (const a of asked) expect(new URL(a).hostname).toBe('shop.example');
  });
});

describe('watching the pages people visit', () => {
  const visits = (list: Array<[string, number, number?]>) =>
    list.map(([path, n, landed]) => ({ path, visits: n, landed: landed ?? 0 }));

  test('the first look only remembers; a page that breaks later is reported, most visited first', async () => {
    const s = await site('change');
    const all = { '/': fine, '/tools/merge': fine, '/tools/split': fine, '/blog/a': fine, '/about': fine };
    const list = visits([
      ['/', 900],
      ['/tools/merge', 300],
      ['/tools/split', 120],
      ['/blog/a', 40],
      ['/about', 9],
    ]);
    expect(await watchPages(s, { fetcher: web(all), pages: list, now: 1000 })).toBe(0);
    expect(await searchRisks(s)).toMatchObject({ checked_at: 1000, watched: 5, total: 0, groups: [] });

    // a new version: two tools now go to the home page, a post is gone, one page picked up "noindex"
    const after = {
      '/': fine,
      '/tools/merge': { to: '/' },
      '/tools/split': { to: '/' },
      '/about': { html: '<meta name="robots" content="noindex">' },
    };
    expect(await watchPages(s, { fetcher: web(after), pages: list, now: 2000 })).toBe(4);
    const risks = await searchRisks(s);
    expect(risks.total).toBe(4);
    expect(risks.groups.map((g) => [g.kind, g.title])).toEqual([
      ['home', '2 pages now send people to your home page'],
      ['gone', '1 page people visit is gone'],
      ['hidden', '1 page now asks Google not to list it'],
    ]);
    expect(risks.groups[0]!.pages).toEqual([
      { path: '/tools/merge', visits: 300, since: 2000 },
      { path: '/tools/split', visits: 120, since: 2000 },
    ]);
    for (const g of risks.groups) expect(g.why.length > 20 && g.fix.length > 20).toBe(true);

    // looking again reports nothing new, and keeps the day it went wrong
    expect(await watchPages(s, { fetcher: web(after), pages: list, now: 3000 })).toBe(0);
    expect((await searchRisks(s)).groups[0]!.pages[0]!.since).toBe(2000);

    // the owner's AI is told the same thing, in the same words
    expect((await firstLook(s)).risks?.groups[0]!.title).toBe('2 pages now send people to your home page');

    // one is put back: it leaves the list by itself
    expect(await watchPages(s, { fetcher: web({ ...after, '/tools/merge': fine }), pages: list, now: 4000 })).toBe(0);
    const later = await searchRisks(s);
    expect(later.total).toBe(3);
    expect(later.groups.find((g) => g.kind === 'home')!.title).toBe('1 page now sends people to your home page');
  });

  test('a site nobody visits yet is watched from its own sitemap, from day one', async () => {
    const s = await site('listed');
    const listed = ['/pricing', '/about', '/blog/first'];
    const up = { '/': fine, '/pricing': fine, '/about': fine, '/blog/first': fine };
    expect(await watchPages(s, { fetcher: web(up), pages: [], listed, now: 1000 })).toBe(0);
    expect((await searchRisks(s)).watched).toBe(4);
    // a redesign drops two of them
    expect(
      await watchPages(s, {
        fetcher: web({ '/': fine, '/pricing': { to: '/' }, '/blog/first': fine }),
        pages: [],
        listed,
        now: 2000,
      }),
    ).toBe(2);
    const risks = await searchRisks(s);
    // nobody has visited them, so the words don't say anybody did
    expect(risks.groups.map((g) => g.title).sort()).toEqual([
      '1 page is gone',
      '1 page now sends people to your home page',
    ]);
    expect(risks.groups.flatMap((g) => g.pages)).toEqual(
      expect.arrayContaining([
        { path: '/pricing', visits: 0, since: 2000 },
        { path: '/about', visits: 0, since: 2000 },
      ]),
    );
  });

  test('a page still in trouble is looked at after its visits dry up', async () => {
    const s = await site('dry');
    await watchPages(s, { fetcher: web({ '/': fine, '/old': fine }), pages: visits([['/old', 50]]), now: 1000 });
    await watchPages(s, { fetcher: web({ '/': fine }), pages: visits([['/old', 50]]), now: 2000 });
    expect((await searchRisks(s)).total).toBe(1);
    // nobody visits it any more, so the visits no longer name it
    const seen: string[] = [];
    await watchPages(s, { fetcher: web({ '/': fine }, seen), pages: [], now: 3000 });
    expect(seen).toContain('/old');
    expect((await searchRisks(s)).groups[0]!.pages).toEqual([{ path: '/old', visits: 50, since: 2000 }]);
    await watchPages(s, { fetcher: web({ '/': fine, '/old': fine }), pages: [], now: 4000 });
    expect((await searchRisks(s)).total).toBe(0);
  });

  test("a members' page that turns strangers away is not a removed page", async () => {
    const s = await site('members');
    const pages = {
      '/': fine,
      '/feed': { to: '/' },
      '/secret': { status: 404 },
      '/guide': { to: '/' },
      '/deal': { status: 404 },
      '/typo': { status: 404 },
      '/quiet': { html: '<meta name="robots" content="noindex">' },
    };
    // /feed and /secret were only ever opened by people already on the site; /guide and /deal were found on
    // Google; /typo was reached once from a mistyped link; /quiet has always been hidden, so that is on
    // purpose
    const fresh = await watchPages(s, {
      fetcher: web(pages),
      pages: visits([
        ['/feed', 500],
        ['/secret', 80],
        ['/guide', 30, 12],
        ['/deal', 6, 2],
        ['/typo', 3, 1],
        ['/quiet', 70, 9],
      ]),
      now: 1000,
    });
    expect(fresh).toBe(2);
    const risks = await searchRisks(s);
    expect(risks.groups.flatMap((g) => g.pages.map((p) => p.path)).sort()).toEqual(['/deal', '/guide']);
    expect(risks.watched).toBe(7);
  });

  test('"I removed these on purpose" is remembered, until the page works again and breaks again', async () => {
    const s = await site('purpose');
    const list = visits([
      ['/a', 10],
      ['/b', 5],
    ]);
    const up = { '/': fine, '/a': fine, '/b': fine };
    await watchPages(s, { fetcher: web(up), pages: list, now: 1000 });
    await watchPages(s, { fetcher: web({ '/': fine }), pages: list, now: 2000 });
    expect((await searchRisks(s)).total).toBe(2);
    expect(await dismissRisks(s, ['/a', '/never-watched'], 2500)).toBe(1);
    expect((await searchRisks(s)).groups[0]!.pages.map((p) => p.path)).toEqual(['/b']);
    expect(await dismissRisks(s, undefined, 2600)).toBe(1);
    expect((await searchRisks(s)).total).toBe(0);
    // still gone a week later: still quiet
    expect(await watchPages(s, { fetcher: web({ '/': fine }), pages: list, now: 3000 })).toBe(0);
    expect((await searchRisks(s)).total).toBe(0);
    // it comes back, then breaks again: that is news
    await watchPages(s, { fetcher: web(up), pages: list, now: 4000 });
    expect(await watchPages(s, { fetcher: web({ '/': fine, '/b': fine }), pages: list, now: 5000 })).toBe(1);
    expect((await searchRisks(s)).groups[0]!.pages).toEqual([{ path: '/a', visits: 10, since: 5000 }]);
  });

  test('robots.txt closing the whole site is said in one line', async () => {
    const s = await site('robots');
    const list = visits([
      ['/', 100],
      ['/pricing', 40],
    ]);
    const up = { '/': fine, '/pricing': fine };
    await watchPages(s, { fetcher: web(up), pages: list, now: 1000 });
    const seen: string[] = [];
    await watchPages(s, {
      fetcher: web({ ...up, '/robots.txt': { html: 'User-agent: *\nDisallow: /\n' } }, seen),
      pages: list,
      now: 2000,
    });
    const risks = await searchRisks(s);
    expect(risks.groups).toHaveLength(1);
    expect(risks.groups[0]).toMatchObject({
      kind: 'blocked',
      title: 'robots.txt now keeps Google out of your whole site',
    });
    expect(risks.groups[0]!.fix).toContain('Disallow: /');
    expect(seen).toEqual(['/robots.txt']);

    // robots.txt can't be read this time (the server is struggling): nothing is taken back on a guess
    await watchPages(s, { fetcher: web({ ...up, '/robots.txt': { status: 503 } }), pages: list, now: 3000 });
    expect((await searchRisks(s)).total).toBe(2);
    // the line is removed
    await watchPages(s, { fetcher: web(up), pages: list, now: 4000 });
    expect((await searchRisks(s)).total).toBe(0);
  });

  test('a site that stopped answering is left alone after a few tries, and nothing is reported', async () => {
    const s = await site('down');
    const list = visits(Array.from({ length: 30 }, (_, i): [string, number] => [`/p${i}`, 100 - i]));
    const up = Object.fromEntries([['/', fine], ...list.map((p) => [p.path, fine] as const)]);
    await watchPages(s, { fetcher: web(up), pages: list, now: 1000 });
    let asked = 0;
    const dead: Fetcher = async (url) => (
      asked++,
      { status: 0, url, headers: new Headers(), text: '', ms: 1, redirected: false, error: 'no answer' }
    );
    expect(await watchPages(s, { fetcher: dead, pages: list, now: 2000 })).toBe(0);
    expect(asked).toBeLessThan(14);
    expect(await searchRisks(s)).toMatchObject({ total: 0, checked_at: 1000 });
  });

  test('a site that changes all day is looked at a few times a day, not every hour', () => {
    const HOUR = 3_600_000;
    const id = `busy-${stamp}`;
    const t0 = 1_000 * HOUR;
    expect(autoGap(id, t0)).toBe(HOUR);
    noteAutoLook(id, t0);
    noteAutoLook(id, t0 + HOUR);
    expect(autoGap(id, t0 + 2 * HOUR)).toBe(HOUR);
    noteAutoLook(id, t0 + 2 * HOUR);
    expect(autoGap(id, t0 + 3 * HOUR)).toBe(6 * HOUR);
    // a day later the count starts again
    expect(autoGap(id, t0 + 27 * HOUR)).toBe(HOUR);
  });

  test('two looks at once are one look', async () => {
    const s = await site('once');
    let asked = 0;
    const slow: Fetcher = async (url, o) => (asked++, await Bun.sleep(5), web({ '/': fine })(url, o));
    const [a, b] = await Promise.all([
      watchPages(s, { fetcher: slow, pages: [], now: 1000 }),
      watchPages(s, { fetcher: slow, pages: [], now: 1000 }),
    ]);
    expect([a, b]).toEqual([0, 0]);
    expect(asked).toBe(2);
  });

  test('deleting a site forgets its pages', async () => {
    const s = await site('purge');
    await watchPages(s, { fetcher: web({ '/': fine }), pages: [], now: 1000 });
    expect((await db.get<{ n: number }>('SELECT count(*) AS n FROM page_watch WHERE site_id = ?', s.id))!.n).toBe(1);
    await purgeAppData(s.id);
    expect(
      Number((await db.get<{ n: number }>('SELECT count(*) AS n FROM page_watch WHERE site_id = ?', s.id))!.n),
    ).toBe(0);
  });
});

describe("the owner's AI hears about it", () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  let id = 1;
  const tool = async (key: string, name: string, args: object) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = (await res.json()) as { result?: { content?: Array<{ text?: string }> } };
    return JSON.parse(body.result?.content?.[0]?.text ?? 'null');
  };

  test('going live answers with the pages that broke, and setup status keeps saying it', async () => {
    const user = await createUser({ email: `guard-ai-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', user.id);
    const s = await createSite({ domain: `guard-ai-${stamp}.example.com`, teamId: team.id });
    const { key } = await createApiKey(team.id, 'My AI', 'write', user.id);
    const list = [{ path: '/pricing', visits: 80 }];
    await watchPages(s, { fetcher: web({ '/': fine, '/pricing': fine }), pages: list, now: 1000 });

    const clean = await tool(key, 'mark_deploy', { site: s.domain, message: 'New footer' });
    expect(clean.pages).toMatchObject({ watched: 2, in_trouble: 0, groups: [] });
    expect(clean.pages.next).toBeUndefined();

    await watchPages(s, { fetcher: web({ '/': fine, '/pricing': { to: '/' } }), pages: list, now: 2000 });
    const broke = await tool(key, 'mark_deploy', { site: s.domain, message: 'Removed the pricing page' });
    expect(broke.pages.in_trouble).toBe(1);
    expect(broke.pages.groups[0]).toMatchObject({
      kind: 'home',
      title: '1 page now sends people to your home page',
      pages: [{ path: '/pricing', visits: 80 }],
    });
    expect(broke.pages.next).toContain('mark_deploy again');

    const status = await tool(key, 'get_setup_status', { site: s.domain });
    expect(status.site_check.risks.groups[0].pages[0].path).toBe('/pricing');
    expect(status.site_check.more).toContain('mark_deploy');
  });
});
