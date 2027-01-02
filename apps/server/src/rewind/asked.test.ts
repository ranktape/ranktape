import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { archiveForTests } from './archive';
import { addCopy, openCatalogue } from './catalogue';
import { inPieces, littleLibrary, type Web } from './little-library';
import { openShelf } from './rewind';
import { shelfForTests } from './shelf';

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { library, setItem, trafficView } = await import('../grow/traffic');
const { ask, askedOf, siteOf, toldBefore } = await import('./ask');
const { runTest } = await import('@ranktape/engine');
const { saveTest } = await import('../grow/store');
const { lookTonight, mineView, othersOf, setMore, setStart } = await import('./mine');
const { lastRead, pagesForTests, readToday } = await import('./today');

const page = (title: string, big: string, ...links: string[]) =>
  `<html><head><title>${title}</title></head><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}<h1>${big}</h1></body></html>`;
/** contoso.com: prices on day one, a page against a rival at four months. fabrikam.com: free tools at two. */
const web: Web = {
  'CC-MAIN-2022-05': { 'https://zebra.com/': page('Zebra', 'Zebra') },
  'CC-MAIN-2023-06': {
    'https://contoso.com/': page('Contoso', 'Invoices, but fast', '/pricing'),
    'https://zebra.com/': page('Zebra', 'Zebra'),
  },
  'CC-MAIN-2023-23': {
    'https://contoso.com/': page('Contoso', 'Get paid faster', '/pricing', '/contoso-vs-bill'),
    'https://fabrikam.com/': page('Fabrikam', 'Books for shops', '/pricing'),
  },
  'CC-MAIN-2023-31': {
    'https://contoso.com/': page('Contoso', 'Get paid faster', '/pricing', '/contoso-vs-bill'),
    'https://fabrikam.com/': page(
      'Fabrikam',
      'Books for shops',
      '/pricing',
      '/tools/vat-calculator',
      '/fabrikam-vs-contoso',
    ),
  },
  'CC-MAIN-2024-10': {
    'https://contoso.com/': page('Contoso', 'Get paid faster', '/pricing', '/contoso-vs-bill', '/blog'),
    'https://fabrikam.com/': page('Fabrikam', 'Books for shops', '/pricing', '/tools/vat-calculator'),
  },
};
let library_: ReturnType<typeof littleLibrary>;
let shelf: Database;
/** The web as it is today: an address and its page, or the status it answers. Whatever isn't here isn't there. */
let live: Record<string, string | number> = {};
let opened: string[] = [];
beforeEach(async () => {
  live = {};
  opened = [];
  pagesForTests(async (url) => {
    opened.push(url);
    const is = live[url];
    if (is === undefined && !url.endsWith('/robots.txt'))
      throw new Error(`We couldn't find ${new URL(url).host}. Check the spelling and its DNS settings.`);
    return {
      status: typeof is === 'string' ? 200 : (is ?? 404),
      url,
      text: typeof is === 'string' ? is : '',
      headers: new Headers({ 'content-type': url.endsWith('.txt') ? 'text/plain' : 'text/html' }),
    };
  });
  library_ = littleLibrary(web);
  archiveForTests(library_.fetch);
  shelf = openCatalogue(':memory:');
  openShelf(shelf);
  for (const [no, list] of library_.lists) await addCopy(shelf, no, inPieces(list));
  shelfForTests(shelf);
});
afterAll(() => {
  pagesForTests(null);
  shelfForTests(null);
  archiveForTests(null);
});

let n = 0;
const stamp = Date.now().toString(36);
async function owner() {
  const user = await createUser({
    email: `rewind${++n}-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Rewind', user.id);
  const site = await createSite({ domain: `mine${n}-${stamp}.com`, teamId: team.id });
  await library.write(site.id, 'gaps', {
    at: 0,
    given: [
      { name: 'Contoso', host: 'contoso.com' },
      { name: 'Fabrikam', host: 'www.fabrikam.com' },
    ],
    result: { read: [], gaps: [], kinds: [], aboutYou: [] },
  });
  return { user, team, site };
}
const has = (site: { id: string }, path: string, first: number) =>
  db.run('INSERT INTO site_urls (site_id, path, first_seen) VALUES (?, ?, ?)', site.id, path, first);
/** Everybody asked for has been read. */
const settled = async (hosts: string[]) => {
  for (let i = 0; i < 100 && hosts.some((h) => toldBefore(h) === undefined); i++) await Bun.sleep(20);
};

describe('asking for a website', () => {
  test('whatever somebody types, it is a whole website or nothing', () => {
    expect(siteOf(' https://www.Lovable.dev/pricing?x=1 ')).toBe('lovable.dev');
    expect(siteOf('docs.lovable.dev')).toBe('lovable.dev');
    expect(siteOf('mine.lovable.app')).toBe('mine.lovable.app');
    for (const no of [
      '',
      'lovable',
      'localhost:3000',
      '127.0.0.1',
      '10.0.0.8',
      'shop.local',
      "x.com'; drop table held--",
      'a b.com',
      'http://[::1]/',
    ])
      expect([no, siteOf(no)]).toEqual([no, null]);
  });

  test('ten people who ask for the same one wait for the same reading, and the next one doesn’t wait', async () => {
    const all = await Promise.all(Array.from({ length: 10 }, () => ask('contoso.com')));
    const reads = library_.reads.length;
    expect(reads).toBeLessThan(12);
    expect(new Set(all.map((t) => JSON.stringify(t))).size).toBe(1);
    expect(all[0]!.born).toBe('2023-02');
    expect(askedOf('contoso.com')).toMatchObject({ is: 'told' });
    await ask('contoso.com');
    expect(library_.reads.length).toBe(reads);
  });

  test('when a new copy of the web comes, only that one is read', async () => {
    await ask('contoso.com');
    const reads = library_.reads.length;
    const later = littleLibrary({
      ...web,
      'CC-MAIN-2024-51': {
        'https://contoso.com/': page('Contoso', 'Invoices for everybody', '/pricing'),
        'https://contoso.com/tools/tip-calculator': page('Tips', 'Tips'),
      },
    });
    archiveForTests(later.fetch);
    await addCopy(shelf, 202451, inPieces(later.lists.get(202451)!));
    expect(toldBefore('contoso.com')).toBeUndefined();
    const t = (await ask('contoso.com'))!;
    expect(t.parts.find((p) => p.kind === 'tools')!.at).toBe('2024-12');
    expect(t.words.at(-1)!.big).toBe('Invoices for everybody');
    expect(library_.reads.length).toBe(reads);
    expect(later.reads.length).toBe(2);
  });

  test('a site no copy holds is told so, and remembered', async () => {
    expect(await ask('nobody-at-all.com')).toBeNull();
    expect(askedOf('nobody-at-all.com')).toEqual({ is: 'never' });
  });

  test('while the shelf fills, nobody gets half a story', () => {
    shelfForTests(shelf, 100);
    expect(askedOf('contoso.com')).toEqual({ is: 'filling', share: 0.05 });
  });
});

describe('your site beside theirs, at your age', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  test('three months old: what they had by then, and the one thing to make first', async () => {
    const { site } = await owner();
    await setStart(site, '2026-09', now);
    await has(site, '/pricing', now - 80 * 86_400_000);
    const before = await mineView(site, { now });
    expect(before.others.map((o) => [o.host, o.is])).toEqual([
      ['contoso.com', 'reading'],
      ['fabrikam.com', 'reading'],
    ]);
    await settled(['contoso.com', 'fabrikam.com']);
    const v = await mineView(site, { now });
    expect([v.start, v.from, v.age, v.known, v.filling]).toEqual(['2026-09', 'said', 3, true, null]);
    expect(v.others.every((o) => o.is === 'told')).toBe(true);
    // Fabrikam had free tools and a page against Contoso at two months; Contoso its page against Bill at
    // four.
    expect(v.first).toMatchObject({ kind: 'compare', had: 1, soon: 1, yours: null });
    expect(v.first!.who.map((w) => [w.host, w.age])).toEqual([
      ['fabrikam.com', 2],
      ['contoso.com', 4],
    ]);
    expect(v.first!.who[0]!.eg).toEqual(['https://fabrikam.com/fabrikam-vs-contoso']);
    expect(v.moves.find((m) => m.kind === 'tools')).toMatchObject({ had: 1 });
  });

  test('what you have already is not advised', async () => {
    const { site } = await owner();
    await setStart(site, '2026-09', now);
    // None of its pages seen yet: nobody can say what it lacks.
    expect((await mineView(site, { now, read: false })).known).toBe(false);
    await has(site, '/', now - 80 * 86_400_000);
    await has(site, '/pricing', now - 80 * 86_400_000);
    await has(site, '/mine-vs-contoso', now - 40 * 86_400_000);
    await ask('contoso.com');
    await ask('fabrikam.com');
    const v = await mineView(site, { now });
    expect(v.moves.find((m) => m.kind === 'compare')!.yours).toBe(2);
    expect(v.first!.kind).toBe('tools');
  });

  test('a price in a section of your first page is a price: nobody is told to make what they have', async () => {
    const { site } = await owner();
    await setStart(site, '2026-09', now);
    const home =
      '<html><head><title>Mine</title></head><body><h1>Invoices</h1><a href="#pricing">Prices</a><a href="/#faq">Questions</a><a href="#top">Up</a><p>From $9 a month.</p></body></html>';
    const fetcher = async (url: string) => ({
      status: new URL(url).pathname === '/' ? 200 : 404,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: new URL(url).pathname === '/' ? home : '',
      ms: 1,
      redirected: false,
    });
    const report = await runTest({ url: `https://${site.domain}/`, fetcher, noSearch: true, pauseMs: 0 });
    expect(report.pages.map((p) => p.anchors)).toEqual([['#pricing', '#faq', '#top']]);
    await saveTest(site, report, 'web', now - 86_400_000);
    await ask('contoso.com');
    await ask('fabrikam.com');
    const v = await mineView(site, { now });
    expect(v.known).toBe(true);
    expect(
      v.moves
        .filter((m) => m.yours !== null)
        .map((m) => m.kind)
        .sort(),
    ).toEqual(['docs', 'prices']);
  });

  const words =
    'Send an invoice in a minute and get paid the same day, from your phone or your laptop, wherever you work. ';
  const asks = (v: Awaited<ReturnType<typeof mineView>>, yours: string | null) =>
    v.front.asks.filter((a) => a.yours === yours).map((a) => (a.at ? `${a.kind} ${a.at}` : a.kind));
  test('your first page today: what it answers, what it hides, and what nobody can find on your site', async () => {
    const { site } = await owner();
    const home = `https://${site.domain}/`;
    live[home] =
      `<h1>Invoices</h1><p>${words}</p><h2>Simple pricing</h2><a href="/blog">Blog</a><a href="https://discord.gg/abc">Chat</a>`;
    await has(site, '/help/first-steps', now - 80 * 86_400_000);
    await has(site, '/faq', now - 40 * 86_400_000);
    expect((await mineView(site, { now })).front.is).toBe('reading');
    await readToday(site.domain);
    const v = await mineView(site, { now });
    expect([v.front.is, v.known]).toEqual(['read', true]);
    expect(asks(v, 'said')).toEqual(['prices', 'blog', 'community']);
    expect(asks(v, 'page')).toEqual(['docs /faq']);
    expect(asks(v, null)).toContain('about');
    // Read again when an hour has passed, not each time somebody looks.
    const before = opened.length;
    await mineView(site, { now });
    expect(opened.length).toBe(before);
    // It doesn't open today: what it said last time still stands.
    delete live[home];
    expect((await readToday(site.domain, 0)).why).toContain('couldn');
    expect(lastRead(site.domain)!.answers).toEqual({
      prices: '“Simple pricing”',
      blog: '“Blog”',
      community: 'discord.gg/abc',
    });
  });

  test('a first page we cannot read is said to be so, and the pages we know are counted instead', async () => {
    const { site } = await owner();
    await has(site, '/pricing', now - 80 * 86_400_000);
    live[`https://${site.domain}/`] = '<div id="root"></div><script src="/app.js"></script>';
    await readToday(site.domain);
    expect((await mineView(site, { now })).front).toMatchObject({ is: 'empty' });
    expect(asks(await mineView(site, { now }), 'said')).toEqual(['prices']);
    // The code it draws itself with tells what people see there. One piece is in a file of its own.
    live[`https://${site.domain}/app.js`] =
      `const P=L(()=>import("./plans.js"));const A=()=>s.jsxs("main",{children:[s.jsx("h1",{children:"Invoices"}),s.jsx("p",{children:"${words}"}),s.jsx("a",{href:"/blog",children:"Read us"}),s.jsx(P,{})]});R.createRoot(q).render(s.jsx(A,{}));`;
    live[`https://${site.domain}/plans.js`] = 'export default()=>s.jsx("p",{children:"$9 a month"})';
    expect(await readToday(site.domain, 0)).toMatchObject({
      empty: false,
      drawn: true,
      answers: { prices: '“$9 a month”', blog: '/blog' },
    });
    expect((await mineView(site, { now })).front).toMatchObject({ is: 'read', drawn: true });
    // A file of code that is too long, or a page in its place, tells nothing.
    live[`https://${site.domain}/app.js`] = '<!doctype html><div id="root"></div>';
    expect(await readToday(site.domain, 0)).toMatchObject({ empty: true, answers: {} });
    // A shop at an address of its own is not the company's front page: the company's own pages are not the
    // shop's.
    live['https://shop.contoso.com/'] =
      `<h1>Shop</h1><p>${words}</p><a href="/pricing">Prices</a><a href="https://contoso.com/blog">Read us</a>`;
    expect((await readToday('shop.contoso.com')).answers).toEqual({ prices: '“Prices”' });
    // Only the "www." one opens; another turns us away; a third asks us, by name, to stay out.
    live['https://www.only-www.com/'] = `<h1>Hi</h1><p>${words}</p><a href="/pricing">Prices</a>`;
    expect((await readToday('only-www.com')).answers).toEqual({ prices: '“Prices”' });
    live['https://shut.com/'] = 403;
    expect((await readToday('shut.com')).why).toBe('shut.com turned our reader away.');
    live['https://private.com/'] = '<a href="/pricing">Prices</a>';
    live['https://private.com/robots.txt'] = 'User-agent: RankTapeBot\nDisallow: /';
    expect((await readToday('private.com')).why).toContain('by name');
    expect(opened).not.toContain('https://private.com/');
  });

  test('somebody who watches nobody yet gets a step too: the question their first page leaves open', async () => {
    const { site } = await owner();
    await library.write(site.id, 'gaps', null);
    live[`https://${site.domain}/`] = `<h1>Invoices</h1><p>${words}</p><a href="/blog">Blog</a>`;
    await Promise.all([readToday(site.domain), ask(site.domain)]);
    const step = async () => (
      await mineView(site, { now }),
      (await trafficView(site)).plan.find((p) => p.id.startsWith('stairs-'))
    );
    expect(await step()).toMatchObject({
      id: 'stairs-prices',
      title: 'Answer “What does it cost?” on your first page',
    });
    expect((await step())!.prompt).toContain('Never make up a price');
    // The page is there, and nothing leads to it: one link is all it takes.
    await has(site, '/pricing', now - 86_400_000);
    expect(await step()).toMatchObject({
      title: 'Lead people from your first page to /pricing: it answers “What does it cost?”',
      effort: '5 minutes',
    });
    await setItem(site, 'plan:stairs-prices', 'skip');
    expect((await step())!.id).not.toBe('stairs-prices');
  });

  test('the page two of them had at your age is a step of the plan, until you have it or say no', async () => {
    const { site } = await owner();
    await setStart(site, '2026-07', now);
    await has(site, '/about', now - 80 * 86_400_000);
    const step = async () => (await trafficView(site)).plan.find((p) => p.id.startsWith('rewind-'));
    await mineView(site, { now });
    expect(await step()).toBeUndefined();
    await settled(['contoso.com', 'fabrikam.com', site.domain]);
    await mineView(site, { now });
    // Prices were there first, and both had them from the start; a page people can find in a search is worth
    // more.
    expect(await step()).toMatchObject({
      id: 'rewind-compare',
      title: 'At your age, both had pages that compare them with others',
      count: 2,
      label: 'of 2 had pages that compare them with others by your age',
      state: 'open',
      evidence: [
        { label: 'fabrikam.com/fabrikam-vs-contoso', value: 'Aug 2023, 2 months old' },
        { label: 'contoso.com/contoso-vs-bill', value: 'Jun 2023, 4 months old' },
      ],
    });
    expect((await step())!.prompt).toContain('Never copy their words');
    // Handed to the owner's AI it stays, marked as handed over. "Not for me" brings the next one.
    await setItem(site, 'plan:rewind-compare', 'ai');
    expect((await step())!.state).toBe('ai');
    await setItem(site, 'plan:rewind-compare', 'skip');
    await mineView(site, { now });
    expect((await step())!.id).toBe('rewind-prices');
    // And when the page is there, there is nothing to ask for.
    await has(site, '/pricing', now - 86_400_000);
    await mineView(site, { now });
    expect(await step()).toBeUndefined();
  });

  test('the night reads who nobody has read, a few at a time, and only while no visitor waits', async () => {
    const { site } = await owner();
    await setMore(site, 'zebra.com', true);
    await has(site, '/about', now - 80 * 86_400_000);
    await lookTonight(site, now);
    // Two are read at a time for the whole server: the others wait for the next night, not in the visitors'
    // line.
    expect(
      ['contoso.com', 'fabrikam.com', 'zebra.com', site.domain].filter((h) => askedOf(h)?.is === 'reading').length,
    ).toBe(2);
    await Bun.sleep(150);
    for (let night = 0; night < 3; night++) {
      await lookTonight(site, now);
      await Bun.sleep(150);
    }
    expect(['contoso.com', 'fabrikam.com', 'zebra.com'].map((h) => askedOf(h)?.is)).toEqual(['told', 'told', 'told']);
  });

  test('a site to learn from is added and taken away; your own never is one', async () => {
    const { site } = await owner();
    await setMore(site, 'https://zebra.com/about', true);
    await setMore(site, `https://${site.domain}`, true);
    expect((await othersOf(site)).map((o) => [o.host, o.added])).toEqual([
      ['zebra.com', true],
      ['contoso.com', false],
      ['fabrikam.com', false],
    ]);
    await setMore(site, 'zebra.com', false);
    expect((await othersOf(site)).map((o) => o.host)).toEqual(['contoso.com', 'fabrikam.com']);
    await expect(setMore(site, 'not a site', true)).rejects.toThrow('doesn’t look like a website');
    await expect(setStart(site, '2031-01', now)).rejects.toThrow();
    await expect(setStart(site, '2026-13', now)).rejects.toThrow();
  });
});

describe('over the web', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

  test('the owner reads and changes it, a reader only reads, a stranger gets nothing', async () => {
    const { site, user, team } = await owner();
    const key = (await createApiKey(team.id, 'Reads only', 'read', user.id)).key;
    const cookie = `rt_s=${await createSession(user.id)}`;
    const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
      app.fetch(
        new Request(`http://localhost:3300/api/sites/${site.id}/rewind${path}`, {
          method,
          headers: { ...headers, origin: 'http://localhost:3300', 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
    expect((await call('GET', '', {})).status).toBe(401);
    expect((await call('GET', '', { authorization: `Bearer ${key}` })).status).toBe(200);
    expect((await call('POST', '/more', { authorization: `Bearer ${key}` }, { website: 'zebra.com' })).status).toBe(
      403,
    );
    expect((await call('POST', '/more', { cookie }, { website: 'zebra' })).status).toBe(400);
    expect(
      (
        (await (await call('POST', '/more', { cookie }, { website: 'zebra.com' })).json()) as {
          others: Array<{ host: string }>;
        }
      ).others[0]!.host,
    ).toBe('zebra.com');
    expect((await call('POST', '/start', { cookie }, { month: 'soon' })).status).toBe(400);
    expect(
      ((await (await call('POST', '/start', { cookie }, { month: '2026-01' })).json()) as { start: string }).start,
    ).toBe('2026-01');
    await settled(['zebra.com', 'contoso.com', 'fabrikam.com']);
  });
});
