import { describe, expect, test, beforeAll } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Use a throwaway SQLite database for tests.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-test-'));

const { createSite } = await import('../db/app');
const { processHit } = await import('./collect');
const { resolvePeriod, bucketKeys } = await import('../api/period');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const ctx = (now: number, ua = UA) => ({ ua, ip: '203.0.113.7', country: 'IN', now });

beforeAll(async () => {
  await createSite({ domain: 'shop.test', timezone: 'Asia/Kolkata' });
});

describe('processHit', () => {
  test('session attribution is carried from the landing pageview to the purchase', async () => {
    const t0 = Date.UTC(2026, 10, 2, 6, 0, 0);
    const a = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/pricing', r: 'https://www.perplexity.ai/', pid: 'p1' },
      ctx(t0),
    );
    const b = await processHit(
      { s: 'shop.test', t: 'event', n: 'Purchase', u: 'https://shop.test/checkout', rv: { a: 49.999, c: 'usd' } },
      ctx(t0 + 60_000),
    );
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.event!.session_id).toBe(a.event!.session_id);
    expect(b.event!).toMatchObject({
      type: 'revenue',
      channel: 'ai_search',
      ai_engine: 'Perplexity',
      entry_path: '/pricing',
      revenue: 50,
      currency: 'USD',
    });
  });

  test('30 minutes of inactivity starts a new session', async () => {
    const t0 = Date.UTC(2026, 10, 2, 8, 0, 0);
    const a = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/a', r: 'https://t.co/x' },
      ctx(t0, UA + ' x'),
    );
    const b = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/b' },
      ctx(t0 + 31 * 60_000, UA + ' x'),
    );
    if (!a.ok || !b.ok) throw new Error('expected ok');
    expect(b.event!.session_id).not.toBe(a.event!.session_id);
    expect(b.event!.channel).toBe('direct');
  });

  test('time on a page joins its open visit, but never starts a visit with no page in it', async () => {
    const ua = UA + ' left-open';
    const t0 = Date.UTC(2026, 10, 2, 8, 30, 0);
    const page = await processHit({ s: 'shop.test', t: 'pageview', u: 'https://shop.test/a', pid: 'lo1' }, ctx(t0, ua));
    const soon = await processHit(
      { s: 'shop.test', t: 'engagement', u: 'https://shop.test/a', pid: 'lo1', e: { ms: 9000, sc: 40 } },
      ctx(t0 + 60_000, ua),
    );
    if (!page.ok || !soon.ok) throw new Error('expected ok');
    expect(soon.event!.session_id).toBe(page.event!.session_id);
    // The tab left open for 45 minutes, then closed: its goodbye arrives after the visit is over.
    const late = await processHit(
      { s: 'shop.test', t: 'engagement', u: 'https://shop.test/a', pid: 'lo1', e: { ms: 0, sc: 40, x: 2 } },
      ctx(t0 + 46 * 60_000, ua),
    );
    expect(late).toEqual({ ok: false, reason: 'stale' });
    // Someone who never opened a page here: same.
    const stray = await processHit(
      { s: 'shop.test', t: 'engagement', u: 'https://shop.test/b', pid: 'zz9', e: { ms: 3000, sc: 0 } },
      ctx(t0, UA + ' stray'),
    );
    expect(stray).toEqual({ ok: false, reason: 'stale' });
  });

  describe('one person, one name, when their address changes in the middle of a visit', () => {
    const t0 = Date.UTC(2026, 10, 2, 10, 0, 0);
    const phone =
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
    const from = (ip: string, at: number, ua = phone, country = 'IN') => ({ ua, ip, country, now: t0 + at });
    const wifi = '203.0.113.50';
    const mobile = '198.51.100.7';
    const open = async (
      u: string,
      r: string | undefined,
      pid: string,
      c: ReturnType<typeof from>,
      more: object = {},
    ) => {
      const res = await processHit(
        {
          s: 'shop.test',
          t: 'pageview',
          u: `https://shop.test${u}`,
          r: r && (r.startsWith('/') ? `https://shop.test${r}` : r),
          pid,
          w: 412,
          lg: 'en',
          ...more,
        },
        c,
      );
      if (!res.ok) throw new Error('expected ok');
      return res.event!;
    };

    test('the next page, from a link on the page they were on, is the same visit', async () => {
      const a = await open('/f1', 'https://www.google.com/', 'fa1', from(wifi, 0));
      const b = await open('/f2', '/f1', 'fa2', from(mobile, 35_000));
      expect([b.visitor_id, b.session_id, b.channel]).toEqual([a.visitor_id, a.session_id, 'organic_search']);
      // And everything after it, from either address.
      const c = await open('/f3', '/f2', 'fa3', from(mobile, 50_000));
      const d = await open('/f4', '/f3', 'fa4', from(wifi, 70_000));
      expect([c.session_id, d.session_id]).toEqual([a.session_id, a.session_id]);
    });
    test('time on the page, sent from the new address, is theirs too', async () => {
      const a = await open('/g1', undefined, 'ga1', from('203.0.113.51', 0));
      const bye = await processHit(
        { s: 'shop.test', t: 'engagement', u: 'https://shop.test/g1', pid: 'ga1', e: { ms: 30_000, sc: 80 } },
        from('198.51.100.8', 40_000),
      );
      expect(bye.ok && bye.event!.session_id).toBe(a.session_id);
    });
    test('two people with the same phone on that page: we can not tell, so nobody is joined', async () => {
      const a = await open('/h1', undefined, 'ha1', from('203.0.113.60', 0));
      const b = await open('/h1', undefined, 'hb1', from('203.0.113.61', 1000));
      const c = await open('/h2', '/h1', 'hc1', from('198.51.100.9', 20_000));
      expect(new Set([a.visitor_id, b.visitor_id, c.visitor_id]).size).toBe(3);
    });
    test('another browser, another screen, another country, or a page nobody was on: somebody else', async () => {
      const a = await open('/k1', undefined, 'ka1', from('203.0.113.70', 0));
      const others = [
        await open('/k2', '/k1', 'kb1', from('198.51.100.20', 9000, UA)),
        await open('/k2', '/k1', 'kc1', from('198.51.100.21', 9000), { w: 390 }),
        await open('/k2', '/k1', 'kd1', from('198.51.100.22', 9000, phone, 'DE')),
        await open('/k2', '/elsewhere', 'ke1', from('198.51.100.23', 9000)),
        await open('/k2', undefined, 'kf1', from('198.51.100.24', 9000)),
        await open('/k2', 'https://www.google.com/k1', 'kg1', from('198.51.100.25', 9000)),
      ];
      for (const o of others) expect(o.visitor_id).not.toBe(a.visitor_id);
    });
    test('somebody who left that page for another one is not on it any more', async () => {
      const a = await open('/m1', undefined, 'ma1', from('203.0.113.80', 0));
      await open('/m9', '/m1', 'ma2', from('203.0.113.80', 5000));
      const b = await open('/m2', '/m1', 'mb1', from('198.51.100.30', 9000));
      expect(b.visitor_id).not.toBe(a.visitor_id);
    });
    test('half an hour later it is a new visit, by somebody new', async () => {
      const a = await open('/n1', undefined, 'na1', from('203.0.113.90', 0));
      const b = await open('/n2', '/n1', 'nb1', from('198.51.100.40', 31 * 60_000));
      expect(b.session_id).not.toBe(a.session_id);
    });
  });

  test('opening the site again from a ChatGPT answer is a new visit from ChatGPT, even minutes after the last one', async () => {
    const ua = UA + ' reopened';
    const t0 = Date.UTC(2026, 10, 2, 9, 0, 0);
    const hit = async (at: number, u: string, r?: string) => {
      const res = await processHit({ s: 'shop.test', t: 'pageview', u, r }, ctx(t0 + at, ua));
      if (!res.ok) throw new Error('expected ok');
      return res.event!;
    };
    const typed = await hit(0, 'https://shop.test/');
    expect(typed.channel).toBe('direct');

    const fromGpt = await hit(60_000, 'https://shop.test/', 'https://chatgpt.com/');
    expect(fromGpt.session_id).not.toBe(typed.session_id);
    expect(fromGpt).toMatchObject({ channel: 'ai_search', ai_engine: 'ChatGPT', source: 'ChatGPT' });

    // Reloading keeps the same referrer, moving around the site has our own: still the same visit.
    expect((await hit(90_000, 'https://shop.test/', 'https://chatgpt.com/')).session_id).toBe(fromGpt.session_id);
    expect((await hit(120_000, 'https://shop.test/pricing', 'https://shop.test/')).session_id).toBe(fromGpt.session_id);
    expect((await hit(130_000, 'https://shop.test/pricing?ref=header', 'https://shop.test/')).session_id).toBe(
      fromGpt.session_id,
    );
    // Coming back with no clue (a bookmark) doesn't cancel what we know.
    const bookmark = await hit(150_000, 'https://shop.test/');
    expect(bookmark.session_id).toBe(fromGpt.session_id);
    expect(bookmark.source).toBe('ChatGPT');
    // Coming back from a payment page is not a new source either.
    expect((await hit(180_000, 'https://shop.test/thanks', 'https://checkout.stripe.com/')).session_id).toBe(
      fromGpt.session_id,
    );

    // ChatGPT's own tag on a link works with no referrer at all.
    const ua2 = UA + ' tagged';
    const a = await processHit({ s: 'shop.test', t: 'pageview', u: 'https://shop.test/' }, ctx(t0, ua2));
    const b = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/?utm_source=chatgpt.com' },
      ctx(t0 + 5000, ua2),
    );
    if (!a.ok || !b.ok) throw new Error('expected ok');
    expect(b.event!.session_id).not.toBe(a.event!.session_id);
    expect(b.event!.ai_engine).toBe('ChatGPT');
    const c = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/?utm_source=chatgpt.com' },
      ctx(t0 + 9000, ua2),
    );
    if (!c.ok) throw new Error('expected ok');
    expect(c.event!.session_id).toBe(b.event!.session_id);
  });

  test('a tab left open is told apart from somebody arriving', async () => {
    const t0 = Date.UTC(2026, 10, 2, 12, 0, 0);
    const hit = async (ua: string, at: number, u: string, more: { r?: string; nt?: number; hl?: number } = {}) => {
      const res = await processHit({ s: 'shop.test', t: 'pageview', u, ...more }, ctx(t0 + at, UA + ua));
      if (!res.ok) throw new Error('expected ok');
      return res.event!;
    };
    // Found on Google, read a page, left the tab open. An hour later they press a link on that page: the
    // visit had ended, so this is a new one, with no trail. But nobody arrived: the tab was already open.
    const found = await hit(' tab', 0, 'https://shop.test/blog/x', { r: 'https://www.google.com/' });
    const later = await hit(' tab', 60 * 60_000, 'https://shop.test/pricing', { r: 'https://shop.test/blog/x' });
    expect(later.session_id).not.toBe(found.session_id);
    expect(later).toMatchObject({
      channel: 'direct',
      source: 'Direct',
      via: 'reopen',
      referrer_host: '',
      entry_path: '/pricing',
    });

    // A page reloaded, or brought back when the browser started again, with nothing saying where it was
    // before.
    expect(await hit(' reload', 0, 'https://shop.test/app', { nt: 1 })).toMatchObject({
      channel: 'direct',
      via: 'reopen',
    });
    // Somebody really arriving with no trail is not marked.
    expect(await hit(' typed', 0, 'https://shop.test/')).toMatchObject({ channel: 'direct', via: '' });
    // The browser told the site's server that a link on another website opened the page: sent here, not
    // typed.
    expect(await hit(' sent', 0, 'https://shop.test/', { hl: 1 })).toMatchObject({
      channel: 'direct',
      source: 'Direct',
      via: 'sent',
    });
    // A page that says where it came from needs no help, and isn't Direct.
    expect(await hit(' named', 0, 'https://shop.test/', { hl: 1, r: 'https://www.google.com/' })).toMatchObject({
      channel: 'organic_search',
      via: 'referrer',
    });
    // Only the tag's own "1" counts.
    expect(await hit(' odd', 0, 'https://shop.test/', { nt: 7 })).toMatchObject({ channel: 'direct', via: '' });

    // A reloaded page that still says where it first came from keeps saying it: the source is not taken away.
    expect(await hit(' kept', 0, 'https://shop.test/', { r: 'https://www.google.com/', nt: 1 })).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
      via: 'referrer',
    });

    // Two tabs: one opened from ChatGPT a while ago, one typed just now. Reloading the old tab still says
    // "ChatGPT", but nobody came from ChatGPT again, so the visit that is open goes on.
    const typed = await hit(' two', 0, 'https://shop.test/');
    const reloaded = await hit(' two', 60_000, 'https://shop.test/guide', { r: 'https://chatgpt.com/', nt: 1 });
    expect(reloaded.session_id).toBe(typed.session_id);
    expect(reloaded.channel).toBe('direct');
    // Without the reload mark, the same page view is somebody arriving from ChatGPT.
    const arrived = await hit(' two', 120_000, 'https://shop.test/guide', { r: 'https://chatgpt.com/' });
    expect(arrived.session_id).not.toBe(typed.session_id);
    expect(arrived.channel).toBe('ai_search');
  });

  test('a click on a Google AI answer is a visit from Google AI, and a plain Google result is still Google', async () => {
    const t0 = Date.UTC(2026, 10, 2, 10, 0, 0);
    const answer = await processHit(
      {
        s: 'shop.test',
        t: 'pageview',
        u: 'https://shop.test/',
        r: 'https://www.google.com/',
        tx: 'ten slots … one shortcut',
      },
      ctx(t0, UA + ' answer'),
    );
    if (!answer.ok) throw new Error('expected ok');
    expect(answer.event!).toMatchObject({
      channel: 'ai_search',
      ai_engine: 'Google AI',
      source: 'Google AI',
      referrer_host: 'google.com',
      entry_path: '/',
    });

    const result = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/', r: 'https://www.google.com/' },
      ctx(t0, UA + ' result'),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.event!).toMatchObject({ channel: 'organic_search', source: 'Google', ai_engine: '' });

    // For people in the UK Google marks the address itself; the page is still the same page.
    const marked = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/ramen?googsrc=ai-uk', r: 'https://www.google.co.uk/' },
      ctx(t0, UA + ' marked'),
    );
    if (!marked.ok) throw new Error('expected ok');
    expect(marked.event!).toMatchObject({ channel: 'ai_search', ai_engine: 'Google AI', entry_path: '/ramen' });

    // Words sent with anything but a page view, or blank words, never change where a visit came from.
    const blank = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/', r: 'https://www.google.com/', tx: '   ' },
      ctx(t0, UA + ' blank'),
    );
    if (!blank.ok) throw new Error('expected ok');
    expect(blank.event!.channel).toBe('organic_search');
  });

  test('Googlebot running the tag is a read of the page, never a visit, and only its page view counts', async () => {
    const googlebot =
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/141.0.7390.122 Safari/537.36';
    const t0 = Date.UTC(2026, 10, 2, 11, 0, 0);
    const view = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/pricing?ref=x' },
      ctx(t0, googlebot),
    );
    expect(view).toMatchObject({
      ok: false,
      reason: 'bot',
      bot: { org: 'Google', bot: 'Googlebot', category: 'search', path: '/pricing' },
    });
    const later = await processHit(
      { s: 'shop.test', t: 'engagement', u: 'https://shop.test/pricing', pid: 'p', e: { ms: 4000, sc: 50 } as never },
      ctx(t0 + 4000, googlebot),
    );
    expect(later).toMatchObject({ ok: false, reason: 'bot' });
    expect((later as { bot?: unknown }).bot).toBeUndefined();
  });

  test('engagement payload becomes counters + signal rows', async () => {
    // Time on a page belongs to a visit, so the page is opened first.
    await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/pricing/', pid: 'p9' },
      ctx(Date.UTC(2026, 10, 2, 9) - 5_000),
    );
    const r = await processHit(
      {
        s: 'shop.test',
        t: 'engagement',
        u: 'https://shop.test/pricing/',
        pid: 'p9',
        e: {
          ms: 1000,
          sc: 140,
          rc: 1,
          dc: 0,
          hz: 2,
          ta: 0,
          cp: 0,
          er: 0,
          ex: 0,
          sig: [
            { k: 'hesitate', s: 'a#buy', l: 'Buy', v: 2000 },
            { k: 'bogus', s: 'x' },
          ],
        },
      },
      ctx(Date.UTC(2026, 10, 2, 9)),
    );
    if (!r.ok) throw new Error('expected ok');
    expect(r.event).toMatchObject({ type: 'engagement', path: '/pricing', scroll_pct: 100, hesitations: 2 });
    expect(r.signals).toHaveLength(1);
    expect(r.signals[0]).toMatchObject({ kind: 'hesitate', selector: 'a#buy', value: 2000 });
  });

  test('bots, unknown sites and bad payloads are rejected', async () => {
    expect(
      await processHit(
        { s: 'shop.test', t: 'pageview', u: 'https://shop.test/' },
        ctx(Date.now(), 'Mozilla/5.0 (compatible; GPTBot/1.2)'),
      ),
    ).toMatchObject({
      ok: false,
      reason: 'bot',
      bot: { org: 'OpenAI' },
    });
    expect(
      await processHit({ s: 'other.test', t: 'pageview', u: 'https://other.test/' }, ctx(Date.now())),
    ).toMatchObject({ ok: false, reason: 'unknown_site' });
    expect(await processHit({ s: 'shop.test', t: 'hack', u: 'x' }, ctx(Date.now()))).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  test('attribution-mode visitor id is used instead of the hash', async () => {
    const r = await processHit(
      { s: 'shop.test', t: 'pageview', u: 'https://shop.test/', vid: 'abcDEF123456' },
      ctx(Date.now()),
    );
    if (!r.ok) throw new Error('expected ok');
    expect(r.event!.visitor_id).toBe('a_abcDEF123456');
  });
});

describe('periods (India is UTC+5:30)', () => {
  test('today starts at local midnight and hours are local', () => {
    const now = new Date(Date.UTC(2026, 10, 2, 6, 10));
    const p = resolvePeriod('today', 'Asia/Kolkata', now);
    expect(p.from.toISOString()).toBe('2026-11-01T18:30:00.000Z');
    const keys = bucketKeys(p);
    expect(keys[0]).toBe('2026-11-02 00:00');
    expect(keys[keys.length - 1]).toBe('2026-11-02 11:00');
  });
  test('30d has 30 daily buckets', () => {
    const p = resolvePeriod('30d', 'America/New_York', new Date(Date.UTC(2026, 10, 2, 15)));
    expect(bucketKeys(p)).toHaveLength(30);
  });
});

describe("what a person typed, standing in the page's address", () => {
  const t0 = Date.UTC(2026, 10, 9, 6, 0, 0);
  const open = async (ip: string, u: string, r?: string, more: Record<string, unknown> = {}) => {
    const res = await processHit({ s: 'shop.test', t: 'pageview', u, r, pid: 'p1', ...more }, { ...ctx(t0), ip });
    if (!res.ok) throw new Error(res.reason);
    return res;
  };

  test('a sign-in form pressed too early: we learn that a password was there, and never keep it', async () => {
    const res = await open(
      '203.0.113.31',
      'https://shop.test/login?email=me%40mail.com&password=hunter2',
      'https://shop.test/login',
    );
    expect(res.signals).toEqual([
      expect.objectContaining({ kind: 'typed', selector: 'password', label: 'password', path: '/login', value: 1 }),
    ]);
    // Not in the row, not in the signals, not in the visit, and not in the address handed on.
    expect(JSON.stringify(res)).not.toMatch(/hunter2|me%40mail|me@mail/);
    expect(String(res.url)).toBe('https://shop.test/login?email=~email&password=~password');
  });

  test("the page after it doesn't bring it along as where the person came from", async () => {
    await open('203.0.113.32', 'https://shop.test/login', 'https://www.google.com/');
    const next = await open('203.0.113.32', 'https://shop.test/account', 'https://shop.test/login?password=hunter2');
    expect(JSON.stringify(next)).not.toContain('hunter2');
    expect(next.signals).toEqual([]);
  });

  test("a newsletter's link with the reader's email isn't the site's doing, and a reload is said once", async () => {
    expect(
      (await open('203.0.113.33', 'https://shop.test/offer?email=me@mail.com', 'https://mail.google.com/')).signals,
    ).toEqual([]);
    expect((await open('203.0.113.34', 'https://shop.test/offer?email=me@mail.com')).signals).toEqual([]);
    expect(
      (await open('203.0.113.35', 'https://shop.test/verify?email=me@mail.com', 'https://shop.test/signup', { nt: 1 }))
        .signals,
    ).toEqual([]);
    expect(
      (await open('203.0.113.36', 'https://shop.test/verify?email=me@mail.com', 'https://shop.test/signup')).signals,
    ).toHaveLength(1);
  });
});
