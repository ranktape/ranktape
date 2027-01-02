import { beforeAll, expect, test } from 'bun:test';

/**
 * The tracker in a small stand-in for a browser: enough of window, document and the rest for the script to
 * start and send.
 */
let code = '';
beforeAll(async () => {
  const out = await Bun.build({ entrypoints: [`${import.meta.dir}/rt.ts`], target: 'browser', format: 'iife' });
  if (!out.success) throw new Error(out.logs.join('\n'));
  code = await out.outputs[0]!.text();
});

type Listener = (ev: Record<string, unknown>) => void;
function fakePage(
  opts: {
    prerendering?: boolean;
    off?: boolean;
    hash?: string;
    local?: Record<string, string>;
    cookie?: string;
    referrer?: string;
    timing?: string[];
    nav?: Record<string, unknown>;
    win?: Record<string, unknown>;
    zone?: string;
  } = {},
) {
  const sent: Array<Record<string, unknown>> = [];
  /** script tags the tracker adds to the page: the only way it downloads more code */
  const added: Array<{ src?: string; attrs: Record<string, string> }> = [];
  const on = new Map<string, Listener[]>();
  const listen = (type: string, fn: Listener) => on.set(type, [...(on.get(type) ?? []), fn]);
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
    };
  };
  const local = store();
  if (opts.off) local.setItem('rt_ignore', 'true');
  for (const [k, v] of Object.entries(opts.local ?? {})) local.setItem(k, v);
  const href = 'https://shop.test/pricing';
  const script = {
    src: 'https://app.test/js/rt.js',
    getAttribute: (k: string) => (({ 'data-site': 'shop.test' }) as Record<string, string>)[k] ?? null,
  };
  const document = {
    currentScript: script,
    prerendering: Boolean(opts.prerendering),
    visibilityState: opts.prerendering ? 'hidden' : 'visible',
    referrer: opts.referrer ?? 'https://www.google.com/',
    title: 'Pricing',
    readyState: 'loading',
    cookie: opts.cookie ?? '',
    documentElement: { scrollHeight: 1000, scrollTop: 0, scrollWidth: 1000 },
    body: { scrollHeight: 1000 },
    head: { appendChild: (el: { src?: string; attrs: Record<string, string> }) => void added.push(el) },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => {
      const el = {
        src: undefined as string | undefined,
        attrs: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => void (el.attrs[k] = v),
      };
      return el;
    },
    addEventListener: listen,
  };
  const window: Record<string, unknown> = {
    ...opts.win,
    addEventListener: () => undefined,
    scrollX: 0,
    scrollY: 0,
    innerHeight: 800,
    innerWidth: 1200,
  };
  window.top = window;
  const fetch = (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return Promise.resolve({ status: 202, ok: true, json: async () => ({}) });
  };
  const globals: Record<string, unknown> = {
    window,
    document,
    location: {
      href: href + (opts.hash ?? ''),
      pathname: '/pricing',
      search: '',
      hash: opts.hash ?? '',
      hostname: 'shop.test',
      host: 'shop.test',
    },
    // "webdriver" sits on the shape all navigators share, as in a real browser; opts.nav is put on this one
    // alone.
    navigator: Object.assign(Object.create({ webdriver: false }), {
      userAgent: 'Mozilla/5.0 Chrome/131',
      language: 'en-US',
      languages: ['en-US'],
      sendBeacon: () => false,
      ...opts.nav,
    }),
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: opts.zone ?? 'Asia/Kolkata' }) }) },
    addEventListener: (type: string, fn: Listener) => listen('window:' + type, fn),
    removeEventListener: (type: string, fn: Listener) =>
      on.set(
        'window:' + type,
        (on.get('window:' + type) ?? []).filter((f) => f !== fn),
      ),
    history: { pushState: () => undefined, replaceState: () => undefined, state: null },
    screen: { width: 1200 },
    localStorage: local,
    sessionStorage: store(),
    performance: {
      getEntriesByType: () => [
        { name: href, type: 'navigate', serverTiming: (opts.timing ?? []).map((name) => ({ name })) },
      ],
    },
    fetch,
    crypto: globalThis.crypto,
    PerformanceObserver: class {
      observe() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 0,
    getComputedStyle: () => ({ cursor: 'auto' }),
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  };
  new Function(...Object.keys(globals), code)(...Object.values(globals));
  const views = () => sent.filter((h) => h.t === 'pageview');
  return {
    views,
    sent,
    local,
    added,
    rt: (name: string) => (window.rt as (n: string) => void)(name),
    window,
    /** Someone clicks an element: `marks` are its attributes, and `closest` answers for the marks alone. */
    click: (marks: Record<string, string>) => {
      const el = {
        tagName: 'BUTTON',
        attributes: Object.entries(marks).map(([name, value]) => ({ name, value })),
        getAttribute: (k: string) => marks[k] ?? null,
        closest: (query: string) =>
          query.split(',').some((q) => /^\[(.+)\]$/.test(q) && q.slice(1, -1) in marks) ? el : null,
        matches: () => false,
        contains: () => false,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
      };
      for (const fn of on.get('click') ?? []) fn({ target: el, clientX: 1, clientY: 1 });
    },
    /** Something happens on the page itself: a move, a touch, a key. */
    feel: (type: string, timeStamp: number, isTrusted = true) => {
      for (const fn of [...(on.get('window:' + type) ?? [])]) fn({ type, timeStamp, isTrusted });
    },
    /** Chrome shows the page it readied ahead: the person opened it. */
    activate: () => {
      document.prerendering = false;
      document.visibilityState = 'visible';
      for (const fn of on.get('prerenderingchange') ?? []) fn({});
      for (const fn of on.get('visibilitychange') ?? []) fn({});
    },
  };
}

test('an ordinary page view is sent at once', () => {
  const page = fakePage();
  expect(page.views().length).toBe(1);
  expect(page.views()[0]).toMatchObject({
    s: 'shop.test',
    u: 'https://shop.test/pricing',
    r: 'https://www.google.com/',
  });
});

test('a page Chrome readies ahead counts nothing until someone opens it, then counts once', () => {
  const page = fakePage({ prerendering: true });
  // The site's own code runs while nobody is looking: an event, then the page is never shown. Nothing leaves.
  page.rt('Viewed pricing');
  expect(page.sent.length).toBe(0);
  page.activate();
  expect(page.views().length).toBe(1);
  // The event waited and now belongs to the page view.
  const ev = page.sent.find((h) => h.t === 'event')!;
  expect(ev).toMatchObject({ n: 'Viewed pricing' });
  expect(ev.pid).toBe(page.views()[0]!.pid);
});

// The visitor's off switch: the "Stop counting my visits" link a site shows with its privacy notice (settings
// → Privacy).
test('a visitor who presses "Stop counting my visits" sends nothing more, from that moment and on every page after', () => {
  const page = fakePage();
  expect(page.views().length).toBe(1);
  page.local.setItem('rt_ignore', 'true');
  page.rt('Signup');
  expect(page.sent.filter((h) => h.t === 'event').length).toBe(0);
  // The next page: nothing at all.
  expect(fakePage({ off: true }).sent.length).toBe(0);
  // Turned back on: counted again.
  const back = fakePage();
  back.local.removeItem('rt_ignore');
  back.rt('Signup');
  expect(back.sent.filter((h) => h.t === 'event').length).toBe(1);
});

/**
 * A lens link's token as the server makes it (apps/server/src/watch/lens.ts): site.user.end.signature, end in
 * base 36.
 */
const lensLink = (endMs: number) =>
  `#rt-lens=site1.user1.${Math.floor(endMs / 1000).toString(36)}.${'a'.repeat(32)}&rt-p=30d`;

test('a normal visitor downloads nothing more than the tracker', () => {
  for (const hash of ['', '#pricing', '#rt-lens=short', lensLink(Date.now() - 1000)]) {
    const page = fakePage({ hash });
    expect(page.added).toEqual([]);
    expect(page.views().length).toBe(1);
  }
});

test("the owner's live lens link loads the lens from the tracker's own address and counts nothing", () => {
  const page = fakePage({ hash: lensLink(Date.now() + 5 * 60_000) });
  expect(page.sent).toEqual([]);
  expect(page.added.length).toBe(1);
  expect(page.added[0]!.src).toBe('https://app.test/js/lens.js');
  expect(page.added[0]!.attrs['data-token']).toMatch(/^site1\.user1\.[0-9a-z]+\.a{32}$/);
  expect(page.added[0]!.attrs['data-api']).toBe('https://app.test/api/event');
});

test('the lens drawing code is a separate file: none of it is inside the tracker', async () => {
  const lens = await Bun.build({
    entrypoints: [`${import.meta.dir}/lens.ts`],
    target: 'browser',
    format: 'iife',
    minify: true,
  });
  const tracker = await Bun.build({
    entrypoints: [`${import.meta.dir}/rt.ts`],
    target: 'browser',
    format: 'iife',
    minify: true,
  });
  const lensJs = await lens.outputs[0]!.text();
  const trackerJs = await tracker.outputs[0]!.text();
  expect(lensJs.length).toBeGreaterThan(2000);
  // Words only the overlay uses never reach visitors' browsers.
  for (const word of ['attachShadow', 'data-rt-lens']) {
    expect(lensJs).toContain(word);
    expect(trackerJs).not.toContain(word);
  }
});

test("PostHog's browser id rides on the page view, from its storage or its cookie; without PostHog, nothing", () => {
  const device = '0193f6a2-6c1e-7d4b-9a77-0b5c1f3e2d10';
  const stored = fakePage({
    local: { other: 'x', ph_phc_AbC123_posthog: JSON.stringify({ distinct_id: 'user-42', $device_id: device }) },
  });
  expect(stored.views()[0]!.ph).toBe(device);
  const cookie = fakePage({
    cookie: `a=1; ph_phc_AbC123_posthog=${encodeURIComponent(JSON.stringify({ distinct_id: device }))}; b=2`,
  });
  expect(cookie.views()[0]!.ph).toBe(device);
  expect(fakePage().views()[0]!.ph).toBeUndefined();
  // Something else under that name, or an id that isn't one, is left alone.
  expect(fakePage({ local: { ph_x_posthog: 'not json' } }).views()[0]!.ph).toBeUndefined();
  expect(
    fakePage({
      local: { ph_bad_posthog: 'not json', ph_good_posthog: JSON.stringify({ $device_id: device }) },
    }).views()[0]!.ph,
  ).toBe(device);
  expect(
    fakePage({ local: { ph_x_posthog: JSON.stringify({ distinct_id: '<script>' }) } }).views()[0]!.ph,
  ).toBeUndefined();
});

test('the tag answers to its name and to the one before the rename, and they are the same thing', () => {
  const page = fakePage();
  expect(page.window.ranktape).toBe(page.window.rt);
  (page.window.ranktape as (n: string, o: object) => void)('Signup', { props: { plan: 'pro' } });
  page.rt('Signup');
  expect(page.sent.filter((h) => h.t === 'event' && h.n === 'Signup')).toHaveLength(2);
});

test('a button marked with an event sends it once, with its details, under either name', () => {
  const page = fakePage();
  page.click({ 'data-ranktape-event': 'Plan picked', 'data-ranktape-prop-plan': 'pro' });
  page.click({ 'data-rt-event': 'Old mark', 'data-rt-prop-plan': 'free' });
  expect(page.sent.filter((h) => h.t === 'event')).toMatchObject([
    { n: 'Plan picked', p: { plan: 'pro' } },
    { n: 'Old mark', p: { plan: 'free' } },
  ]);
});

test('a link that hides its name: the server heard it from the browser, and the first page view carries it', () => {
  expect(fakePage({ referrer: '', timing: ['cache', 'rt-sent'] }).views()[0]!.hl).toBe(1);
  // Typed, or a host's own timings: nothing is claimed.
  expect(fakePage({ referrer: '' }).views()[0]!.hl).toBeUndefined();
  expect(fakePage({ referrer: '', timing: ['cache'] }).views()[0]!.hl).toBeUndefined();
  // The visit says where it came from: that is enough.
  expect(fakePage({ timing: ['rt-sent'] }).views()[0]!.hl).toBeUndefined();
});

// a program driving the browser (posing.ts); what the server makes of it is in
// apps/server/src/ingest/posing.test.ts
test('a program at the wheel: one page view that says so, and nothing it does after', () => {
  const driven: Array<Parameters<typeof fakePage>[0]> = [
    { nav: { webdriver: true } },
    { nav: { webdriver: false } },
    { nav: { userAgentData: { brands: [{ brand: 'HeadlessChrome' }] } } },
    { win: { __pwInitScripts: {} } },
    { win: { cdc_adoQpoasnfa76pfcZLmcfl_Array: [] } },
  ];
  for (const o of driven) {
    const page = fakePage(o);
    page.rt('Signup');
    page.click({ 'data-ranktape-event': 'Buy' });
    expect(page.sent.map((h) => [h.t, h.h])).toEqual([['pageview', 1]]);
  }
});

test("a person's browser says nothing, and a crawler that gives its name is left to the server", () => {
  expect(fakePage().views()[0]!.h).toBeUndefined();
  expect(
    fakePage({ nav: { userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Google Chrome' }] } } }).views()[0]!.h,
  ).toBeUndefined();
  // London in winter keeps the same time as UTC, but it has a name of its own.
  expect(fakePage({ zone: 'Europe/London' }).views()[0]!.h).toBeUndefined();
  expect(
    fakePage({ nav: { webdriver: true, userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1) Chrome/141' } }).views()[0]!
      .h,
  ).toBeUndefined();
});

test('a clock on UTC is only a sign, and goes along until a hand moves: then the same page view goes once more', () => {
  const page = fakePage({ zone: 'UTC' });
  const first = page.views()[0]!;
  expect(first.h).toBe(2);
  // A program jumps to where it clicks, or makes its moves in the page: neither is a hand.
  page.feel('pointermove', 1000);
  for (let i = 0; i < 9; i++) page.feel('pointermove', 1000 + i * 50, false);
  for (let i = 0; i < 9; i++) page.feel('pointermove', 1001 + i);
  expect(page.views().length).toBe(1);
  page.feel('pointermove', 1300);
  page.feel('keydown', 1400);
  expect(page.views().length).toBe(2);
  expect(page.views()[1]).toEqual({ ...first, h: 2 | 8 });
  page.rt('Signup');
  expect(page.sent.at(-1)).toMatchObject({ t: 'event', h: 2 | 8 });
});

test('a finger or a key is enough by itself; a browser with no language is a sign too', () => {
  for (const type of ['touchend', 'keydown']) {
    const page = fakePage({ nav: { languages: [] } });
    expect(page.views()[0]!.h).toBe(4);
    page.feel(type, 500);
    expect(page.views()[1]!.h).toBe(4 | 8);
  }
});
