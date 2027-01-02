import { describe, expect, test } from 'bun:test';
import { FIRST_MAX, FIRST_ROUTES, addressesFor, readFirst, safeAddress, withRoute } from './first';

/** The dashboard writes down which questions a screen asked, and asks them all at once the next time it opens. */
describe('the questions a screen asked last time', () => {
  test('only a plain address of our own API may be asked again', () => {
    for (const ok of [
      '/api/sites?v=0',
      '/api/sites/5e9yidubfojd/overview?period=7d',
      '/api/sites/abc/breakdown?period=custom&from=2026-11-01&to=2026-11-13&f.country=IN&dim=source&limit=100',
      '/api/sites/abc/sessions?f.page=%2Fpricing&sort=recent',
    ]) {
      expect(safeAddress(ok)).toBe(true);
    }
    const never: unknown[] = [
      'https://elsewhere.example/api/sites',
      '//elsewhere.example/api/sites',
      '/api//elsewhere.example',
      '/l/abc',
      '/apix/sites',
      'api/sites',
      '/api/../oauth/authorize',
      '/api/sites/..%2F..%2Fmcp',
      '/api/%2e%2e/l/x',
      '/api/sites/a\\b',
      '/api/sites/a b',
      '/api/sites/<script>',
      '/api/sites/a#b',
      "/api/sites/a'b",
      '',
      null,
      undefined,
      7,
      { url: '/api/sites' },
      `/api/${'a'.repeat(700)}`,
    ];
    for (const bad of never) expect(safeAddress(bad)).toBe(false);
  });

  test('the numbers go first, everything else a moment later, and only for the address that was opened', () => {
    const urls = [
      '/api/sites?v=0',
      '/api/sites/s1/realtime',
      '/api/sites/s1/goals?period=30d',
      '/api/sites/s1/setup',
      '/api/sites/s1/overview?period=7d',
      '/api/sites/s1/timeseries?period=7d&compare=1',
      '/api/sites/s1/breakdown?period=7d&dim=source',
    ];
    const list = withRoute(null, '/?site=a.com&view=overview&period=7d', urls);
    expect(addressesFor(list, '/?site=a.com&view=overview&period=7d')).toEqual({
      now: [
        '/api/sites?v=0',
        '/api/sites/s1/realtime',
        '/api/sites/s1/overview?period=7d',
        '/api/sites/s1/timeseries?period=7d&compare=1',
      ],
      later: ['/api/sites/s1/goals?period=30d', '/api/sites/s1/setup', '/api/sites/s1/breakdown?period=7d&dim=source'],
    });
    // Another address, even of the same site, is another screen: nothing is guessed.
    expect(addressesFor(list, '/?site=a.com&view=sources')).toEqual({ now: [], later: [] });
    expect(addressesFor(list, '/')).toEqual({ now: [], later: [] });
    expect(addressesFor(null, '/')).toEqual({ now: [], later: [] });
    // A site's own page called "overview-old" is not one of the numbers.
    expect(
      addressesFor(withRoute(null, '/', ['/api/sites/s1/overviews', '/api/sites/s1/watch/overview']), '/').now,
    ).toEqual([]);
  });

  test('one entry per address, newest first, never more than a few, never more than a screen asks', () => {
    let list = withRoute(null, '/', ['/api/sites?v=0']);
    list = withRoute(list, '/?view=live', ['/api/sites?v=0', '/api/sites/s1/live']);
    list = withRoute(list, '/', [
      '/api/sites?v=0',
      '/api/sites/s1/overview?period=30d',
      '/api/sites/s1/overview?period=30d',
    ]);
    expect(list.routes.map((r) => r.at)).toEqual(['/', '/?view=live']);
    // asked twice is written once
    expect(list.routes[0]!.urls).toEqual(['/api/sites?v=0', '/api/sites/s1/overview?period=30d']);
    for (let i = 0; i < 9; i++) list = withRoute(list, `/?view=v${i}`, ['/api/sites?v=0']);
    expect(list.routes).toHaveLength(FIRST_ROUTES);
    expect(list.routes[0]!.at).toBe('/?view=v8');
    const many = Array.from({ length: 80 }, (_, i) => `/api/sites/s1/breakdown?dim=d${i}`);
    expect(withRoute(null, '/', many).routes[0]!.urls).toHaveLength(FIRST_MAX);
    // what isn't ours is never written down in the first place
    expect(
      withRoute(null, '/', ['/api/sites?v=0', 'https://elsewhere.example/x', '/api/../x']).routes[0]!.urls,
    ).toEqual(['/api/sites?v=0']);
  });

  test('a list somebody tampered with, or one from an older release, reads as nothing harmful', () => {
    expect(readFirst(null)).toBeNull();
    expect(readFirst('')).toBeNull();
    expect(readFirst('not json')).toBeNull();
    expect(readFirst('{"release":"x"}')).toBeNull();
    expect(readFirst('[1,2]')).toBeNull();
    const read = readFirst(
      JSON.stringify({
        routes: [
          {
            at: '/',
            urls: ['/api/sites?v=0', 'https://elsewhere.example/steal', '//elsewhere.example', '/api/../l/x', 5, null],
          },
          { at: 7, urls: [] },
          'x',
          { at: '/b' },
          { at: '/c', urls: 'nope' },
        ],
      }),
    );
    expect(read).toEqual({ routes: [{ at: '/', urls: ['/api/sites?v=0'] }] });
    expect(addressesFor(read, '/')).toEqual({ now: ['/api/sites?v=0'], later: [] });
    // what was written by withRoute reads back the same
    const list = withRoute(null, '/?site=a.com', ['/api/sites?v=0', '/api/sites/s1/overview?period=7d']);
    expect(readFirst(JSON.stringify(list))).toEqual(list);
  });
});
