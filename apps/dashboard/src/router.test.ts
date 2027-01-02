import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

// The router reads the address bar and history at load: a small stand-in browser, set up before it is
// imported.
const pushed: string[] = [];
const replaced: string[] = [];
let search = '?site=a.com';
let pathname = '/';
const listeners: Record<string, () => void> = {};
(globalThis as unknown as { window: unknown }).window = {
  location: {
    get search() {
      return search;
    },
    get pathname() {
      return pathname;
    },
  },
  history: {
    pushState: (_: unknown, __: string, url: string) => {
      pushed.push(url);
      search = url.slice(1);
    },
    replaceState: (_: unknown, __: string, url: string) => {
      replaced.push(url);
      search = url.slice(1);
    },
  },
  addEventListener: (what: string, fn: () => void) => void (listeners[what] = fn),
  scrollTo: () => {},
};

let r: typeof import('./router');
beforeAll(async () => {
  r = await import('./router');
  // Another test file may have loaded it before there was an address to read: the same start, whichever came
  // first.
  r.navigate({ site: 'a.com', view: 'overview' });
});
// Other test files share this process: the stand-in browser goes when these are done.
afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});

/** A screen's code that arrives when we say so. */
function later() {
  let done!: () => void;
  let fail!: (e: Error) => void;
  const code = new Promise<void>((res, rej) => {
    done = res;
    fail = rej;
  });
  return { code, done, fail };
}
const tick = () => new Promise((res) => setTimeout(res, 0));

describe('moving to a screen whose code is still on its way', () => {
  test('the old screen stays until the code is here; the tabs already show where you asked to go', async () => {
    const ai = later();
    r.holdUntilReady((view) => (view === 'ai' ? ai.code : null));
    pushed.length = 0;
    r.navigate({ view: 'ai' });
    expect(r.getRoute().view).toBe('overview');
    expect(pushed).toEqual([]);
    ai.done();
    await tick();
    expect(r.getRoute().view).toBe('ai');
    // The dashboard's week goes along, so both screens say the same numbers.
    expect(pushed).toEqual(['/?site=a.com&view=ai&period=7d']);
  });

  test('three fast presses: only the last one is gone to, once', async () => {
    const sources = later();
    const money = later();
    r.holdUntilReady((view) => (view === 'sources' ? sources.code : view === 'revenue' ? money.code : null));
    pushed.length = 0;
    r.navigate({ view: 'sources' });
    r.navigate({ view: 'revenue' });
    r.navigate({ view: 'overview' });
    expect(r.getRoute().view).toBe('overview');
    sources.done();
    money.done();
    await tick();
    expect(r.getRoute().view).toBe('overview');
    // the first two never became history entries; the third is a view change from 'ai', so it is one
    expect(pushed).toEqual(['/?site=a.com']);
  });

  test('a change of filters while waiting goes with the screen being waited for', async () => {
    const goals = later();
    r.holdUntilReady((view) => (view === 'goals' ? goals.code : null));
    pushed.length = 0;
    r.navigate({ view: 'goals' });
    r.setParam('tab', 'events');
    expect(r.getRoute().view).toBe('overview');
    goals.done();
    await tick();
    expect(r.getRoute()).toMatchObject({ view: 'goals', params: { tab: 'events' } });
    expect(pushed).toEqual(['/?site=a.com&view=goals&period=7d&tab=events']);
  });

  test('code that fails to arrive still goes there (the screen then shows its own problem), never stuck', async () => {
    const broken = later();
    r.holdUntilReady((view) => (view === 'funnels' ? broken.code : null));
    r.navigate({ view: 'funnels' });
    broken.fail(new Error('Failed to fetch dynamically imported module'));
    await tick();
    expect(r.getRoute().view).toBe('funnels');
  });

  test('nothing to wait for: it goes at once, as before', () => {
    r.holdUntilReady(() => null);
    r.navigate({ view: 'live' });
    expect(r.getRoute().view).toBe('live');
  });
});

describe('coming back to the front door', () => {
  // Somebody paid, or confirmed their email, and lands on "/?billing=done" before their websites are known.
  // What the payment company left in the address is taken out, and nothing is left to say: the address is
  // "/". It was "//", which a browser takes for another website, and the app fell over at the very moment
  // somebody had paid.
  test('with nothing left in the address it is the page alone, never "//"', () => {
    r.navigate(
      { site: undefined, view: 'overview', period: '7d', filters: {}, params: { billing: 'done' } },
      { replace: true },
    );
    expect(replaced.at(-1)).toBe('/?billing=done');
    r.navigate({ params: {} }, { replace: true });
    expect(replaced.at(-1)).toBe('/');
    r.navigate({ view: 'live' });
    expect(pushed.at(-1)).toBe('/?view=live&period=7d');
    r.navigate({ site: 'a.com', view: 'overview' }, { replace: true });
    expect(replaced.at(-1)).toBe('/?site=a.com');
  });
});

describe('the dates an address without any means', () => {
  const back = (address: string) => {
    search = address;
    listeners.popstate!();
    return r.getRoute().period;
  };
  const kept = new Map<string, string>();
  beforeAll(() => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    r.holdUntilReady(() => null);
  });
  afterAll(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  test('the dashboard opens on the week, every other screen on 30 days, and an unknown one counts as none', () => {
    expect(back('?site=a.com')).toBe('7d');
    expect(back('?site=a.com&view=sources')).toBe('30d');
    expect(back('?site=a.com&period=soon')).toBe('7d');
    expect(back('?site=a.com&period=30d')).toBe('30d');
  });

  test('a longer look chosen on the dashboard is there the next time; a single day, or one chosen elsewhere, is not', () => {
    back('?site=a.com');
    r.navigate({ period: '12m' });
    expect(search).toBe('?site=a.com&period=12m');
    expect(back('?site=a.com')).toBe('12m');
    r.navigate({ period: 'today' });
    expect(back('?site=a.com')).toBe('12m');
    back('?site=a.com&view=sources');
    r.navigate({ period: '90d' });
    expect(back('?site=a.com')).toBe('12m');
    r.navigate({ period: '7d' });
    expect(search).toBe('?site=a.com');
    expect(back('?site=a.com')).toBe('7d');
  });

  test('a shared dashboard shows everybody the same week, whatever this browser looked at before', () => {
    kept.set('rt-dates', '12m');
    pathname = '/share/abc';
    expect(back('')).toBe('7d');
    pathname = '/';
    expect(back('?site=a.com')).toBe('12m');
  });
});
