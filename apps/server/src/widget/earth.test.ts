import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite, updateSite, type EarthSettings, type Site, type WidgetSettings } from '../db/app';
import { daysBackKept, earthData, earthSnippets, SPANS } from './earth';
import { seenOn } from './routes';
import { cleanWidgetSettings, WIDGET_DEFAULTS } from './widget';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const PUNE = {
  'cf-connecting-ip': '203.0.113.19',
  'cf-ipcountry': 'IN',
  'cf-ipcity': 'Pune',
  'cf-iplatitude': '18.52',
  'cf-iplongitude': '73.86',
};

let site: Site;
const set = async (earth: Partial<EarthSettings>, more: Partial<WidgetSettings> = {}) => {
  site = await updateSite(site.id, {
    settings: {
      ...site.settings,
      widget: { ...WIDGET_DEFAULTS, ...more, earth: { ...WIDGET_DEFAULTS.earth, ...earth } },
    },
  });
};
const pub = () =>
  app.fetch(
    new Request(`http://localhost:3300/w/${site.public_key}/earth.json`, {
      headers: { 'x-forwarded-for': '203.0.113.201' },
    }),
  );

beforeAll(async () => {
  site = await createSite({ domain: 'earth.example' });
});

describe('RankTape Earth on a website', () => {
  test('stays off until the owner turns it on, and says nothing while off', async () => {
    const r = await pub();
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(await r.json()).toEqual({ enabled: false });
  });

  test('its page of proof names the list the places come from: the card on the website links there', async () => {
    await set({ enabled: true });
    const card = (await (await pub()).json()) as { verified: string };
    const page = await app.fetch(new Request(`http://localhost:3300${new URL(card.verified).pathname}`));
    expect(page.status).toBe(200);
    const said = await page.text();
    expect(said).toContain('<a href="/privacy" rel="noopener">Privacy</a>');
    expect(said).not.toContain('db-ip');
  });

  test('hides below the minimum instead of showing a made-up number', async () => {
    await set({ enabled: true, minVisitors: 5 });
    const body = (await (await pub()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ enabled: true, show: false });
    expect(body.last30).toBeUndefined();
    expect(body.points).toBeUndefined();
  });

  test('a real visit shows up, with the dot rounded so nobody can be picked out', async () => {
    await set({ enabled: true });
    const res = await app.fetch(
      new Request('http://localhost:3300/api/event', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', origin: 'https://earth.example', 'user-agent': CHROME, ...PUNE },
        body: JSON.stringify({
          s: 'earth.example',
          vid: 'visitor-earth-1',
          t: 'pageview',
          u: 'https://earth.example/',
          pid: 'pv9abcdef',
        }),
      }),
    );
    expect(res.status).toBe(202);
    const d = await earthData(site);
    expect(d).toMatchObject({
      enabled: true,
      show: true,
      online: 1,
      last30: 1,
      countries: [{ code: 'IN', name: 'India', n: 1 }],
    });
    expect((d as { minutes: number[] }).minutes).toHaveLength(30);
    expect((d as { minutes: number[] }).minutes[29]).toBe(1);
    expect((d as { points: number[][] }).points).toEqual([[18.5, 74, 1, 1]]);
    expect(JSON.stringify(d)).not.toContain('visitor-earth-1');
    expect(JSON.stringify(d)).not.toContain('Pune');
  });

  test('the owner decides how much of "where" to show', async () => {
    await set({ enabled: true }, { place: 'country' });
    expect(((await earthData(site)) as { points: number[][] }).points).toEqual([[20, 75, 1, 1]]);
    await set({ enabled: true }, { place: 'none' });
    expect(await earthData(site)).toMatchObject({ show: true, online: 1, points: [], countries: [] });
  });

  test('stays away from pages the owner hid it on, and the preview always works', async () => {
    await set({ enabled: true }, { hidePaths: ['/checkout/*'] });
    expect(await earthData(site, { path: '/checkout/pay' })).toMatchObject({ enabled: true, show: false });
    expect(await earthData(site, { path: '/' })).toMatchObject({ show: true });
    await set({ enabled: false });
    expect(await earthData(site)).toEqual({ enabled: false });
    expect(await earthData(site, { preview: true })).toMatchObject({ enabled: true, show: true });
  });

  test('settings are checked, and older saved settings still work', () => {
    expect(
      cleanWidgetSettings({
        earth: { enabled: true, style: 'spaceship' as never, theme: 'neon' as never, minVisitors: -4 },
      }).earth,
    ).toEqual({ enabled: true, minVisitors: 0 });
    expect(cleanWidgetSettings({ earth: { style: 'globe', theme: 'dark' } }).earth).toEqual({
      style: 'globe',
      theme: 'dark',
    });
  });

  test('the owner picks how far back: 30 minutes up to 60 days', async () => {
    expect(cleanWidgetSettings({ earth: { range: '60d' } }).earth).toEqual({ range: '60d' });
    expect(cleanWidgetSettings({ earth: { range: '90d' as never } }).earth).toEqual({});
    // A day is 24 bars of an hour, 60 days are 30 bars of two days.
    expect(SPANS['1d']).toEqual({ span: 86_400_000, bars: 24 });
    expect(SPANS['60d']).toEqual({ span: 60 * 86_400_000, bars: 30 });
    await set({ enabled: true, range: '1d' });
    const d = (await earthData(site)) as {
      chosen: string;
      total: number;
      bars: number[];
      online: number;
      minutes: number[];
    };
    expect(d.chosen).toBe('1d');
    // Whoever is on the site now is counted, and cards a browser still has from before keep their half hour.
    expect(d.total).toBeGreaterThanOrEqual(d.online);
    expect(d.bars.at(-1)).toBeGreaterThanOrEqual(d.online);
    expect(d.minutes).toHaveLength(30);
    await set({ enabled: true, range: '60d' });
    expect(await earthData(site)).toMatchObject({ chosen: '60d' });
    // The preview can show a choice before it's saved; a website can't pick its own.
    expect(await earthData(site, { preview: true, range: '3d' })).toMatchObject({ chosen: '3d' });
    expect(await earthData(site, { range: '3d' })).toMatchObject({ chosen: '60d' });
  });

  test("a days-back count that couldn't be read is never shown as a smaller one", async () => {
    // The visits database is down in these tests. The card used to say "1 person in the last 30 days" from
    // the last half hour alone, and kept saying it for 5 minutes because the failed read was kept.
    await set({ enabled: true, range: '30d' });
    const d = (await earthData(site)) as {
      range: string;
      total: number;
      last30: number;
      bars: number[];
      minutes: number[];
    };
    expect(d).toMatchObject({ chosen: '30d', range: '30m', bucket: 60_000 });
    expect(d.total).toBe(d.last30);
    expect(d.bars).toEqual(d.minutes);
    // Not kept: the next look asks the database again.
    expect(daysBackKept(site.id, '30d')).toBe(false);
  });

  test('switched on in the dashboard, the tracker already on the site loads it: nothing to paste', async () => {
    const extras = async () =>
      (await app.fetch(new Request('http://localhost:3300/w/site/earth.example/extras.json'))).json();
    await set({ enabled: false }, { enabled: false });
    expect(await extras()).toEqual({});
    await set({ enabled: true }, { enabled: false });
    expect(await extras()).toEqual({ earth: { src: expect.stringContaining('/js/earth.js'), key: site.public_key } });
    await set({ enabled: true }, { enabled: true });
    expect(await extras()).toMatchObject({
      earth: { key: site.public_key },
      live: { src: expect.stringContaining('/js/live.js'), key: site.public_key },
    });
    expect(
      await (await app.fetch(new Request('http://localhost:3300/w/site/nobody.example/extras.json'))).json(),
    ).toEqual({});
  });

  test('says when a page of the site really showed it, and only the site counts', async () => {
    await set({ enabled: true });
    const from = (origin: string) =>
      app.fetch(
        new Request(`http://localhost:3300/w/${site.public_key}/earth.json`, {
          headers: { origin, 'x-forwarded-for': '203.0.113.202' },
        }),
      );
    await from('https://evil.example');
    expect(seenOn(site.id, 'earth')).toBeNull();
    await from('https://www.earth.example');
    expect(seenOn(site.id, 'earth')).toMatchObject({ host: 'earth.example' });
  });

  test('new sites start with a globe, light, shown only where the tag is', () => {
    expect(WIDGET_DEFAULTS.earth).toMatchObject({ enabled: false, style: 'globe', theme: 'light', spot: 'tag' });
    expect(cleanWidgetSettings({ earth: { style: 'button' as never } }).earth).toEqual({});
    expect(cleanWidgetSettings({ earth: { spot: 'corner' } }).earth).toEqual({ spot: 'corner' });
    expect(cleanWidgetSettings({ earth: { spot: 'moon' as never } }).earth).toEqual({});
  });

  test('a site that chose the small button during its few hours gets the globe', async () => {
    await set({ enabled: true, style: 'button' as never });
    expect(await earthData(site, { preview: true })).toMatchObject({ style: 'globe' });
  });

  test('a tag shows even when the site is quiet, unless the owner set a higher minimum', async () => {
    await set({ enabled: true, minVisitors: 1 });
    expect(await earthData(site, { path: '/' })).toMatchObject({ show: true });
    await set({ enabled: true, minVisitors: 500 });
    expect(await earthData(site, { path: '/' })).toMatchObject({ show: false });
  });

  test('one tag to paste anywhere, and it can fix itself to a globe or a card', () => {
    const s = earthSnippets(site);
    expect(s.tag).toContain('<div data-rt-earth></div>');
    expect(s.tag).toContain(`data-key="${site.public_key}"`);
    expect(s.globe).toContain('data-style="globe"');
    expect(s.card).toContain('data-style="card"');
  });
});
