import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

const { config } = await import('../config');
const { createSite, db, getSite, kvSet } = await import('../db/app');
const { createApp } = await import('../app');
const { createSession, createTeam, createUser } = await import('../auth/accounts');
const { library, setItem, trafficView } = await import('../grow/traffic');
const {
  INTRODUCED,
  linkMapForTests,
  linkMapView,
  memoryLeft,
  planLinkMap,
  readApart,
  readForAll,
  REST_MS,
  waitingFor,
} = await import('./linkmap');
const { web } = await import('./little-web');
const { mapName, openPlaces } = await import('./open');
const { whoIsIt } = await import('./who');
type Kept = import('./linkmap').KeptLinkMap;
type Ask = import('./read').Ask;

/** The job around the reader (read.test.ts proves the reader). No map is fetched, and every site is made up. */

const MAP = 'cc-main-2026-oct-nov-dec';
const HOUR = 3_600_000;
const ctx = { signal: new AbortController().signal, progress: () => {} };
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
let n = 0;
const stamp = Date.now();

async function siteWith(rivals: string[], domain = `mine${++n}.example`) {
  const user = await createUser({
    email: `map${n}-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Map', user.id);
  const site = await createSite({ domain, teamId: team.id });
  if (rivals.length)
    await library.write(site.id, 'gaps', {
      at: 0,
      given: rivals.map((host) => ({ name: host.split('.')[0], host })),
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
  return { site, cookie: `rt_s=${await createSession(user.id)}` };
}

let asked: Ask[][] = [];
const answers = (asks: Ask[]) => {
  asked.push(asks);
  return {
    map: MAP,
    sites: 126,
    given: 1526,
    answers: asks.map((a) => ({
      id: a.id,
      links: Object.fromEntries([a.own, ...a.rivals].map((h, i) => [h, i ? 40 * i : 2])),
      theirs: 39,
      both: 1,
      yours: 1,
      places: [
        { host: 'lists.invalid', rank: 9, gives: 300, rivals: a.rivals },
        { host: 'news.invalid', rank: 12, gives: 900, rivals: [a.rivals[0]!] },
      ],
    })),
  };
};

beforeEach(async () => {
  config.webMaps = true;
  asked = [];
  await db.run("DELETE FROM grow_library WHERE doc IN ('gaps', 'profile', 'linkmap')");
  await db.run("DELETE FROM jobs WHERE kind = 'linkmap'");
  await kvSet('linkmap:last', null);
  linkMapForTests(
    async (_, asks) => answers(asks),
    async () => ({ id: MAP, sites: 126, links: 1526 }),
  );
});
afterEach(() => {
  config.webMaps = false;
  linkMapForTests(null);
});

describe('whose turn it is', () => {
  test('a site waits when it has rivals the map was not read for, and only then', async () => {
    const a = await siteWith(['rival.example']);
    await siteWith([]);
    expect((await waitingFor(MAP)).map((x) => x.id)).toEqual([a.site.id]);
    expect(await readForAll(ctx)).toBe(1);
    expect(await waitingFor(MAP)).toEqual([]);
    // Another rival, and a newer map: it waits again.
    await library.write(a.site.id, 'gaps', {
      at: 0,
      given: [
        { name: 'Rival', host: 'rival.example' },
        { name: 'New', host: 'new.example' },
      ],
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
    expect((await waitingFor(MAP))[0]).toMatchObject({ id: a.site.id, rivals: ['rival.example', 'new.example'] });
    // What the night crew learned by reading a place is no part of the map: the newer map leaves it standing.
    const had = (await library.read<Kept | null>(a.site.id, 'linkmap', null))!;
    const page = { url: `https://${had.places[0]!.host}/best`, title: 'Best apps' };
    await library.write(a.site.id, 'linkmap', {
      ...had,
      places: had.places.map((x, i) => (i === 0 ? { ...x, page, paid: true } : x)),
    });
    await readForAll(ctx);
    const now = (await library.read<Kept | null>(a.site.id, 'linkmap', null))!;
    expect(now.rivals).toEqual(['rival.example', 'new.example']);
    expect(now.places.find((x) => x.host === had.places[0]!.host)).toMatchObject({ page, paid: true });
    expect((await waitingFor('cc-main-2027-jan-feb-mar')).map((x) => x.id)).toEqual([a.site.id]);
  });

  test('at most one reading a day, and none when nobody waits', async () => {
    const now = Date.now();
    await siteWith(['rival.example']);
    expect(await planLinkMap(now)).toBe(true);
    // It ran (or failed): the next one rests, whoever comes.
    await db.run("DELETE FROM jobs WHERE kind = 'linkmap'");
    await readForAll(ctx, now);
    await siteWith(['another.example']);
    expect(await planLinkMap(now + 2 * HOUR)).toBe(false);
    expect(await planLinkMap(now + REST_MS + 1)).toBe(true);
    await db.run("DELETE FROM jobs WHERE kind = 'linkmap'");
    await readForAll(ctx, now + REST_MS + 1);
    expect(await planLinkMap(now + 2 * REST_MS + 2)).toBe(false);
  });

  test('a look that finds nobody waiting is kept, so Common Crawl is not asked again every half hour', async () => {
    const now = Date.now();
    await kvSet('linkmap:last', { at: now - 8 * 24 * HOUR, map: MAP, sites: 126, answered: 0, tookS: 0 });
    expect(await planLinkMap(now)).toBe(true);
    await db.run("DELETE FROM jobs WHERE kind = 'linkmap'");
    expect(await readForAll(ctx, now)).toBe(0);
    expect(asked).toHaveLength(0);
    expect(await planLinkMap(now + HOUR)).toBe(false);
  });

  test('a reading that fails is not tried again at once, and what was known stays', async () => {
    const a = await siteWith(['rival.example']);
    await readForAll(ctx);
    const had = await library.read<Kept | null>(a.site.id, 'linkmap', null);
    await library.write(a.site.id, 'gaps', {
      at: 0,
      given: [{ name: 'Other', host: 'other.example' }],
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
    linkMapForTests(
      async () => {
        throw new Error('the line dropped');
      },
      async () => ({ id: MAP, sites: 126, links: 1526 }),
    );
    const now = Date.now() + REST_MS;
    await expect(readForAll(ctx, now)).rejects.toThrow('the line dropped');
    expect(await planLinkMap(now + HOUR)).toBe(false);
    expect(await library.read<Kept | null>(a.site.id, 'linkmap', null)).toEqual(had);
  });
});

describe('the program that reads', () => {
  const files = web(
    {
      'lists.example': ['rival-a.example'],
      'fan.example': ['mine.example'],
      'mine.example': [],
      'rival-a.example': [],
    },
    ['lists.example', 'fan.example', 'mine.example', 'rival-a.example'],
  );

  test('runs apart with none of our keys, says how far it is, and hands back the answer', async () => {
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const what = /domain-(\w+)\.txt\.gz$/.exec(new URL(req.url).pathname)?.[1] ?? '';
        seen.push(what);
        const all = Bun.gzipSync(files[what]!);
        const from = Number(/bytes=(\d+)-/.exec(req.headers.get('range') ?? '')?.[1] ?? 0);
        return new Response(all.subarray(from), {
          status: 206,
          headers: { 'content-range': `bytes ${from}-${all.length - 1}/${all.length}`, etag: '"1"' },
        });
      },
    });
    process.env.LINKMAP_FROM = `http://127.0.0.1:${server.port}`;
    const progress: unknown[] = [];
    try {
      const r = await readApart(MAP, [{ id: 'a', own: 'mine.example', rivals: ['rival-a.example'] }], {
        signal: new AbortController().signal,
        progress: (p) => void progress.push(p),
      });
      expect(seen).toEqual(['ranks', 'vertices', 'edges']);
      expect(r).toMatchObject({
        map: MAP,
        sites: 4,
        given: 2,
        answers: [
          {
            id: 'a',
            links: { 'mine.example': 1, 'rival-a.example': 1 },
            theirs: 1,
            both: 0,
            yours: 1,
            places: [{ host: 'lists.example', rivals: ['rival-a.example'] }],
          },
        ],
      });
      expect(progress).toContainEqual({ at: 'vertices 1' });
    } finally {
      await server.stop(true);
      delete process.env.LINKMAP_FROM;
    }
  });

  test('a reader that dies is a failed job, never an empty answer', async () => {
    let asks = 0;
    const server = Bun.serve({ port: 0, fetch: () => (asks++, new Response('no such file', { status: 404 })) });
    process.env.LINKMAP_FROM = `http://127.0.0.1:${server.port}`;
    try {
      await expect(
        readApart(MAP, [{ id: 'a', own: 'mine.example', rivals: ['rival-a.example'] }], ctx),
      ).rejects.toThrow(/reader stopped \(1\)/);
      expect(asks).toBe(1);
    } finally {
      await server.stop(true);
      delete process.env.LINKMAP_FROM;
    }
  });

  test('it goes by the memory Linux can give, not by what lies idle', () => {
    expect(memoryLeft('MemTotal:  4005000 kB\nMemFree:  90000 kB\nMemAvailable:  2100000 kB\n')).toBe(2_100_000 * 1024);
    expect(memoryLeft('')).toBeNull();
  });
});

describe('names on the map', () => {
  test('it knows whole domains; a free address is never taken for its host', () => {
    expect(mapName('www.app.rival.com')).toBe('rival.com');
    expect(mapName('shop.rival.co.uk')).toBe('rival.co.uk');
    expect(mapName('Mine.vercel.app')).toBe('mine.vercel.app');
    expect(mapName('vercel.app')).toBe('vercel.app');
  });

  test('two addresses of one rival are one rival, and your own other address is not a rival', async () => {
    const { site } = await siteWith(['app.rival.example', 'rival.example', `blog.mine${n + 1}.example`]);
    await readForAll(ctx);
    expect(asked[0]!.find((x) => x.id === site.id)!.rivals).toEqual(['rival.example']);
  });
});

describe('what the owner sees', () => {
  test('no rivals, waiting, ready, and a rival added since', async () => {
    const { site } = await siteWith([]);
    expect(await linkMapView(site)).toMatchObject({ state: 'no-rivals', next: null, read: null });
    await library.write(site.id, 'gaps', {
      at: 0,
      given: [{ name: 'Rival', host: 'rival.example' }],
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
    expect((await linkMapView(site)).state).toBe('waiting');
    await readForAll(ctx);
    const v = await linkMapView(site);
    expect(v).toMatchObject({
      state: 'ready',
      added: [],
      next: null,
      read: { map: MAP, theirs: 39, both: 1, yours: 1, names: { 'rival.example': 'Rival' } },
    });
    expect(JSON.stringify(v)).not.toContain('lists.invalid');
    await library.write(site.id, 'gaps', {
      at: 0,
      given: [
        { name: 'Rival', host: 'rival.example' },
        { name: 'New', host: 'new.example' },
      ],
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
    const later = await linkMapView(site);
    expect(later).toMatchObject({ state: 'ready', added: ['new.example'] });
    expect(later.next).toBeGreaterThan(Date.now() + REST_MS - HOUR);
  });

  test('a place is one more suggestion: named as the owner knows the rivals, and put aside in one press', async () => {
    const { site } = await siteWith(['rival.example', 'second.example']);
    await readForAll(ctx);
    const places = async () =>
      (await trafficView(getSite(site.id)!)).recommend
        .filter((r) => r.kind === 'map')
        .map((r) => `${r.id} ${r.rivals?.join('+')} ${r.state}`);
    expect(await places()).toEqual(['map:lists.invalid rival+second open', 'map:news.invalid rival open']);
    await setItem(site, 'map:lists.invalid', 'skip');
    expect(await places()).toEqual(['map:news.invalid rival open', 'map:lists.invalid rival+second skip']);
  });

  test('a place that is gone, or links to you by now, is not offered', () => {
    const doc = {
      names: { 'rival.example': 'Rival' },
      places: [
        { host: 'dead.example', gone: true },
        { host: 'friend.example' },
        { host: 'good.example', name: 'Good' },
      ].map((p) => ({ rank: 1, gives: 200, rivals: ['rival.example'], ...p })),
    } as unknown as Kept;
    expect(openPlaces(doc, ['www.friend.example'])).toEqual([
      { host: 'good.example', name: 'Good', rivals: ['Rival'] },
    ]);
    expect(openPlaces(null, [])).toEqual([]);
  });

  test('the owner reads it, a stranger gets nothing', async () => {
    const { site, cookie } = await siteWith(['rival.example']);
    await readForAll(ctx);
    const url = `http://localhost/api/sites/${site.domain}/grow/linkmap`;
    expect(await (await app.request(url, { headers: { cookie } })).json()).toMatchObject({ state: 'ready' });
    expect((await app.request(url)).status).toBe(401);
    const other = await siteWith([]);
    expect((await app.request(url, { headers: { cookie: other.cookie } })).status).toBeGreaterThanOrEqual(403);
  });
});

describe('who a place is, in its own words', () => {
  const page =
    (html: string, status = 200, error?: string) =>
    async () => ({
      status,
      url: 'https://x.example/',
      headers: new Headers(),
      text: html,
      ms: 1,
      redirected: false,
      ...(error ? { error } : {}),
    });

  test('its name and one line from its front page', async () => {
    expect(
      await whoIsIt(
        'uneed.example',
        page(
          '<title>Uneed · Launch your product</title><meta name="description" content="A daily  launch\nplatform for makers."><h1>Hi</h1>',
        ),
      ),
    ).toEqual({ name: 'Uneed', line: 'A daily launch platform for makers.' });
    expect(
      (
        await whoIsIt(
          'picktool.example',
          page('<meta property="og:site_name" content="Picktool.AI |"><title>Tools</title><h1>x</h1>'),
        )
      ).name,
    ).toBe('Picktool.AI');
    const long = (
      await whoIsIt(
        'long.example',
        page(`<title>Long</title><meta name="description" content="${'many words '.repeat(40)}"><h1>x</h1>`),
      )
    ).line!;
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith('words…') || long.endsWith('many…')).toBe(true);
  });

  test('dead or for sale is gone; closed to our reader is only unknown', async () => {
    expect(await whoIsIt('a.example', page('', 404))).toEqual({ gone: true });
    expect(await whoIsIt('b.example', page('', 0, 'getaddrinfo ENOTFOUND b.example'))).toEqual({ gone: true });
    expect(
      await whoIsIt(
        'c.example',
        page('<title>c.example</title><meta name="description" content="This domain is for sale"><h1>x</h1>'),
      ),
    ).toEqual({ gone: true });
    expect(await whoIsIt('d.example', page('Just a moment', 403))).toEqual({});
    expect(await whoIsIt('e.example', page('', 0, 'timed out'))).toEqual({});
  });

  test('only the first places are opened', () => {
    expect(INTRODUCED).toBeLessThanOrEqual(24);
  });
});
