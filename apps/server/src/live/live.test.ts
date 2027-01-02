import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite, kvGet, kvSet, updateSite, type Site } from '../db/app';
import { parsePage } from '../audit/audit';
import { WIDGET_DEFAULTS, widgetData } from '../widget/widget';
import { liveVisitOf, snapshot, startLive, stats, subscribe, tick, traceLive } from './live';
import { modelLoading } from './value';
import { forgetEarlier } from '../analytics/earlier';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const PUNE = {
  'cf-connecting-ip': '203.0.113.9',
  'cf-ipcountry': 'IN',
  'cf-ipcity': 'Pune',
  'cf-iplatitude': '18.52',
  'cf-iplongitude': '73.86',
};

let site: Site;
const hit = (body: object, ua = CHROME, geo: Record<string, string> = PUNE) =>
  app.fetch(
    new Request('http://localhost:3300/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://live.example', 'user-agent': ua, ...geo },
      body: JSON.stringify({ s: 'live.example', vid: 'visitor-pune-1', ...body }),
    }),
  );
const widget = async () =>
  (
    await app.fetch(
      new Request(`http://localhost:3300/w/${site.public_key}/live.json?p=/pricing`, {
        headers: { 'x-forwarded-for': '203.0.113.200' },
      }),
    )
  ).json() as Promise<Record<string, any>>;

beforeAll(async () => {
  site = await createSite({ domain: 'live.example' });
  site = await updateSite(site.id, { settings: { ...site.settings, widget: { ...WIDGET_DEFAULTS, enabled: true } } });
});

describe('live visitors', () => {
  test('a visit shows up on the globe right away, placed in the right city', async () => {
    expect(
      (
        await hit({
          t: 'pageview',
          u: 'https://live.example/pricing?utm_source=reddit',
          r: 'https://www.reddit.com/',
          pid: 'pv1abcdef',
          ti: 'Pricing',
        })
      ).status,
    ).toBe(202);
    expect(stats(site.id).online).toBe(1);
    const v = snapshot(site.id).visitors[0]!;
    // Coordinates are rounded (about 11 km) so a dot on the globe never pinpoints a home.
    expect(v).toMatchObject({
      city: 'Pune',
      country: 'IN',
      lat: 18.5,
      lon: 73.9,
      source: 'Reddit',
      path: '/pricing',
      title: 'Pricing',
      state: 'active',
    });
    expect(v.name).toBeTruthy();
    expect(JSON.stringify(v)).not.toContain('visitor-pune-1');
  });

  test("a face on the Earth opens that person's visit, and only by its public id", () => {
    const v = snapshot(site.id).visitors[0]!;
    const at = liveVisitOf(site.id, v.id);
    expect(at).toMatchObject({ path: '/pricing' });
    expect(at!.sessionId).toBeTruthy();
    expect(liveVisitOf(site.id, 'visitor-pune-1')).toBeNull();
    expect(liveVisitOf('another-site', v.id)).toBeNull();
  });

  test('bots and other websites never count', async () => {
    await hit(
      { t: 'pageview', u: 'https://live.example/', pid: 'pv2abcdef', vid: 'bot-visitor' },
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    );
    await hit({ t: 'pageview', u: 'https://copycat.example/', pid: 'pv3abcdef', vid: 'other-site' });
    expect(stats(site.id).online).toBe(1);
  });

  test('the public widget shows the real number, and hides below the minimum', async () => {
    const w = await widget();
    expect(w).toMatchObject({ enabled: true, show: true, online: 1 });
    expect(w.text).toContain('1');
    // "Show only when 3+ are online": with 1 online it hides instead of inflating the number.
    const strict = await updateSite(site.id, {
      settings: { ...site.settings, widget: { ...WIDGET_DEFAULTS, enabled: true, minOnline: 3 } },
    });
    const hidden = await widgetData(strict, '/pricing', Date.now() + 6_000);
    expect(hidden).toMatchObject({ show: false, online: 1 });
  });

  test('an arrival says exactly where it is at once: the Earth never strikes the middle of the country instead', async () => {
    const told: Array<{ event: string; data: any }> = [];
    const off = subscribe(site.id, (event, data) => told.push({ event, data }));
    await hit({ t: 'pageview', u: 'https://live.example/', pid: 'pvkochi01', vid: 'visitor-kochi-1' }, CHROME, {
      ...PUNE,
      'cf-ipcity': 'Kochi',
      'cf-iplatitude': '9.94',
      'cf-iplongitude': '76.26',
    });
    off();
    // The very first word about them, before the list of people has caught up.
    const first = told.find((t) => t.event === 'feed')!.data[0];
    expect(first).toMatchObject({ kind: 'arrive', city: 'Kochi', lat: 9.9, lon: 76.3 });
  });

  test('closing the tab is seen at once, and they are gone after a few seconds', async () => {
    const told: Array<{ event: string; data: any }> = [];
    const off = subscribe(site.id, (event, data) => told.push({ event, data }));
    await hit({
      t: 'engagement',
      u: 'https://live.example/',
      pid: 'pvkochi01',
      vid: 'visitor-kochi-1',
      e: { ms: 4000, sc: 60, rc: 0, dc: 0, hz: 0, ta: 0, cp: 0, er: 0, ex: 0, x: 2 },
    });
    await Bun.sleep(150);
    off();
    expect(told.flatMap((t) => (t.event === 'visitors' ? t.data : [])).find((v) => v.city === 'Kochi')).toMatchObject({
      leaving: true,
    });
    // Another page may be on its way: until then they still count.
    tick(Date.now() + 5_000);
    expect(snapshot(site.id).visitors.some((v) => v.city === 'Kochi')).toBe(true);
    tick(Date.now() + 9_000);
    expect(snapshot(site.id).visitors.some((v) => v.city === 'Kochi')).toBe(false);
  });

  test('a page that took long to open is the same visit going on, not somebody new', async () => {
    await hit({
      t: 'pageview',
      u: 'https://live.example/docs/slow',
      pid: 'pvkochi02',
      vid: 'visitor-kochi-1',
      ti: 'Slow page',
    });
    const v = snapshot(site.id).visitors.find((x) => x.city === 'Kochi')!;
    expect(v).toMatchObject({ pageviews: 2, entry: '/', path: '/docs/slow', leaving: false });
    expect(snapshot(site.id).feed[0]).toMatchObject({ kind: 'page', city: 'Kochi' });
    await hit({
      t: 'engagement',
      u: 'https://live.example/docs/slow',
      pid: 'pvkochi02',
      vid: 'visitor-kochi-1',
      e: { ms: 100, sc: 1, rc: 0, dc: 0, hz: 0, ta: 0, cp: 0, er: 0, ex: 0, x: 2 },
    });
    tick(Date.now() + 9_000);
  });

  test('closing the tab removes them after a short grace period', async () => {
    await hit({
      t: 'engagement',
      u: 'https://live.example/pricing',
      pid: 'pv1abcdef',
      e: { ms: 4000, sc: 60, rc: 0, dc: 0, hz: 0, ta: 0, cp: 0, er: 0, ex: 0, x: 2 },
    });
    tick(Date.now() + 5_000);
    expect(stats(site.id).online).toBe(1);
    tick(Date.now() + 20_000);
    expect(stats(site.id).online).toBe(0);
  });

  test('someone who arrives with no trail is traced back to what first brought them', async () => {
    forgetEarlier();
    await hit({ t: 'pageview', u: 'https://live.example/docs', pid: 'pv9abcdef', vid: 'visitor-back-1' });
    const here = () => snapshot(site.id).visitors.find((v) => v.path === '/docs')!;
    expect(here()).toMatchObject({ channel: 'direct', source: 'Direct', via: '' });
    expect('earlier' in here()).toBe(false);

    const asked: string[][] = [];
    const ask = async (_sql: string, params: Record<string, unknown>) => {
      asked.push(params.vids as string[]);
      return [
        {
          p_vis: 'a_visitor-back-1',
          p_first: Date.now() - 3 * 86_400_000,
          p_sid: 'an-older-visit',
          p_src: 'Google',
          p_chan: 'organic_search',
        },
      ];
    };
    // A second ago their page view may not be in the database yet: nobody is asked about too early.
    await traceLive(site, ask, Date.now());
    expect(asked).toEqual([]);
    await traceLive(site, ask, Date.now() + 2000);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('a_visitor-back-1');
    expect(here().earlier).toMatchObject({ source: 'Google', channel: 'organic_search' });
    // What goes to the screen never carries the real id.
    expect(JSON.stringify(here())).not.toContain('visitor-back-1');
    // Asked once for a visit, however often a live screen is opened.
    await traceLive(site, ask, Date.now() + 5000);
    expect(asked).toHaveLength(1);
    // Someone who came from somewhere is never asked about.
    expect(asked[0]).not.toContain('a_visitor-pune-1');
  });
});

describe('site audit page reader', () => {
  test('reads the facts the audit checks', async () => {
    const html = `<!doctype html><html lang="en"><head><title>  Acme   invoices </title>
      <meta name="description" content="Make GST invoices fast."><meta name="robots" content="noindex, follow">
      <meta property="og:title" content="Acme"><meta name="viewport" content="width=device-width">
      <link rel="canonical" href="https://acme.com/"><link rel="stylesheet" href="http://cdn.example/x.css">
      <script type="application/ld+json">{"@type":"Organization"}</script></head>
      <body><h1>One</h1><h1>Two</h1><img src="a.png"><img src="b.png" alt="B"><a href="/pricing">Pricing</a><p>Some words here for the count.</p></body></html>`;
    const f = await parsePage(html, 'https://acme.com/');
    expect(f).toMatchObject({
      title: 'Acme invoices',
      description: 'Make GST invoices fast.',
      canonical: 'https://acme.com/',
      ogTitle: true,
      ogImage: false,
      h1: 2,
      lang: 'en',
      viewport: true,
      imgNoAlt: 1,
      insecure: 1,
      links: ['/pricing'],
    });
    expect(f.robots).toContain('noindex');
    expect(f.jsonLd[0]).toContain('Organization');
    expect(f.words).toBeGreaterThan(5);
  });
});

describe('a trial copy', () => {
  // deploy.yml tries each new version next to the live app, on the same app database.
  test("never saves its live view over the live app's", async () => {
    const liveApps = { at: Date.now(), data: { 'the-live-app': { visitors: [], feed: [], clicks: [] } } };
    await kvSet('live', liveApps);
    const stopTrial = startLive({ save: false });
    await stopTrial();
    expect(await kvGet('live')).toEqual(liveApps);

    // The live app itself still saves it on the way out.
    const stopLive = startLive();
    await stopLive();
    expect(await kvGet('live')).not.toEqual(liveApps);
  });
});

describe('the value of a visit, worked out only where someone looks', () => {
  test('visits to a site nobody watches read nothing; once someone watches, the model is worked out', async () => {
    const quiet = await createSite({ domain: 'quiet-live.example' });
    const send = (vid: string) =>
      app.fetch(
        new Request('http://localhost:3300/api/event', {
          method: 'POST',
          headers: {
            'content-type': 'text/plain',
            origin: 'https://quiet-live.example',
            'user-agent': CHROME,
            ...PUNE,
          },
          body: JSON.stringify({ s: 'quiet-live.example', vid, t: 'pageview', u: 'https://quiet-live.example/' }),
        }),
      );
    expect((await send('quiet-visitor-1')).status).toBe(202);
    expect(stats(quiet.id).online).toBe(1);
    expect(modelLoading(quiet.id)).toBe(false);
    const stop = subscribe(quiet.id, () => {});
    const error = console.error;
    console.error = () => {};
    try {
      expect((await send('quiet-visitor-2')).status).toBe(202);
      expect(modelLoading(quiet.id)).toBe(true);
    } finally {
      stop();
      await Bun.sleep(50);
      console.error = error;
    }
  });
});
