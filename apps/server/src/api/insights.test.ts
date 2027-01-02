import { describe, expect, test } from 'bun:test';
import type { Period } from './period';
import { findInsights, type InsightData } from './insights';

const DAY = 86_400_000;
const from = new Date(Date.UTC(2026, 10, 1));
const p: Period = {
  key: '30d',
  from,
  to: new Date(from.getTime() + 30 * DAY),
  prevFrom: new Date(from.getTime() - 30 * DAY),
  prevTo: from,
  interval: 'day',
  tz: 'UTC',
} as Period;
const row = (name: string, visitors: number, customers: number, revenue = customers * 100) => ({
  name,
  visitors,
  pageviews: visitors * 2,
  revenue,
  customers,
  conversion_rate: Math.round((customers / visitors) * 1000) / 10,
});

/**
 * A month: 1,000 visitors, 30 bought at $100 each. AI chats sent 200 (20 bought), social posts 300 (1
 * bought), and the checkout has rage clicks, an error and people who looked ready but didn't pay.
 */
const data = {
  ov: {
    current: { visitors: 1000, converted: 30, conversion_rate: 3, revenue: 3000, avg_order_value: 100 },
    previous: { visitors: 1000 },
    currency: 'USD',
    first_visit_at: 1,
  },
  channels: [row('ai_search', 200, 20), row('organic_social', 300, 1), row('direct', 500, 9)],
  ai: [row('ChatGPT', 200, 20)],
  beh: {
    scores: { sessions: 1000, high_intent_no_purchase: 100, high_intent_no_purchase_pct: 10 },
    pages: [{ path: '/checkout', friction_per_100: 20, views: 100, rage: 10, dead: 5, errors: 2 }],
    rage: [{ path: '/checkout', kind: 'rage', count: 10, sessions: 8, label: 'Pay', selector: 'button' }],
    dead: [],
    errors: [{ message: 'TypeError: card is undefined', sessions: 6, count: 9, path: '/checkout' }],
    hesitate: [],
    copies: [],
    typed: [],
    vitals: [],
  },
  devices: [],
  landings: [],
  countries: [],
  sources: [],
  prevSources: [],
  prevLandings: [],
} as unknown as InsightData;

describe('money on a finding is only ever the measured gap', () => {
  const found = findInsights(p, data);
  const byId = (prefix: string) => found.find((i) => i.id.startsWith(prefix));

  test("a group that buys less: its extra buyers at everyone else's rate, times the average order, nothing guessed", () => {
    // Direct is the biggest leak: 500 visitors at 1.8% against 4.2% for everyone else (21 of 500), × $100 a
    // month.
    const weak = byId('weak-channel-')!;
    expect(weak.id).toBe('weak-channel-direct');
    expect(weak.impact).toBe(1200);
  });

  test('where people get stuck is told in visits and in plain words, the same count as on Behavior', () => {
    const stuck = byId('friction-')!;
    // 10 angry clicks in 8 visits. Behavior lists the 8, so 10 on Home read as another number for the same
    // thing.
    expect(stuck.stat).toEqual({ value: '8', label: 'visits kept pressing "Pay"' });
    expect(stuck.detail).toBe(
      '10 angry clicks, 5 clicks that did nothing, 2 errors in 100 page views. Most of it is on "Pay" (8 visits).',
    );
  });

  test('where no rate was measured (frustrating clicks, an error, people who looked ready), there is no money at all', () => {
    for (const prefix of ['friction-', 'error-', 'intent-no-purchase']) {
      const it = byId(prefix);
      expect([prefix, Boolean(it)]).toEqual([prefix, true]);
      expect([prefix, it!.impact]).toEqual([prefix, undefined]);
    }
  });

  test('the advice for AI visitors says nothing the rulebook grades D (llms.txt)', () => {
    const ai = byId('ai-search-converts')!;
    expect(ai.fix).toBeTruthy();
    for (const i of found) expect([i.id, /llms\.txt/i.test(`${i.fix ?? ''} ${i.detail}`)]).toEqual([i.id, false]);
  });
});

describe('visits AI sent that no tool can name', () => {
  const hidden = {
    state: 'found',
    reads: 818,
    minutes: 10,
    after: 400,
    before: 180,
    afterBins: [],
    beforeBins: [],
    scaled: true,
    seenShare: 0.9,
    direct: 2204,
    estimate: { likely: 226, low: 158, high: 324 },
    visits: [
      { session: 'a', path: '/pricing', at: 1, app: 'ChatGPT', minutes: 1, chance: 0.77 },
      { session: 'b', path: '/blog', at: 2, app: 'Perplexity', minutes: 3, chance: 0.5 },
      { session: 'c', path: '/blog', at: 3, app: 'ChatGPT', minutes: 5, chance: 0.2 },
    ],
  } as unknown as NonNullable<InsightData['hidden']>;
  const said = (h: InsightData['hidden']) =>
    findInsights(p, { ...data, hidden: h }).find((i) => i.id === 'hidden-ai-visits');

  test('said as an estimate with its range, about the app and the page that weigh most', () => {
    const it = said(hidden)!;
    expect(it.stat).toEqual({ value: '≈226', label: 'more visits, counted as Direct' });
    expect(it.detail).toContain('Likely 158 to 324');
    expect(it.detail).toContain('this is an estimate');
    expect(it.subject).toEqual({ dim: 'source', value: 'ChatGPT' });
    // 0.77 on /pricing beats 0.5 + 0.2 on /blog: chances are weighed, not visits counted.
    expect(it.fix).toContain('/pricing');
    expect(it.impact).toBeUndefined();
  });
  test('nothing found, too early, or not read: not a word', () => {
    for (const state of ['none', 'early', 'unsure', 'no_reads'] as const)
      expect(said({ ...hidden, state, estimate: null })).toBeUndefined();
    expect(said(null)).toBeUndefined();
    expect(said({ ...hidden, estimate: { likely: 6, low: 2, high: 12 } })).toBeUndefined();
  });
  test('when only paired visits count, it says so', () => {
    expect(said({ ...hidden, scaled: false })!.detail).toContain('only those we can match');
  });
});

describe("what people typed, in a page's address", () => {
  const said = (typed: Array<{ what: string; name: string; path: string; count: number; sessions: number }>) =>
    findInsights(p, { ...data, beh: { ...data.beh, typed } } as unknown as InsightData);
  test('a password comes before everything, with the page, how often and what to do', () => {
    const it = said([{ what: 'password', name: 'password', path: '/login', count: 1, sessions: 1 }])[0]!;
    expect(it).toMatchObject({
      id: 'typed-password-/login',
      kind: 'warning',
      title: "/login shows people's passwords in its address",
      stat: { value: '1', label: 'visit on /login' },
    });
    expect(it.detail).toContain('/login?password=… once.');
    expect(it.fix).toContain('method="post"');
    expect(it.fix).toContain('change their password');
    expect(it.impact).toBeUndefined();
  });
  test('a site with three visitors hears it too', () => {
    const small = {
      ...data,
      ov: { ...data.ov, current: { ...data.ov.current, visitors: 3 } },
      beh: { ...data.beh, typed: [{ what: 'password', name: 'pwd', path: '/in', count: 1, sessions: 1 }] },
    } as unknown as InsightData;
    expect(findInsights(p, small).map((i) => i.id)).toEqual(['typed-password-/in']);
  });
  test('an email is said too, without the password advice', () => {
    const it = said([{ what: 'email', name: 'email', path: '/verify', count: 4, sessions: 3 }]).find(
      (i) => i.id === 'typed-email-/verify',
    )!;
    expect([it.title, it.stat!.value]).toEqual(["/verify shows people's emails in its address", '3']);
    expect(it.detail).toContain('4 times');
    expect(it.fix).not.toContain('change their password');
    expect(said([]).some((i) => i.id.startsWith('typed-'))).toBe(false);
  });
});

describe('pages AI thinks the site has', () => {
  const row = (path: string, asked: number, to: string | null) => ({
    path,
    asked,
    reads: asked,
    people: 0,
    apps: ['ChatGPT'],
    last: 1,
    once: false,
    to: to ? { path: to, how: 'page' as const } : null,
  });
  const said = (rows: ReturnType<typeof row>[]) =>
    findInsights(p, { ...data, ghosts: { rows, caught: [] } }).find((i) => i.id === 'ghost-pages');
  test('said with how often, the address, and where to send it', () => {
    const it = said([row('/pricing/enterprise', 6, '/pricing'), row('/integrations/quickbooks', 3, null)])!;
    expect(it.stat!.value).toBe('9×');
    expect(it.title).toBe("AI opens 2 pages you don't have");
    expect(it.fix).toContain('Send /pricing/enterprise to /pricing');
    expect(it.impact).toBeUndefined();
  });
  test('one odd question is not a finding, and nothing like it here is said so', () => {
    expect(said([row('/x', 2, null)])).toBeUndefined();
    expect(said([])).toBeUndefined();
    expect(said([row('/integrations/quickbooks', 4, null)])!.fix).toContain(
      'Nothing here is like /integrations/quickbooks',
    );
  });
});
