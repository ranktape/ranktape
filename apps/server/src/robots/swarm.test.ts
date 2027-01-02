import { describe, expect, test } from 'bun:test';
import { atLeast, normOf, speaksForeign, swarmsIn, type Look } from './swarm';
import { DAY, dice, people, PLACES, START, visit } from './swarm.sim';

const taken = (looks: Look[], days = 28) => swarmsIn(looks, days).flatMap((s) => s.visits);

describe('one robot, many names', () => {
  test('fourteen people from nine countries in 37 seconds are one robot; the people around them stay', () => {
    const r = dice(1);
    const crowd = people(r, 160);
    const lands = ['KH', 'ID', 'NG', 'PE', 'ES', 'IQ', 'CO', 'JP', 'IQ', 'PE', 'ID', 'KH', 'NG', 'AR'];
    const robot = lands.map((country, i) =>
      visit({
        at: START + 20 * DAY + i * 2800,
        country,
        entry: ['/a', '/b', '/', '/c', '/d', '/e', '/f'][i % 7]!,
        w: 1280,
      }),
    );
    const found = swarmsIn([...crowd, ...robot], 28);
    expect(found).toHaveLength(1);
    expect(found[0]!.shape).toBe('burst');
    expect(new Set(found[0]!.visits.map((v) => v.sid))).toEqual(new Set(robot.map((v) => v.sid)));
    expect(found[0]!.countries).toHaveLength(9);
  });

  test('a "new person" from one town every day, on another inner page each time, is a robot walking the site', () => {
    const r = dice(2);
    const robot = Array.from({ length: 21 }, (_, i) =>
      visit({ at: START + i * DAY * 1.1, country: 'HK', lang: 'zh', w: 1366, entry: `/p${i % 20}` }),
    );
    const found = swarmsIn([...people(r, 150), ...robot], 28);
    expect(found.map((s) => [s.shape, s.visits.length])).toEqual([['walk', 21]]);
  });

  test('on a busy website the robot is found among people with the same browser, by its screen', () => {
    const r = dice(3);
    const lands = ['KH', 'PE', 'ES', 'IQ', 'CO', 'JP', 'NG', 'AR', 'VN', 'UA'];
    const robot = lands.map((country, i) =>
      visit({ at: START + 9 * DAY + i * 3000, country, entry: `/p${i + 1}`, w: 1111 }),
    );
    const found = taken([...people(r, 20_000), ...robot]);
    expect(new Set(found.map((v) => v.sid))).toEqual(new Set(robot.map((v) => v.sid)));
  });

  test('somebody who came in the same minute, and left at once too, is not swept up with the robot', () => {
    const r = dice(5);
    const robot = ['KH', 'PE', 'ES', 'IQ', 'CO', 'JP', 'NG', 'AR'].map((country, i) =>
      visit({ at: START + 9 * DAY + i * 3000, country, entry: `/p${i + 1}`, w: 1111 }),
    );
    const bystander = visit({ at: START + 9 * DAY + 10_000, country: 'GB', w: 1920 });
    expect(new Set(taken([...people(r, 200), ...robot, bystander]).map((v) => v.sid))).toEqual(
      new Set(robot.map((v) => v.sid)),
    );
  });

  test('two in the same second, continents apart, on an inner page nobody links to', () => {
    const r = dice(4);
    const pair = [
      visit({ at: START + 5 * DAY, country: 'ID', entry: '/x' }),
      visit({ at: START + 5 * DAY + 900, country: 'IQ', entry: '/y' }),
    ];
    expect(taken([...people(r, 200), ...pair])).toHaveLength(2);
  });
});

describe('people are never set aside', () => {
  const none = (looks: Look[], days = 28) => expect(taken(looks, days)).toEqual([]);

  test('a front page sends hundreds in a few minutes', () => {
    const r = dice(10);
    const rush = people(r, 900, {
      quiet: 0.55,
      bare: 0.3,
      page: '/',
      at: () => START + 3 * DAY + r.next() * 20 * 60_000,
    });
    none([...people(r, 100), ...rush]);
  });
  test('a newsletter: everybody opens the same inner page within minutes, with no trail', () => {
    const r = dice(11);
    none([
      ...people(r, 100),
      ...people(r, 300, { quiet: 0.6, bare: 1, page: '/new', at: () => START + 3 * DAY + r.next() * 10 * 60_000 }),
    ]);
  });
  test('a class of forty from ten countries opens the link the teacher pasted, in half a minute', () => {
    const r = dice(12);
    none([
      ...people(r, 60),
      ...people(r, 40, { quiet: 0.5, bare: 1, page: '/lesson', at: () => START + 3 * DAY + r.next() * 30_000 }),
    ]);
  });
  test('two friends in two countries press the same link in the same second', () => {
    const r = dice(13);
    none([
      ...people(r, 60),
      visit({ at: START + DAY, country: 'ES', lang: 'es' }),
      visit({ at: START + DAY + 500, country: 'CO', lang: 'es' }),
    ]);
  });
  test('one reader who looks in every morning, under a new name each day', () => {
    const r = dice(14);
    none([
      ...people(r, 80),
      ...Array.from({ length: 28 }, (_, i) =>
        visit({ at: START + i * DAY, country: 'SE', lang: 'sv', w: 1728, entry: '/news' }),
      ),
    ]);
  });
  test('a website with one page has no inner page to be surprised by', () => {
    const r = dice(15);
    none(people(r, 400, { inner: 0, quiet: 0.7, bare: 0.8 }));
  });
  test('a browser that loses our last word makes its people look quiet, not like robots', () => {
    const r = dice(16);
    // Every Firefox visit looks quiet, also those a search engine sent: it is the browser, not a robot.
    none(
      people(r, 4000, { bare: 0.88, inner: 0.7, quiet: 0.25 }).map((v) =>
        v.browser === 'Firefox' ? { ...v, quiet: true } : v,
      ),
    );
  });
  test('whoever showed life once is a person on every visit', () => {
    const r = dice(17);
    const loyal = Array.from({ length: 60 }, (_, i) =>
      visit({
        vid: `same${i % 6}`,
        at: START + i * 0.4 * DAY,
        country: 'HK',
        lang: 'zh',
        w: 1366,
        entry: `/p${i % 9}`,
        quiet: i >= 6,
      }),
    );
    none([...people(r, 100), ...loyal]);
  });
  test('in a crowd that is half people nobody is touched: we would not know which ones', () => {
    const r = dice(19);
    const same = { country: 'HK', lang: 'zh', w: 1366 };
    const robot = Array.from({ length: 30 }, (_, i) =>
      visit({ ...same, at: START + i * 0.9 * DAY, entry: `/p${i % 20}` }),
    );
    const real = Array.from({ length: 16 }, (_, i) =>
      visit({ ...same, at: START + i * 1.6 * DAY, entry: `/p${i % 5}`, quiet: i % 2 === 0, bare: i % 4 !== 1 }),
    );
    none([...people(r, 100), ...robot, ...real]);
  });
  test('a website with a handful of visits', () => {
    const r = dice(18);
    for (let i = 0; i < 300; i++) none(people(r, 1 + Math.floor(r.next() * 12), { days: 7 }), 7);
  });

  test('over a thousand made-up websites of people only, fewer than one person in ten thousand is set aside', () => {
    const r = dice(99);
    let all = 0;
    let wrong = 0;
    for (let i = 0; i < 1000; i++) {
      // Every kind of audience: loyal or fleeting, from one country or all, a blog or a one-page shop, small
      // or busy.
      const n = Math.round(10 ** (1 + r.next() * 2.2));
      const local = r.chance(0.3) ? [r.pick(PLACES)] : undefined;
      const looks = people(r, n, {
        quiet: 0.15 + r.next() * 0.6,
        bare: 0.2 + r.next() * 0.7,
        inner: r.next() * 0.9,
        pages: 1 + Math.floor(r.next() * 80),
        from: local,
      });
      // And crowds differ: from some places nearly everybody leaves at once (a slow line, a page not in their
      // language).
      const hasty = new Set(PLACES.map(([c]) => c).filter(() => r.chance(0.25)));
      for (const v of looks) if (hasty.has(v.country) && r.chance(0.4)) v.quiet = true;
      all += n;
      wrong += taken(looks).length;
    }
    expect(all).toBeGreaterThan(200_000);
    expect(wrong / all).toBeLessThan(1 / 10_000);
  }, 60_000);
});

describe('the pieces', () => {
  test('a language that is foreign to its country, and where English is as usual', () => {
    expect(speaksForeign({ lang: 'en', country: 'PE' })).toBe(true);
    expect(speaksForeign({ lang: 'es', country: 'PE' })).toBe(false);
    expect(speaksForeign({ lang: 'en', country: 'IN' })).toBeNull();
    expect(speaksForeign({ lang: '', country: 'PE' })).toBeNull();
    expect(speaksForeign({ lang: 'en', country: '' })).toBeNull();
  });
  test('the chance of so many at once never turns into zero or more than one', () => {
    expect(atLeast(0, 3)).toBe(1);
    expect(atLeast(1, 0.001)).toBeCloseTo(0.001, 5);
    expect(atLeast(14, 0.01)).toBeGreaterThan(0);
    expect(atLeast(3, 1e6)).toBe(1);
  });
  test('people are measured by the visits that came from somewhere, and a new site by what is usual', () => {
    const n = normOf([]);
    expect(n.quiet).toBeCloseTo(0.35);
    expect(n.pages).toBe(0);
  });
});
