import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createApp } from '../app';
import { createTeam, createUser } from '../auth/accounts';
import { ch } from '../db/clickhouse';
import { createSite, db } from '../db/app';
import { resolvePeriod } from '../api/period';
import { overview } from '../api/stats';
import { answer, CARD_DEFS, CARD_META, CARD_MIME, CARDS, withCard } from './cards';
import { buildServer, FRONT } from './server';

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

async function connect(all: boolean, teamId = 't') {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(
    { kind: 'key', key: { id: `k-${teamId}`, name: 'test', team_id: teamId, scope: 'read' } } as never,
    { all },
  ).connect(a);
  const client = new Client({ name: 'cards-test', version: '1' });
  await client.connect(b);
  return client;
}

async function aSite() {
  const stamp = Math.random().toString(36).slice(2, 8);
  const user = await createUser({
    email: `cards-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Cards team', user.id);
  made.teams.push(team.id);
  const site = await createSite({ domain: `cards-${stamp}.example`, teamId: team.id });
  return { site, client: await connect(true, team.id) };
}

const textOf = (r: unknown) => (r as { content: Array<{ type: string; text: string }> }).content[0]!.text;
const card = (id: string) => CARDS.find((c) => c.id === id)!;

// the protocol: cards listed, read, and named by their tools

describe('the cards are MCP Apps resources, and their tools name them', () => {
  test('resources/list has every card, each a ui:// page of the MCP Apps type', async () => {
    const client = await connect(true);
    const listed = (await client.listResources()).resources;
    for (const c of CARDS) {
      const r = listed.find((x) => x.uri === c.uri);
      expect([c.id, r?.mimeType, r?.uri.startsWith('ui://ranktape/')]).toEqual([c.id, CARD_MIME, true]);
    }
    // the glossary and the sites list are still there
    expect(listed.map((x) => x.uri)).toEqual(expect.arrayContaining(['ranktape://glossary', 'ranktape://sites']));
    await client.close();
  });

  test('resources/read gives the whole page, asks for no outside address, and asks for a border', async () => {
    const client = await connect(false);
    for (const c of CARDS) {
      const got = (await client.readResource({ uri: c.uri })).contents[0] as {
        uri: string;
        mimeType: string;
        text: string;
        _meta?: { ui?: Record<string, unknown> };
      };
      expect(got.uri).toBe(c.uri);
      expect(got.mimeType).toBe('text/html;profile=mcp-app');
      expect(got.text).toBe(c.html);
      expect(got.text.startsWith('<!doctype html>')).toBe(true);
      // No csp at all: the host must then use its strictest default (connect-src 'none'), spec "Host
      // Behavior".
      expect(got._meta?.ui).toEqual({ prefersBorder: true });
    }
    await client.close();
  });

  test("an address from before a card changed still opens today's card; anything else is turned away", async () => {
    const client = await connect(false);
    const old = (await client.readResource({ uri: 'ui://ranktape/pulse-0123456789.html' })).contents[0] as {
      text: string;
    };
    expect(old.text).toBe(card('pulse').html);
    expect(client.readResource({ uri: 'ui://ranktape/other-0123456789.html' })).rejects.toThrow();
    expect(client.readResource({ uri: 'ui://ranktape/../../etc/passwd' })).rejects.toThrow();
    await client.close();
  });

  test('each card address changes when the page does, so an app never keeps an old card', () => {
    const uris = CARDS.map((c) => c.uri);
    expect(new Set(uris).size).toBe(CARD_DEFS.length);
    for (const c of CARDS) expect(c.uri).toMatch(new RegExp(`^ui://ranktape/${c.id}-[0-9a-f]{10}\\.html$`));
  });

  test('get_overview, get_journey, get_change_results, prove, watch_release and show_me_how name their card; no other tool does', async () => {
    const want: Record<string, string> = {
      get_overview: card('pulse').uri,
      get_journey: card('journey').uri,
      get_change_results: card('release').uri,
      prove: card('release').uri,
      watch_release: card('launch').uri,
      show_me_how: card('guide').uri,
    };
    for (const all of [true, false]) {
      const client = await connect(all);
      const tools = (await client.listTools()).tools;
      for (const t of tools) {
        const ui = (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui;
        expect([all, t.name, ui?.resourceUri]).toEqual([all, t.name, want[t.name]]);
      }
      // Claude gets every tool by name; the short list (ChatGPT, Cursor…) still has Pulse and Release by
      // name.
      const names = tools.map((t) => t.name);
      if (all) expect(names).toEqual(expect.arrayContaining(Object.keys(want)));
      else expect(names.filter((n) => want[n]).sort()).toEqual(['get_overview', 'prove', 'show_me_how']);
      await client.close();
    }
    expect(FRONT).not.toContain('get_journey');
  });

  test("the card's own tool says it is not for the AI: hidden from its list, never found, never written down as its work", async () => {
    const { activityOf } = await import('../grow/activity');
    const { site, client } = await aSite();
    const { tools } = await client.listTools();
    // The host leaves such a tool out of the AI's list and refuses it when the AI calls it (MCP Apps,
    // "Visibility").
    for (const own of ['release_now', 'guide_picture'])
      expect([own, tools.find((x) => x.name === own)?._meta]).toEqual([own, { ui: { visibility: ['app'] } }]);
    await client.callTool({ name: 'release_now', arguments: { site: site.domain } });
    await client.callTool({ name: 'watch_release', arguments: { site: site.domain } });
    await Bun.sleep(50);
    const done = (await activityOf(site.id)).map((a) => a.what);
    expect(done.filter((w) => w === 'Watched your release')).toHaveLength(1);
    expect(done.some((w) => /for its card/.test(w))).toBe(false);
    await client.close();
    const lean = await connect(false);
    expect((await lean.listTools()).tools.some((x) => ['release_now', 'guide_picture'].includes(x.name))).toBe(false);
    for (const words of ['release now', 'guide picture', ''])
      expect(JSON.stringify(await lean.callTool({ name: 'find_tools', arguments: { words } }))).not.toMatch(
        /"(release_now|guide_picture)/,
      );
    await lean.close();
  });
});

// the same text for every app

describe('an app without cards gets exactly the answer it got before', () => {
  test("a card's extras never reach the text: it is JSON.stringify of the same data, and they sit in _meta", () => {
    const data = { period: '30d', current: { visitors: 3 } };
    const plain = answer({ ...data });
    const carded = answer(withCard({ ...data }, { line: [['2026-12-01', 3, 0]] }));
    expect(carded.content).toEqual([{ type: 'text', text: JSON.stringify(data) }]);
    expect(carded.content).toEqual(plain.content);
    expect(plain._meta).toBeUndefined();
    expect(carded._meta).toEqual({ [CARD_META]: { line: [['2026-12-01', 3, 0]] } });
    expect(Object.keys(withCard({ a: 1 }, { b: 2 }))).toEqual(['a']);
  });

  test('get_overview: the text is the overview exactly; the line of each day comes only in _meta', async () => {
    const { site, client } = await aSite();
    const spy = spyOn(ch, 'query').mockImplementation((async ({ query: sql }: { query: string }) => ({
      json: async () => fakeRows(sql),
    })) as never);
    try {
      const args = { site: site.domain, period: 'custom', from: '2026-11-01', to: '2026-11-30' };
      const r = await client.callTool({ name: 'get_overview', arguments: args });
      const per = resolvePeriod('custom', site.timezone, new Date(), { from: '2026-11-01', to: '2026-11-30' });
      const before = {
        period: per.key,
        from: per.from.toISOString(),
        to: per.to.toISOString(),
        timezone: per.tz,
        ...(await overview(site, per, {})),
      };
      expect(r.isError).toBeFalsy();
      expect(r.content).toEqual([{ type: 'text', text: JSON.stringify(before) }]);
      expect(textOf(r)).not.toContain('line');
      const extra = (r._meta as Record<string, { interval: string; line: Array<[string, number, number]> }>)[
        CARD_META
      ]!;
      expect(extra.interval).toBe('day');
      expect(extra.line.length).toBe(30);
      expect(extra.line.find((p) => p[0] === '2026-11-03')).toEqual(['2026-11-03', 4, 12.5]);
    } finally {
      spy.mockRestore();
      await client.close();
    }
  });

  test("get_overview: when the line can't be read, the numbers still come, the same, and the failure is logged", async () => {
    const { site, client } = await aSite();
    const spy = spyOn(ch, 'query').mockImplementation((async ({ query: sql }: { query: string }) => {
      if (sql.includes('AS bucket')) throw new Error('line broke');
      return { json: async () => fakeRows(sql) };
    }) as never);
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await client.callTool({
        name: 'get_overview',
        arguments: { site: site.domain, period: 'custom', from: '2026-11-01', to: '2026-11-30' },
      });
      expect(r.isError).toBeFalsy();
      expect(JSON.parse(textOf(r)).current.visitors).toBe(15);
      expect(r._meta).toBeUndefined();
      expect(logged.mock.calls.some((c) => String(c[0]).includes('get_overview line'))).toBe(true);
    } finally {
      spy.mockRestore();
      logged.mockRestore();
      await client.close();
    }
  });

  test('get_change_results and prove with nothing released: the same words as before, and nothing extra', async () => {
    const { site, client } = await aSite();
    const r = await client.callTool({ name: 'get_change_results', arguments: { site: site.domain } });
    expect(r.content).toEqual([
      {
        type: 'text',
        text: '{"changes":[],"next":"Nothing went live in the last 90 days that RankTape knows of. After the owner approves going live, call mark_deploy."}',
      },
    ]);
    expect(r._meta).toBeUndefined();
    const p = await client.callTool({ name: 'prove', arguments: { site: site.domain } });
    expect(p.content).toEqual([
      {
        type: 'text',
        text: '{"changes":[],"next":"Nothing went live in the last 90 days that RankTape knows of. After the owner approves going live, call ship with live: true."}',
      },
    ]);
    await client.close();
  });
});

/** Rows a real ClickHouse would give, picked by what each query asks for. */
function fakeRows(sql: string): unknown[] {
  if (sql.includes('AS bucket')) return [{ bucket: '2026-11-03', visitors: 4, pageviews: 9, revenue: 12.5 }];
  if (sql.includes('AS customers'))
    return [{ pageviews: 50, sessions: 20, revenue: 120.5, refunds: 0, orders: 2, customers: 2 }];
  if (sql.includes('AS goal_converted')) return [{ visitors: 15, converted: 2, goal_converted: 3 }];
  if (sql.includes('AS bounce_rate')) return [{ bounce_rate: 40, avg_engaged_s: 33 }];
  return [];
}

// what is inside a card

const scriptOf = (html: string) => /<script>\n([\s\S]*)\n<\/script>/.exec(html)![1]!;

describe('a card asks nothing of the network and runs only its own code', () => {
  for (const c of CARDS) {
    test(`${c.id}: no address but the SVG name, no way to fetch, no markup from data, ${c.bytes} bytes`, () => {
      // Every http(s) string in the page: only the SVG namespace, which is a name and is never fetched.
      expect([...c.html.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0])).toEqual(['http://www.w3.org/2000/svg']);
      const forbidden =
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bimport\s*\(|importScripts|\beval\s*\(|new\s+Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write|srcdoc|\.src\s*=|\.href\s*=|location\s*=|window\.open|localStorage|sessionStorage|indexedDB|document\.cookie|@import|url\(/;
      expect(forbidden.exec(c.html)?.[0] ?? null).toBeNull();
      expect(/<(link|img|iframe|object|embed|form|base)\b/i.exec(c.html)?.[0] ?? null).toBeNull();
      expect(/<script\b[^>]*\bsrc=/i.test(c.html)).toBe(false);
      expect(c.html.match(/<script>/g)?.length).toBe(1);
      expect(c.html).toContain(
        `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; img-src data:;`,
      );
      expect(c.html).toContain("form-action 'none'; base-uri 'none'");
      // Small: a card loads with the answer, on a phone too.
      expect(c.bytes).toBeLessThan(32_000);
    });
  }
});

// the card in a stand-in page

/**
 * Just enough of a browser page to run a card: elements keep their text as text and their attributes as
 * given.
 */
class Txt {
  parent: El | null = null;
  constructor(public data: string) {}
  get textContent() {
    return this.data;
  }
}
class El {
  parent: El | null = null;
  kids: Array<El | Txt> = [];
  attrs = new Map<string, string>();
  on = new Map<string, Array<(e: unknown) => void>>();
  disabled = false;
  style = { setProperty() {} };
  constructor(
    public tag: string,
    public log: string[],
  ) {
    log.push(tag);
  }
  classList = {
    set: new Set<string>(),
    toggle: (c: string, v?: boolean) =>
      (v ?? !this.classList.set.has(c)) ? this.classList.set.add(c) : this.classList.set.delete(c),
    contains: (c: string) => this.classList.set.has(c),
  };
  get textContent(): string {
    return this.kids.map((k) => k.textContent).join('');
  }
  set textContent(v: string) {
    this.kids = [];
    this.appendChild(new Txt(v));
  }
  setAttribute(k: string, v: string) {
    if (/^on/i.test(k)) throw new Error(`inline handler ${k}`);
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  appendChild(n: El | Txt) {
    n.parent = this;
    this.kids.push(n);
    return n;
  }
  replaceChildren(...n: Array<El | Txt>) {
    this.kids = [];
    for (const x of n) this.appendChild(x);
  }
  replaceWith(n: El | Txt) {
    const p = this.parent!;
    p.kids[p.kids.indexOf(this)] = n;
    n.parent = p;
  }
  addEventListener(t: string, fn: (e: unknown) => void) {
    this.on.set(t, [...(this.on.get(t) ?? []), fn]);
  }
  getBoundingClientRect() {
    return { left: 0, width: 300, top: 0, height: 96 };
  }
  get scrollWidth() {
    return 400;
  }
  get scrollHeight() {
    return 300;
  }
  fire(t: string, e: Record<string, unknown> = {}) {
    for (const fn of this.on.get(t) ?? []) fn({ preventDefault() {}, ...e });
  }
  all(): El[] {
    return [this, ...this.kids.flatMap((k) => (k instanceof El ? k.all() : []))];
  }
  texts(): string[] {
    return this.kids.flatMap((k) => (k instanceof El ? k.texts() : [k.data]));
  }
}

interface Page {
  root: El;
  html: El;
  sent: Array<{
    jsonrpc?: string;
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
  }>;
  made: string[];
  deliver(msg: unknown, from?: unknown): void;
  answer(method: string, result: unknown): void;
  /** runs what waits for this long or less, in milliseconds */
  flush(upTo?: number): void;
  find(pred: (e: El) => boolean): El | undefined;
}

/** The day it is for an opened card. */
const TODAY = Date.parse('2026-12-20T12:00:00Z');
const dateOn = (start: number) => {
  // It goes on from there as the real one does: a card left open counts its minutes.
  const ahead = start - Date.now();
  const now = () => Date.now() + ahead;
  return class extends Date {
    constructor(at?: number | string) {
      super(at ?? now());
    }
    static override now = now;
  };
};

function openCard(id: string, now = TODAY): Page {
  const made: string[] = [];
  const root = new El('main', made);
  const html = new El('html', made);
  const body = new El('body', made);
  const sent: Page['sent'] = [];
  const listeners: Array<(e: unknown) => void> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const parent = { postMessage: (m: Page['sent'][number]) => sent.push(JSON.parse(JSON.stringify(m))) };
  const win = {
    parent,
    addEventListener: (_: string, fn: (e: unknown) => void) => listeners.push(fn),
    matchMedia: () => ({ matches: false }),
  };
  const doc = {
    getElementById: () => root,
    createElement: (t: string) => new El(t, made),
    createElementNS: (_: string, t: string) => new El(t, made),
    createTextNode: (t: string) => new Txt(t),
    documentElement: html,
    body,
  };
  class RO {
    constructor(private fn: () => void) {}
    observe() {
      this.fn();
    }
  }
  const quiet = { ...console, warn() {}, error() {} };
  new Function(
    'window',
    'document',
    'ResizeObserver',
    'setTimeout',
    'clearTimeout',
    'console',
    'Date',
    scriptOf(card(id).html),
  )(
    win,
    doc,
    RO,
    (fn: () => void, ms: number) => timers.push({ fn, ms }),
    () => {},
    quiet,
    dateOn(now),
  );
  const page: Page = {
    root,
    html,
    sent,
    made,
    deliver: (msg, from = parent) => listeners.forEach((fn) => fn({ source: from, data: msg })),
    answer: (method, result) => {
      const m = [...sent].reverse().find((x) => x.method === method && x.id !== undefined)!;
      page.deliver({ jsonrpc: '2.0', id: m.id, result });
    },
    flush: (upTo = 1000) => timers.splice(0).forEach((t) => (t.ms <= upTo ? t.fn() : null)),
    find: (pred) => root.all().find(pred),
  };
  return page;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Open a card, shake hands as a host would, and give it a tool's answer. */
async function show(
  id: string,
  data: unknown,
  opts: {
    caps?: Record<string, unknown>;
    ctx?: Record<string, unknown>;
    input?: Record<string, unknown>;
    now?: number;
  } = {},
) {
  const p = openCard(id, opts.now);
  const init = p.sent.find((m) => m.method === 'ui/initialize')!;
  expect(init.params).toEqual({
    appInfo: { name: 'RankTape', version: '1' },
    appCapabilities: { availableDisplayModes: id === 'launch' ? ['inline', 'pip'] : ['inline'] },
    protocolVersion: '2026-01-26',
  });
  p.answer('ui/initialize', {
    protocolVersion: '2026-01-26',
    hostInfo: { name: 'test-host', version: '1' },
    hostCapabilities: opts.caps ?? { serverTools: {} },
    hostContext: { theme: 'light', locale: 'en-US', timeZone: 'UTC', ...opts.ctx },
  });
  await tick();
  expect(p.sent.some((m) => m.method === 'ui/notifications/initialized')).toBe(true);
  p.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-input',
    params: { arguments: opts.input ?? { site: 'example.com' } },
  });
  p.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: data });
  return p;
}

const button = (p: Page, text: string) => p.find((e) => e.tag === 'button' && e.textContent === text);

const EVIL = '<img src=x onerror=alert(1)><script>alert(2)</script>';
const ALLOWED = new Set([
  'main',
  'html',
  'body',
  'div',
  'p',
  'span',
  'h2',
  'header',
  'footer',
  'button',
  'svg',
  'path',
  'g',
  'rect',
  'line',
  'ul',
  'li',
  'i',
]);

/** Strangers' words show as words: no element they name is made, no attribute they carry is set. */
function expectInert(p: Page) {
  expect(p.made.filter((t) => !ALLOWED.has(t))).toEqual([]);
  for (const el of p.root.all()) for (const [k] of el.attrs) expect(/^on/i.test(k)).toBe(false);
  expect(p.root.texts().some((t) => t.includes(EVIL))).toBe(true);
}

const overviewData = (o: Partial<{ visitors: unknown; revenue: unknown; currency: unknown; period: unknown }> = {}) =>
  answer(
    withCard(
      {
        period: o.period ?? '30d',
        from: '2026-11-22T00:00:00.000Z',
        to: '2026-12-22T00:00:00.000Z',
        timezone: 'UTC',
        current: { visitors: o.visitors ?? 1234, revenue: o.revenue ?? 560 },
        previous: { visitors: 1000, revenue: 600 },
        currency: o.currency ?? 'USD',
        first_visit_at: 1,
      },
      {
        interval: 'day',
        line: [
          ['2026-12-01', 30, 0],
          ['2026-12-02', 40, 20],
          ['2026-12-03', 35, 0],
        ],
      },
    ),
  );

describe('Pulse', () => {
  test('people and sales with their change, the line, and the days in words', async () => {
    const p = await show('pulse', overviewData());
    const words = p.root.texts();
    expect(words).toEqual(
      expect.arrayContaining([
        'Pulse',
        'People',
        '1,234',
        '+23%',
        'Sales',
        '$560.00',
        '−7%',
        'Last 30 days · example.com',
        'Against the 30 days before',
      ]),
    );
    expect(p.root.all().filter((e) => e.tag === 'rect').length).toBe(1);
    expect(p.html.getAttribute('data-theme')).toBe('light');
    expect(
      p.sent.some(
        (m) => m.method === 'ui/notifications/size-changed' && (m.params as { height: number }).height === 300,
      ),
    ).toBe(true);
  });

  test('pressing 7 days asks for get_overview through the chat, for the same site, and draws the answer', async () => {
    const p = await show('pulse', overviewData(), {
      input: { site: 'example.com', filters: { channel: 'ai_search' } },
    });
    button(p, '7 days')!.fire('click');
    const asked = p.sent.at(-1)!;
    expect(asked.method).toBe('tools/call');
    expect(asked.params).toEqual({
      name: 'get_overview',
      arguments: { site: 'example.com', period: '7d', filters: { channel: 'ai_search' } },
    });
    p.answer('tools/call', overviewData({ visitors: 77, period: '7d' }));
    await tick();
    expect(p.root.texts()).toEqual(expect.arrayContaining(['77', 'Last 7 days · example.com']));
    expect(button(p, '7 days')!.getAttribute('aria-pressed')).toBe('true');
  });

  test('a day of last year says its year', async () => {
    const p = await show('pulse', overviewData(), { now: Date.parse('2027-01-01T00:30:00Z') });
    p.find((e) => e.getAttribute('role') === 'img')!.fire('pointerdown', { clientX: 150 });
    expect(p.root.texts()).toContain('Dec 2, 2026 · 40 people · $20.00');
  });

  test('touching a day tells the AI, quietly, what the owner is looking at', async () => {
    const p = await show('pulse', overviewData());
    p.find((e) => e.getAttribute('role') === 'img')!.fire('pointerdown', { clientX: 150 });
    expect(p.root.texts()).toContain('Dec 2 · 40 people · $20.00');
    p.flush();
    const told = p.sent.at(-1)!;
    expect(told.method).toBe('ui/update-model-context');
    expect(told.params).toEqual({
      content: [
        {
          type: 'text',
          text: 'On the RankTape Pulse card for example.com, the owner is looking at Dec 2 · 40 people · $20.00.',
        },
      ],
    });
  });

  test('a host that cannot run tools gets no buttons; a dark host gets the dark card', async () => {
    const p = await show('pulse', overviewData(), { caps: {}, ctx: { theme: 'dark' } });
    expect(button(p, '7 days')).toBeUndefined();
    expect(p.html.getAttribute('data-theme')).toBe('dark');
    p.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
    expect(p.html.getAttribute('data-theme')).toBe('light');
  });

  test("strangers' words and broken numbers: shown as words, never as markup, numbers as a dash", async () => {
    const p = await show(
      'pulse',
      overviewData({ visitors: Number.NaN, revenue: 'lots', currency: EVIL, period: EVIL }),
      { input: { site: EVIL } },
    );
    expect(p.root.texts()).toEqual(expect.arrayContaining(['–']));
    expectInert(p);
  });

  test('an error from the tool is shown as its words', async () => {
    const p = await show('pulse', {
      content: [{ type: 'text', text: `No site "${EVIL}" in this workspace.` }],
      isError: true,
    });
    expect(p.root.texts()).toContain(`No site "${EVIL}" in this workspace.`);
    expectInert(p);
  });
});

const journeyData = (label = 'First click from Google') =>
  answer({
    startedAt: Date.parse('2026-12-01T00:00:00Z'),
    day: 9,
    stage: 'week',
    stages: [
      { id: 'day', label: 'Day 1', fromDay: 0, done: 1, of: 2, current: false },
      { id: 'week', label: 'Week 1', fromDay: 7, done: 0, of: 1, current: true },
    ],
    milestones: [
      {
        id: 'visit',
        stage: 'day',
        label: 'First visit counted',
        how: 'Add the script.',
        at: Date.parse('2026-12-01T10:00:00Z'),
      },
      { id: 'test', stage: 'day', label: 'First site test', how: 'Run the test.', at: null },
      { id: 'google-click', stage: 'week', label, how: `Change what ${EVIL} puts first.`, at: null },
    ],
    next: { id: 'google-click', stage: 'week', label, how: `Change what ${EVIL} puts first.`, at: null },
    sentence: 'Day 10 with RankTape.',
  });

describe('Journey', () => {
  test('the track, the day, the next step; touching a milestone tells the AI', async () => {
    const p = await show('journey', journeyData());
    expect(p.root.texts()).toEqual(
      expect.arrayContaining([
        'Your journey',
        'Day 10 · 1 of 3',
        'Day 1',
        'Week 1',
        'Next · ',
        'First click from Google',
      ]),
    );
    const marks = p.root.all().filter((e) => e.tag === 'button' && e.getAttribute('class')?.startsWith('mark'));
    expect(marks.map((m) => m.getAttribute('class'))).toEqual(['mark done', 'mark todo', 'mark next']);
    expect(marks[0]!.getAttribute('aria-label')).toBe('First visit counted · Dec 1');
    marks[2]!.fire('click');
    p.flush();
    expect(p.sent.at(-1)).toMatchObject({ method: 'ui/update-model-context' });
    expect((p.sent.at(-1)!.params as { content: Array<{ text: string }> }).content[0]!.text).toStartWith(
      'On the RankTape Journey card for example.com, the owner is looking at the milestone "First click from Google": not reached yet (the next one).',
    );
  });

  test('"Help me with this" puts the next step in the chat, as the owner, only when pressed', async () => {
    const p = await show('journey', journeyData());
    expect(p.sent.some((m) => m.method === 'ui/message')).toBe(false);
    button(p, 'Help me with this')!.fire('click');
    expect(p.sent.at(-1)).toMatchObject({ method: 'ui/message', params: { role: 'user', content: { type: 'text' } } });
    expect((p.sent.at(-1)!.params as { content: { text: string } }).content.text).toStartWith(
      'Help me with my next step on RankTape for example.com: First click from Google.',
    );
  });

  test("strangers' words stay words", async () => {
    const p = await show('journey', journeyData(EVIL), { input: { site: EVIL } });
    expectInert(p);
  });
});

const releaseData = (what = 'New pricing page', extra: Record<string, unknown> = {}) =>
  answer({
    changes: [
      {
        day: '2026-11-20',
        at: 1,
        what: [what],
        ids: ['d1'],
        pages: [],
        checkpoints: [
          {
            days: 7,
            verdict: 'helped',
            ready_on: '2026-11-27',
            before: { visits: 1000, google: 0, ai: 0, money: 0 },
            after: { visits: 1200, google: 0, ai: 0, money: 0 },
            change: 0.2,
            estimate: 0.18,
            smallest: 0.1,
            control: null,
            clear_on_day: 5,
            normal: { expected: 0, band: 0.1, pairs: 40 },
            overlaps: 0,
            google: [],
            said: `Visits rose 18% after ${EVIL}.`,
          },
          {
            days: 14,
            verdict: 'too_early',
            ready_on: '2026-12-04',
            before: null,
            after: null,
            change: null,
            estimate: null,
            smallest: null,
            control: null,
            clear_on_day: null,
            normal: null,
            overlaps: 0,
            google: [],
            said: 'Ready on 4 December.',
          },
        ],
        so_far: null,
        ...extra,
      },
      {
        day: '2026-11-01',
        at: 0,
        what: ['Dark mode'],
        ids: ['d0'],
        pages: [],
        checkpoints: [
          {
            days: 7,
            verdict: 'no_change',
            ready_on: '2026-11-08',
            before: { visits: 10, google: 0, ai: 0, money: 0 },
            after: { visits: 11, google: 0, ai: 0, money: 0 },
            change: 0.1,
            estimate: 0.02,
            smallest: 0.3,
            control: null,
            clear_on_day: null,
            normal: { expected: 0, band: 0.3, pairs: 30 },
            overlaps: 0,
            google: [],
            said: 'No clear change.',
          },
        ],
        so_far: null,
      },
    ],
  });

describe('Release result', () => {
  test('the latest release: its verdict from the proof engine, its sentence, before and after', async () => {
    const p = await show('release', releaseData());
    expect(p.root.texts()).toEqual(
      expect.arrayContaining([
        'Release result',
        'New pricing page',
        'Helped',
        '1 of 2',
        'Before',
        '1,000',
        'After',
        '1,200',
        '+18%',
      ]),
    );
    expect(p.find((e) => e.getAttribute('class') === 'pin up')).toBeDefined();
  });

  test('stepping to another release or another day tells the AI; Check again asks the same tool', async () => {
    const p = await show('release', releaseData());
    button(p, '›')!.fire('click');
    expect(p.root.texts()).toEqual(expect.arrayContaining(['Dark mode', 'No clear change', '2 of 2']));
    p.flush();
    expect((p.sent.at(-1)!.params as { content: Array<{ text: string }> }).content[0]!.text).toBe(
      'On the RankTape Release card for example.com, the owner is looking at the release of Nov 1 ("Dark mode"), 7 days after: No clear change. No clear change.',
    );
    button(p, 'Check again')!.fire('click');
    expect(p.sent.at(-1)).toMatchObject({
      method: 'tools/call',
      params: { name: 'get_change_results', arguments: { site: 'example.com' } },
    });
  });

  test("from prove, Check again asks prove; the prediction's grade is shown", async () => {
    const p = await show(
      'release',
      releaseData('New pricing page', { ai_read: [], predictions: [{ says: 'Signups up 10%', grade: 'right' }] }),
    );
    expect(p.root.texts()).toEqual(expect.arrayContaining(['Prediction · Right', ' Signups up 10%']));
    button(p, 'Check again')!.fire('click');
    expect(p.sent.at(-1)).toMatchObject({ method: 'tools/call', params: { name: 'prove' } });
  });

  test('nothing released yet: one plain line', async () => {
    const p = await show('release', answer({ changes: [], next: 'call mark_deploy' }));
    expect(p.root.texts()).toContain(
      'No release measured yet. Tell your AI when a change goes live, and its result shows here 7 days later.',
    );
  });

  test("strangers' words stay words", async () => {
    const p = await show('release', releaseData(EVIL), { input: { site: EVIL } });
    expectInert(p);
  });
});

const launchData = (o: Record<string, unknown> = {}, what = 'New pricing page') =>
  answer(
    withCard(
      {
        release: { id: 'd1', what, at: '2026-12-24T09:00:00.000Z', pages: ['/pricing'] },
        live: true,
        minutes: 187,
        visits: 41,
        usual: { low: 7, high: 28, days: 28 },
        word: 'high',
        online: 3,
        ai: { reads: 2, by: ['ChatGPT'] },
        sales: { count: 0, revenue: 0, currency: 'USD', first_after_min: null },
        says: '41 visits in the first 3 hours. These hours usually bring 7 to 28.',
        ...o,
      },
      {
        line: [
          [0, 0, 0, 0],
          [60, 15, 2, 9],
          [120, 30, 4, 18],
          [187, 41, 7, 28],
        ],
      },
    ),
  );

describe('First hours', () => {
  const told = (p: Page) =>
    p.sent
      .filter((m) => m.method === 'ui/update-model-context')
      .map((m) => (m.params as { content: Array<{ text: string }> }).content[0]!.text);
  const looks = (p: Page) => p.sent.filter((m) => m.method === 'tools/call').map((m) => m.params);

  test('the word, the sentence, the line over the usual range, and the three lights', async () => {
    const p = await show('launch', launchData());
    expect(p.root.texts()).toEqual([
      'New pricing page',
      'Live 3 h 7 min',
      'More than usual',
      '41 visits in the first 3 hours. These hours usually bring 7 to 28.',
      '3 here now',
      'Read by ChatGPT',
      'No sale yet',
      'Ask why',
    ]);
    expect(p.root.all().filter((e) => e.getAttribute('class') === 'lit')).toHaveLength(2);
    expect(p.find((e) => e.getAttribute('class') === 'usual')).toBeDefined();
    expect(p.find((e) => e.getAttribute('class') === 'chart first')!.getAttribute('aria-label')).toBe(
      '41 visits since it went live, where 7 to 28 is usual',
    );
  });

  test('it stays beside the chat only when the chat can and the owner asks', async () => {
    expect(button(await show('launch', launchData()), 'Keep it beside the chat')).toBeUndefined();
    const p = await show('launch', launchData(), {
      ctx: { availableDisplayModes: ['inline', 'pip'], displayMode: 'inline' },
    });
    expect(p.sent.some((m) => m.method === 'ui/request-display-mode')).toBe(false);
    button(p, 'Keep it beside the chat')!.fire('click');
    expect(p.sent.at(-1)).toMatchObject({ method: 'ui/request-display-mode', params: { mode: 'pip' } });
    p.answer('ui/request-display-mode', { mode: 'pip' });
    await tick();
    expect(button(p, 'Keep it beside the chat')).toBeUndefined();
    // A chat that says no leaves the card as it was.
    const no = await show('launch', launchData(), {
      ctx: { availableDisplayModes: ['inline', 'pip'], displayMode: 'inline' },
    });
    button(no, 'Keep it beside the chat')!.fire('click');
    no.answer('ui/request-display-mode', { mode: 'inline' });
    await tick();
    expect(button(no, 'Keep it beside the chat')).toBeDefined();
  });

  test('it looks again by itself with its own tool, and draws what changed', async () => {
    const p = await show('launch', launchData());
    expect(looks(p)).toEqual([]);
    p.flush(30_000);
    expect(looks(p)).toEqual([{ name: 'release_now', arguments: { site: 'example.com' } }]);
    p.answer(
      'tools/call',
      launchData({ visits: 55, sales: { count: 1, revenue: 29, currency: 'USD', first_after_min: 190 } }),
    );
    await tick();
    expect(p.root.texts()).toContain('1 sale, $29.00');
    // And again after that.
    p.flush(30_000);
    expect(looks(p)).toHaveLength(2);
  });

  test('a chat that refuses gets a button instead, and is not asked again and again', async () => {
    const p = await show('launch', launchData());
    p.flush(30_000);
    p.answer('tools/call', { isError: true, content: [{ type: 'text', text: 'no such tool' }] });
    await tick();
    expect(p.root.texts()).toEqual(expect.arrayContaining(['More than usual', 'Look again']));
    p.flush(30_000);
    expect(looks(p)).toHaveLength(1);
    button(p, 'Look again')!.fire('click');
    expect(looks(p).at(-1)).toEqual({ name: 'watch_release', arguments: { site: 'example.com' } });
  });

  test('after two days, and on a chat that cannot run tools, it asks nothing', async () => {
    for (const p of [
      await show('launch', launchData({ live: false })),
      await show('launch', launchData(), { caps: {} }),
    ]) {
      p.flush(30_000);
      expect(looks(p)).toEqual([]);
    }
  });

  test('the AI hears of a change, not of every look', async () => {
    const real = Date.now;
    try {
      const p = await show('launch', launchData({ word: 'usual' }));
      p.flush(30_000);
      p.answer('tools/call', launchData({ word: 'usual', visits: 42 }));
      await tick();
      p.flush();
      expect(told(p)).toEqual([]);
      Date.now = () => real() + 61_000;
      p.deliver({
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: launchData({ word: 'high', visits: 61, says: '61 visits in the first 4 hours.' }),
      });
      p.flush();
      expect(told(p)).toEqual([
        'On the RankTape card for the release "New pricing page" on example.com, something changed: 61 visits in the first 4 hours. AI has read the site since, and there were 0 sales.',
      ]);
    } finally {
      Date.now = real;
    }
  });

  test('"Ask why" is said as the owner, only when pressed, and only when there is something to ask', async () => {
    const p = await show('launch', launchData());
    expect(p.sent.some((m) => m.method === 'ui/message')).toBe(false);
    button(p, 'Ask why')!.fire('click');
    expect((p.sent.at(-1)!.params as { content: { text: string } }).content.text).toBe(
      'On my website example.com, visits since the last release are more than usual. Look at where they came from and which pages they opened, and tell me why.',
    );
    expect(button(await show('launch', launchData({ word: 'usual' })), 'Ask why')).toBeUndefined();
  });

  test("nothing released yet: one plain line; a stranger's words stay words", async () => {
    expect((await show('launch', answer({ release: null, next: 'x' }))).root.texts()).toEqual([
      'First hours',
      'Nothing went live yet. Tell your AI when it does, and this card follows it.',
    ]);
    expectInert(await show('launch', launchData({ ai: { reads: 1, by: [EVIL] } }, EVIL), { input: { site: EVIL } }));
  });
});

describe('the bridge', () => {
  test('only the host may talk to the card; a message from anywhere else is ignored', async () => {
    const p = openCard('pulse');
    p.answer('ui/initialize', { hostCapabilities: { serverTools: {} }, hostContext: {} });
    await tick();
    p.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: overviewData() }, { postMessage() {} });
    expect(p.root.texts()).not.toContain('1,234');
    p.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: overviewData() });
    expect(p.root.texts()).toContain('1,234');
  });

  test('the host asking to tear down or ping gets an answer', async () => {
    const p = openCard('journey');
    p.deliver({ jsonrpc: '2.0', id: 'bye', method: 'ui/resource-teardown', params: { reason: 'closed' } });
    expect(p.sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 'bye', result: {} });
  });
});
