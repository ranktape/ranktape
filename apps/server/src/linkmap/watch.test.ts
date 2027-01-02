import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Fetcher } from '@ranktape/engine';

const { createSite, db, getSite } = await import('../db/app');
const { createApp } = await import('../app');
const { createSession, createTeam, createUser } = await import('../auth/accounts');
const { library } = await import('../grow/traffic');
const { Book, bookAgain } = await import('./book');
const { buildBook } = await import('./build');
const { hidesLinks, isQuiet } = await import('./answer');
const { bestFirst, factsOf, madeOf, moved, shares } = await import('./domain');
const { askMap, linkMapForTests, linkMapView, planLinkMap, readApart } = await import('./linkmap');
const { realScale, web } = await import('./little-web');
const { domainView, linkFrom, lookAt, nextLinks, placeWithout, weekAgo, workDomain } = await import('./watch');
const { noticedIn, receiptFor } = await import('../notice/notice');
const { sendDomain } = await import('../night/send');
type Site = import('../db/app').Site;
type Kept = import('./linkmap').KeptLinkMap;
type BookOf = import('./book').Book;

/**
 * A domain's strength, day by day, on a little web of its own. Every place is checked against the score
 * worked out from the list of links (little-web.ts), and a page "opened" here is one written in this file.
 */

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-25T09:00:00Z');
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const home = mkdtempSync(join(tmpdir(), 'rt-domain-'));
/** Two hundred quiet websites, so that a place means something, and the ones this is about. */
const LINKS: Record<string, string[]> = {
  ...Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [`quiet${i}.example`, i < 60 ? [`hub${i % 6}.example`] : []]),
  ),
  ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`hub${i}.example`, ['lists.example', 'press.example']])),
  'lists.example': ['rival-a.example', 'rival-b.example'],
  'press.example': ['rival-a.example', ...Array.from({ length: 30 }, (_, i) => `quiet${100 + i}.example`)],
  'friend.example': ['mine.example'],
  'rival-a.example': [],
  'rival-b.example': [],
  'mine.example': [],
};
const served = (files: Record<string, string>): typeof fetch =>
  (async (url: string) => {
    const all = gzipSync(files[/domain-(\w+)\.txt\.gz$/.exec(url)?.[1] ?? ''] ?? '');
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;
const make = async (map: string, links: Record<string, string[]>) => {
  await buildBook(map, { home, fetcher: served(web(links, Object.keys(links))) });
  return Book.open(join(home, map));
};
let first: BookOf;
let second: BookOf;
/** The next map: a real link has come, and one place links to nobody any more. */
const LATER = { ...LINKS, 'lists.example': [...LINKS['lists.example']!, 'mine.example'] };
beforeAll(async () => {
  [first, second] = [await make('cc-main-2026-oct-nov-dec', LINKS), await make('cc-main-2027-jan-feb-mar', LATER)];
});
afterAll(async () => {
  bookAgain(null);
  linkMapForTests(null);
  await Promise.all([first.close(), second.close()]);
  rmSync(home, { recursive: true, force: true });
});

let n = 0;
const stamp = Date.now().toString(36);
async function owner(domain: string, rivals: string[] = []) {
  const user = await createUser({
    email: `domain${++n}-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Domain', user.id);
  await db.run('DELETE FROM sites WHERE domain = ?', domain);
  const site = await createSite({ domain, teamId: team.id });
  if (rivals.length)
    await library.write(site.id, 'gaps', {
      at: 0,
      given: rivals.map((host) => ({ name: host.split('.')[0]!, host })),
      result: { read: [], gaps: [], kinds: [], aboutYou: [] },
    });
  return { site, cookie: `rt_s=${await createSession(user.id)}` };
}
/** Pages of the outside world: an address and what stands there. Everything else is closed to us. */
const pages = (what: Record<string, string | number>, opened: string[] = []): Fetcher =>
  (async (url: string) => {
    opened.push(url);
    const is = what[url] ?? 403;
    return {
      status: typeof is === 'number' ? is : 200,
      url,
      headers: new Headers(),
      text: typeof is === 'string' ? is : '',
      ms: 1,
      redirected: false,
    };
  }) as unknown as Fetcher;
const link = (to: string) =>
  `<html><body><h1>Good tools</h1><p>We like <a href="https://${to}/">this one</a>.</p></body></html>`;
const yours = (site: Site, ...urls: string[]) =>
  library.write(
    site.id,
    'links',
    urls.map((url) => ({ url, by: 'you', addedAt: NOW, live: true })),
  );

// No ClickHouse here: who sent visits can't be asked, which the log says each time.
const quiet = console.error;
beforeEach(() => {
  console.error = () => {};
  bookAgain(first);
});
afterAll(() => {
  console.error = quiet;
});

describe('one domain, worked out from the map', () => {
  test('its place, its strength and who gives it, and the parts add up to a hundred', async () => {
    const m = await madeOf(first, 'rival-a.example');
    expect(m.facts).toMatchObject({ links: 2, gives: 0 });
    expect(m.from.map((g) => g.host).sort()).toEqual(['lists.example', 'press.example']);
    // lists.example gives half of itself to each of two; press.example a thirty-first.
    expect(m.from[0]!.host).toBe('lists.example');
    expect(m.from.reduce((a, g) => a + g.part, 0) + m.rest.part).toBeCloseTo(100, 0);
    expect(m.rest).toEqual({ part: 0, many: 0 });
  });
  test('nobody links to it: no place, no strength, and nobody is said to give anything', async () => {
    for (const host of ['quiet0.example', 'never-met.example'])
      expect(await madeOf(first, host)).toMatchObject({
        facts: { place: null, strength: null, links: 0 },
        from: [],
        rest: { part: 0, many: 0 },
      });
  });
  test('a small step is told apart from what every website does by itself', () => {
    expect([
      moved({ place: 200_000, strength: 34 }, { strength: 33 }),
      moved({ place: 200_000, strength: 34 }, { strength: 36 }),
      moved({ place: 200_000, strength: 34 }, { strength: 28 }),
    ]).toEqual(['as others', 'up', 'down']);
  });
});

/**
 * "#52, up 9 in a week" on the Dashboard: held against the place it had a week ago, never against the day we
 * first looked.
 */
describe('the place it had a week ago', () => {
  const URL = 'https://lists.example/best';
  const look = async (site: Site, day: number, there = true) =>
    (await workDomain(site, {
      now: NOW + day * DAY,
      book: first,
      fetcher: pages({ [URL]: there ? link('mine.example') : '<p>gone</p>' }),
    }))!;

  test('is none until it was watched for a week, and then the one it had seven days before', async () => {
    const { site } = await owner('mine.example');
    const start = await look(site, 0);
    expect(start.places).toEqual([{ at: NOW, place: start.now.place }]);
    expect(weekAgo(start, NOW)).toBeNull();
    await yours(site, URL);
    const up = await look(site, 2);
    expect(up.now.place!).toBeLessThan(start.now.place!);
    // Two days of watching are no week: the better place is no news yet.
    expect(weekAgo(up, NOW + 2 * DAY)).toBeNull();
    expect(weekAgo(up, NOW + 7 * DAY)).toBe(start.now.place);
    expect(weekAgo(up, NOW + 8.9 * DAY)).toBe(start.now.place);
    // A week after it rose it stands where it stood a week ago.
    expect(weekAgo(up, NOW + 9 * DAY)).toBe(up.now.place);
  });

  test('writes a day down only when the place moved, and forgets it all when the address is another one', async () => {
    const { site } = await owner('mine.example');
    await yours(site, URL);
    await look(site, 0);
    const same = await look(site, 1);
    expect(same.places).toHaveLength(1);
    const gone = await look(site, 9, false);
    expect(gone.places!.map((p) => p.at)).toEqual([NOW, NOW + 9 * DAY]);
    expect(gone.places![1]!.place!).toBeGreaterThan(gone.places![0]!.place!);
    const elsewhere = (await workDomain(
      { ...site, domain: 'rival-b.example' },
      { now: NOW + 10 * DAY, book: first, fetcher: pages({}) },
    ))!;
    expect(elsewhere.places).toEqual([{ at: NOW + 10 * DAY, place: elsewhere.now.place }]);
  });

  test('one watched since before places were kept starts from where it stood then', async () => {
    const { site } = await owner('mine.example');
    const start = await look(site, 0);
    const { places: _, ...old } = start;
    await library.write(site.id, 'domain', old);
    expect(weekAgo(old as typeof start, NOW + 30 * DAY)).toBeNull();
    await yours(site, URL);
    const next = await look(site, 3);
    expect(next.places!.map((p) => p.place)).toEqual([start.now.place, next.now.place]);
    expect(weekAgo(next, NOW + 7 * DAY)).toBe(start.now.place);
  });
});

describe('a link younger than the map', () => {
  test('is looked for on the page, and counted by the map’s own arithmetic once it was seen', async () => {
    const { site } = await owner('mine.example', ['rival-a.example']);
    const before = (await workDomain(site, { now: NOW, book: first, fetcher: pages({}) }))!;
    expect(before.now).toEqual({
      place: before.base.place,
      strength: before.base.strength,
      links: 1,
      from: before.base.from,
      rest: before.base.rest,
    });
    expect(before.now.from.map((g) => [g.host, g.part])).toEqual([['friend.example', 100]]);
    await yours(site, 'https://lists.example/best');
    const after = (await workDomain(site, {
      now: NOW + DAY,
      book: first,
      fetcher: pages({ 'https://lists.example/best': link('mine.example') }),
    }))!;
    expect(after.found).toMatchObject([
      { host: 'lists.example', url: 'https://lists.example/best', how: 'yours', state: 'there' },
    ]);
    expect(after.now.links).toBe(2);
    expect(after.now.place!).toBeLessThan(before.now.place!);
    expect(after.base).toEqual(before.base);
    // The new one stands among those who make it strong, by what it brings, and the parts still add up.
    expect(after.now.from.find((g) => g.host === 'lists.example')).toMatchObject({ since: NOW + DAY });
    expect(after.now.from.reduce((a, g) => a + g.part, 0)).toBeCloseTo(100, 0);
    // What the real next map says about the same link is where we said it would stand, give or take a place:
    // every other site moves a little too.
    const then = await factsOf(second, 'mine.example');
    expect(Math.abs(then.place! - after.now.place!)).toBeLessThanOrEqual(1);
  });
  test('gone from the page it is gone from the sum; a page closed to us changes nothing', async () => {
    const { site } = await owner('mine.example');
    const url = 'https://lists.example/best';
    await yours(site, url);
    await workDomain(site, { now: NOW, book: first, fetcher: pages({ [url]: link('mine.example') }) });
    const closed = (await workDomain(site, { now: NOW + 8 * DAY, book: first, fetcher: pages({ [url]: 403 }) }))!;
    expect(closed.found[0]).toMatchObject({ state: 'there', looked: NOW + 8 * DAY });
    await library.write(site.id, 'links', []);
    const gone = (await workDomain(site, {
      now: NOW + 16 * DAY,
      book: first,
      fetcher: pages({ [url]: '<p>Nothing here about you.</p>' }),
    }))!;
    expect(gone.found[0]).toMatchObject({ state: 'gone' });
    expect(gone.now).toMatchObject({
      place: gone.base.place,
      strength: gone.base.strength,
      links: 1,
      from: gone.base.from,
    });
  });
  test('one the map has already is in its number: never counted twice, and no page is opened for it', async () => {
    const { site } = await owner('mine.example');
    await yours(site, 'https://friend.example/post');
    const opened: string[] = [];
    const d = (await workDomain(site, { now: NOW, book: first, fetcher: pages({}, opened) }))!;
    expect(d.found).toEqual([]);
    expect(d.now.links).toBe(1);
    expect(opened).toEqual([]);
  });
  test('a website the map has never met is a link that adds nothing we could count', async () => {
    const { site } = await owner('mine.example');
    await yours(site, 'https://brand-new.example/');
    const d = (await workDomain(site, {
      now: NOW,
      book: first,
      fetcher: pages({ 'https://brand-new.example/': link('mine.example') }),
    }))!;
    expect(d.found[0]).toMatchObject({ host: 'brand-new.example', place: null, share: 0, state: 'there' });
    expect(d.now).toMatchObject({
      place: d.base.place,
      strength: d.base.strength,
      links: 2,
      from: d.base.from,
      rest: { part: 0, many: 1 },
    });
  });
  test('inboxes, editors and the site itself are never links', async () => {
    const { site } = await owner('mine.example');
    await yours(
      site,
      'https://mail.google.com/x',
      'https://lovable.dev/projects/1',
      'https://blog.mine.example/',
      'https://www.notion.so/page',
      'nonsense',
    );
    const d = (await workDomain(site, { now: NOW, book: first, fetcher: pages({}) }))!;
    expect(d.found.map((f) => f.host).filter((h) => h !== 'notion.so')).toEqual([]);
  });
  test('a link in words with our address on a page of somebody else', async () => {
    expect(
      await lookAt('https://a.example/x', 'mine.example', pages({ 'https://a.example/x': link('www.mine.example') })),
    ).toBe('there');
    expect(
      await lookAt('https://a.example/x', 'mine.example', pages({ 'https://a.example/x': link('notmine.example') })),
    ).toBe('gone');
    expect(await lookAt('https://a.example/x', 'mine.example', pages({ 'https://a.example/x': 404 }))).toBe('gone');
    expect(await lookAt('https://a.example/x', 'mine.example', pages({ 'https://a.example/x': 503 }))).toBeNull();
  });
});

describe('the owner is told', () => {
  const news = (site: Site) => noticedIn(site.id, '2026-01-01', '2028-01-01', 20);
  const best = 'https://lists.example/best';
  test('a link that came, with how far it moved the domain; nothing on the first look, and never twice', async () => {
    const { site } = await owner('mine.example');
    await yours(site, 'https://press.example/you');
    const first1 = (await workDomain(site, {
      now: NOW,
      book: first,
      fetcher: pages({ 'https://press.example/you': link('mine.example') }),
    }))!;
    expect(first1.found).toMatchObject([{ host: 'press.example', state: 'there' }]);
    expect(await news(site)).toEqual([]);
    await yours(site, 'https://press.example/you', best);
    const d = (await workDomain(site, {
      now: NOW + DAY,
      day: '2026-12-25',
      book: first,
      fetcher: pages({ [best]: link('mine.example') }),
    }))!;
    const [n0, n1] = [first1.now.place!, d.now.place!].map((x) => x.toLocaleString('en-US'));
    expect(await news(site)).toMatchObject([
      {
        id: 'links-came-2026-12-25-lists.example',
        kind: 'win',
        title: 'lists.example links to you now',
        detail: `It moved you from #${n0} to #${n1} among all websites.`,
        action: { view: 'grow', params: { tab: 'domain' } },
      },
    ]);
    expect((await receiptFor(site.id, 'links-came-2026-12-25-lists.example'))!.facts).toMatchObject({
      kind: 'links',
      hosts: ['lists.example'],
      pages: [best],
      place: { before: first1.now.place, now: d.now.place },
    });
    await workDomain(site, { now: NOW + 2 * DAY, book: first, fetcher: pages({}) });
    expect(await news(site)).toHaveLength(1);
    // The same one link, told apart from the others.
    expect(await linkFrom(site, 'www.lists.example')).toEqual({ there: true, from: first1.now.place, to: d.now.place });
    expect(await linkFrom(site, 'friend.example')).toEqual({ there: true, from: null, to: null });
    expect((await linkFrom(site, 'quiet3.example')).there).toBe(false);
    expect([placeWithout(d, NOW), placeWithout(d, NOW - DAY), placeWithout(d, NOW + DAY)]).toEqual([
      first1.now.place,
      d.base.place,
      d.now.place,
    ]);
  });
  test('two at once are one piece of news, and one the map can’t count promises nothing', async () => {
    const { site } = await owner('mine.example');
    await workDomain(site, { now: NOW, book: first, fetcher: pages({}) });
    await yours(site, 'https://brand-new.example/');
    await workDomain(site, {
      now: NOW + DAY,
      book: first,
      fetcher: pages({ 'https://brand-new.example/': link('mine.example') }),
    });
    await yours(site, 'https://brand-new.example/', best, 'https://hub1.example/x');
    await workDomain(site, {
      now: NOW + 2 * DAY,
      book: first,
      fetcher: pages({ [best]: link('mine.example'), 'https://hub1.example/x': link('mine.example') }),
    });
    const said = await news(site);
    expect(said.map((x) => x.title)).toEqual(['2 new links to you', 'brand-new.example links to you now']);
    expect(said[0]!.detail).toMatch(
      /^(lists\.example and hub1\.example|hub1\.example and lists\.example)\. Together they moved you from #\d+ to #\d+ among all websites\.$/,
    );
    expect(said[1]).toMatchObject({
      detail: "The map of the web can't count that yet, and people can come from it today.",
    });
    expect(said[1]).not.toHaveProperty('stat');
  });
  test('a link that went, and a new map that moved the domain further than others like it', async () => {
    const { site } = await owner('mine.example');
    await yours(site, best);
    await workDomain(site, { now: NOW, book: first, fetcher: pages({ [best]: link('mine.example') }) });
    await library.write(site.id, 'links', []);
    await workDomain(site, {
      now: NOW + 8 * DAY,
      book: first,
      fetcher: pages({ [best]: '<p>Nothing here about you.</p>' }),
    });
    expect(await news(site)).toMatchObject([
      {
        kind: 'warning',
        title: "lists.example doesn't link to you any more",
        detail: 'We opened the page and the link was gone.',
      },
    ]);
    const d = (await workDomain(site, { now: NOW + 30 * DAY, book: second, fetcher: pages({}) }))!;
    expect(d.move).toBe('up');
    expect((await news(site))[0]).toMatchObject({
      id: 'links-map-cc-main-2027-jan-feb-mar',
      kind: 'win',
      short: 'Your domain climbed',
      detail: `The new map of the web is in. On the last one you stood at #${d.past[0]!.place!.toLocaleString('en-US')}, and websites like yours moved less.`,
    });
  });
});

describe('a new map', () => {
  test('keeps where it stood, says how it moved, and the link it has met by now is no longer ours to add', async () => {
    const { site } = await owner('mine.example', ['rival-b.example']);
    await yours(site, 'https://lists.example/best');
    const was = (await workDomain(site, {
      now: NOW,
      book: first,
      fetcher: pages({ 'https://lists.example/best': link('mine.example') }),
    }))!;
    const now = (await workDomain(site, { now: NOW + 30 * DAY, book: second, fetcher: pages({}) }))!;
    expect(now.map).toBe('cc-main-2027-jan-feb-mar');
    expect(now.past).toEqual([
      { map: was.map, at: was.at, place: was.base.place, strength: was.base.strength, links: 1 },
    ]);
    expect(now.base.links).toBe(2);
    expect(now.found).toEqual([]);
    expect(now.now).toMatchObject({ place: now.base.place, strength: now.base.strength, links: 2 });
    expect(now.move).toBe('up');
    expect(now.rivals).toMatchObject([{ host: 'rival-b.example', links: 1 }]);
  });
  test('the same map is read once: the next day costs no look at it', async () => {
    const { site } = await owner('mine.example', ['rival-a.example']);
    const a = (await workDomain(site, { now: NOW, book: first, fetcher: pages({}) }))!;
    const asleep = new Proxy(first, {
      get: (b, k) =>
        k === 'links' || k === 'find'
          ? () => {
              throw new Error('the map was opened again');
            }
          : Reflect.get(b, k),
    }) as BookOf;
    const b = (await workDomain(site, { now: NOW + DAY, book: asleep, fetcher: pages({}) }))!;
    expect([b.base, b.now, b.rivals]).toEqual([a.base, a.now, a.rivals]);
  });
});

describe('what to get next', () => {
  const kept = (own: string, over: Partial<Kept> = {}): Kept => ({
    map: first.meta.map,
    at: NOW,
    own,
    rivals: ['rival-a.example'],
    names: { 'rival-a.example': 'Rival A' },
    sites: 1,
    links: {},
    theirs: 2,
    both: 0,
    yours: 1,
    v: 2,
    places: [
      { host: 'lists.example', rank: 1, gives: 2, rivals: ['rival-a.example'], name: 'Lists', line: 'Tools, listed.' },
      { host: 'press.example', rank: 2, gives: 31, rivals: ['rival-a.example'] },
      { host: 'sold.example', rank: 3, gives: 1, rivals: ['rival-a.example'], paid: true },
      { host: 'hides.example', rank: 3, gives: 4, rivals: ['rival-a.example'], quiet: true },
    ],
    ...over,
  });
  test('each with the place its link would bring; none that sells links, or hides them from the map', async () => {
    const { site } = await owner('mine.example', ['rival-a.example']);
    const d = (await workDomain(site, { now: NOW, book: first, fetcher: pages({}) }))!;
    const next = nextLinks(first, d, kept('mine.example'));
    expect(next.map((x) => x.host)).toEqual(['lists.example', 'press.example']);
    expect(next[0]).toMatchObject({ name: 'Lists', line: 'Tools, listed.', rivals: ['Rival A'] });
    expect(next[0]!.then.place).toBeLessThan(next[1]!.then.place);
    expect(next[1]!.then.place).toBeLessThanOrEqual(d.now.place!);
    // Somebody else's map, and one that links here by now.
    expect(nextLinks(first, d, kept('other.example'))).toEqual([]);
    expect(
      nextLinks(
        first,
        {
          ...d,
          found: [
            {
              host: 'lists.example',
              url: null,
              how: 'visit',
              state: 'there',
              at: NOW,
              looked: NOW,
              place: 1,
              share: 0.01,
            },
          ],
        },
        kept('mine.example'),
      ).map((x) => x.host),
    ).toEqual(['press.example']);
  });
  test('likely and useful first: the giant with one link to one of them stands last', () => {
    const book = { scale: realScale() } as BookOf;
    const rivals = { a: 780, b: 1_900, c: 2_400, d: 3_100 };
    const places = [
      { host: 'one-link-from-a-giant.example', rank: 26, gives: 20_240, rivals: ['b'] },
      { host: 'links-to-everybody.example', rank: 920_286, gives: 15_144, rivals: ['a', 'b'] },
      { host: 'marketplace.example', rank: 562, gives: 4_636, rivals: ['a', 'b', 'c', 'd'] },
      { host: 'directory.example', rank: 51_425, gives: 5_850, rivals: ['a', 'b'] },
      { host: 'compares-them.example', rank: 79_635, gives: 160, rivals: ['a', 'b', 'c', 'd'] },
    ];
    const order = bestFirst(book, places, rivals, { score: book.scale.base, links: 0 }).map((p) => p.host);
    expect([order.slice(0, 2), order.at(-1)]).toEqual([
      ['marketplace.example', 'compares-them.example'],
      'one-link-from-a-giant.example',
    ]);
    expect(bestFirst(book, [], rivals, { score: book.scale.base, links: 0 })).toEqual([]);
    // For a website that stands high already, the list that links to everybody adds nothing any more.
    expect(
      bestFirst(book, places, rivals, { score: book.scale.scoreAt(400_000), links: 220 })
        .map((p) => p.host)
        .slice(-2),
    ).toEqual(['directory.example', 'links-to-everybody.example']);
  });
  test('a website that hides its links from the map is told apart from one that rarely links', async () => {
    // Medium, Reddit and X on the real map; a directory, a company, and a small blog.
    expect(
      [
        [441_606, 43],
        [700_948, 416],
        [2_092_917, 284],
      ].map(([links, gives]) => isQuiet(links!, gives!)),
    ).toEqual([true, true, true]);
    expect(
      [
        [1_675, 5_850],
        [43_314, 4_636],
        [70, 1],
      ].map(([links, gives]) => isQuiet(links!, gives!)),
    ).toEqual([false, false, false]);
    expect((await shares(first, ['lists.example', 'never-met.example'])).get('lists.example')).toMatchObject({
      quiet: false,
    });
    // A link that is there, or that somebody asks about, is another matter: Stripe and Tailwind give little,
    // and the map sees all of it. What people post on LinkedIn or Product Hunt it doesn't, and of The New
    // York Times it sees nothing.
    expect(
      (
        [
          ['stripe.com', 772_776, 6_192],
          ['tailwindcss.com', 230_431, 198],
          ['github.com', 863_401, 202_880],
          ['smallblog.example', 70, 1],
        ] as const
      ).map(([host, links, gives]) => hidesLinks(host, links, gives)),
    ).toEqual([false, false, false, false]);
    expect(
      (
        [
          ['linkedin.com', 7_738_274, 1_179],
          ['producthunt.com', 38_888, 177],
          ['medium.com', 441_606, 43],
          ['nytimes.com', 480_875, 0],
        ] as const
      ).map(([host, links, gives]) => hidesLinks(host, links, gives)),
    ).toEqual([true, true, true, true]);
    expect((await shares(first, ['never-met.example'])).size).toBe(0);
  });
  test('what the owner did or put aside makes room, and each comes with the words to start from', async () => {
    const { site } = await owner('mine.example', ['rival-a.example']);
    await library.write(site.id, 'linkmap', kept('mine.example'));
    await workDomain(site, { now: NOW, book: first, fetcher: pages({}) });
    const v = await domainView(site, NOW);
    expect(v).toMatchObject({ state: 'ready', noRivals: false, looking: false });
    expect(v.next.map((n) => [n.host, n.item.id, n.item.state])).toEqual([
      ['lists.example', 'map:lists.example', 'open'],
      ['press.example', 'map:press.example', 'open'],
    ]);
    expect(v.next[0]!.item).toMatchObject({
      kind: 'map',
      where: 'Lists',
      about: 'Tools, listed.',
      why: 'It links to Rival A.',
      links: [{ href: 'https://lists.example/' }],
    });
    expect(v.next[0]!.item.draft).toContain('I make Mine (mine.example)');
    // Both together bring more than the better one alone.
    expect(v.together!.many).toBe(2);
    expect(v.together!.strength).toBeGreaterThan(v.next[0]!.then.strength);
    await library.write(site.id, 'states', {
      'map:lists.example': { state: 'skip', at: NOW },
      'map:press.example': { state: 'ai', at: NOW },
    });
    const later = await domainView(site, NOW);
    expect(later.next.map((n) => [n.host, n.item.state])).toEqual([['press.example', 'ai']]);
    expect(later.together).toBeNull();
  });
  test('an address that was changed is not shown the old one’s strength', async () => {
    const { site } = await owner('mine.example');
    await workDomain(site, { now: NOW, book: first, fetcher: pages({}) });
    await db.run('DELETE FROM sites WHERE domain = ?', 'rival-a.example');
    await db.run('UPDATE sites SET domain = ? WHERE id = ?', 'rival-a.example', site.id);
    expect(await domainView({ ...site, domain: 'rival-a.example' }, NOW)).toMatchObject({
      state: 'working',
      domain: null,
      next: [],
    });
  });
});

describe('with the map on our own disk', () => {
  test('a website that asks is answered by itself, in a program of its own', async () => {
    const { site, cookie } = await owner('mine.example', ['rival-a.example', 'rival-b.example']);
    expect(await planLinkMap(NOW)).toBe(false);
    const r = await readApart(first.meta.map, [{ id: 'a', own: 'mine.example', rivals: ['rival-a.example'] }], {
      signal: new AbortController().signal,
      progress: () => {},
    });
    expect(r).toMatchObject({
      map: first.meta.map,
      answers: [{ id: 'a', links: { 'mine.example': 1, 'rival-a.example': 2 }, theirs: 2, both: 0, yours: 1 }],
    });
    expect(r.answers[0]!.places.map((p) => p.host).sort()).toEqual(['lists.example', 'press.example']);

    linkMapForTests(async (map, asks) => ({ ...r, map, answers: asks.map((a) => ({ ...r.answers[0]!, id: a.id })) }));
    const v = await linkMapView(site, NOW);
    expect(v).toMatchObject({ state: 'reading', soon: true, next: null });
    expect(
      (await db.all<{ id: string }>("SELECT id FROM jobs WHERE kind = 'linkmap' AND site_id = ?", site.id)).length,
    ).toBe(1);
    const res = await app.request(`http://localhost/api/sites/${site.domain}/grow/domain`, { headers: { cookie } });
    expect(await res.json()).toMatchObject({ state: 'working', domain: null, next: [], noRivals: false });
    expect((await app.request(`http://localhost/api/sites/${site.domain}/grow/domain`)).status).toBe(401);
  });
  test('answered, it is not asked again until a rival or the map changes', async () => {
    const { site } = await owner('mine.example', ['rival-a.example']);
    const doc = (over: Partial<Kept> = {}): Kept => ({
      v: 2,
      map: first.meta.map,
      at: NOW,
      own: 'mine.example',
      rivals: ['rival-a.example'],
      names: {},
      sites: 1,
      links: {},
      theirs: 0,
      both: 0,
      yours: 0,
      places: [],
      ...over,
    });
    await library.write(site.id, 'linkmap', doc());
    expect(await askMap(site, NOW)).toBe(false);
    await library.write(site.id, 'linkmap', doc({ rivals: ['somebody.example'] }));
    expect(await askMap(site, NOW)).toBe(true);
    await db.run('DELETE FROM jobs WHERE site_id = ?', site.id);
    await library.write(site.id, 'linkmap', doc({ map: 'cc-main-2026-sep-oct-nov' }));
    expect(await askMap(site, NOW)).toBe(true);
    await db.run('DELETE FROM jobs WHERE site_id = ?', site.id);
    // One made the way we did it before is asked for again.
    await library.write(site.id, 'linkmap', doc({ v: undefined }));
    expect(await askMap(site, NOW)).toBe(true);
    // It failed: the next look a minute later doesn't send it again, one after a while does.
    await db.run("UPDATE jobs SET state = 'failed', updated_at = ? WHERE site_id = ?", NOW, site.id);
    expect([await askMap(site, NOW + 60_000), await askMap(site, NOW + 11 * 60_000)]).toEqual([false, true]);
  });
  test('a made-up address is on no map, and a server without the map says so', async () => {
    const { site } = await owner(`shop${stamp}.local`);
    expect(await domainView(site, NOW)).toMatchObject({ state: 'none' });
    expect(await sendDomain(site, '2026-12-25', NOW)).toBe(false);
    bookAgain(null);
    process.env.LINKBOOK_DIR = join(home, 'nothing-here');
    try {
      const { site: real } = await owner('mine.example');
      expect(await domainView(getSite(real.id)!, NOW)).toMatchObject({ state: 'off', domain: null });
      expect(await workDomain(real, { now: NOW })).toBeNull();
    } finally {
      delete process.env.LINKBOOK_DIR;
    }
  });
});
