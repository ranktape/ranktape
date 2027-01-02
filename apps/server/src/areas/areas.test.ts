import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-areas-'));

const { createSite, updateSite, getSite } = await import('../db/app');
const { processHit, visitOf } = await import('../ingest/collect');
const { cleanWatch, recAreas } = await import('./areas');
const { areaFor } = await import('@ranktape/shared/src/areas');
const { rolesOfTraits } = await import('../ingest/identity');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
let who = 0;
/** Another person each time: the visitor id is made from the browser and the address. */
const person = () => {
  const ua = `${UA} Person/${who++}`;
  return (now: number) => ({ ua, ip: '203.0.113.9', country: 'IN', now });
};
const T0 = Date.UTC(2026, 11, 21, 6, 0, 0);

beforeAll(async () => {
  const s = await createSite({ domain: 'app.test', timezone: 'UTC' });
  await updateSite(s.id, {
    settings: {
      ...s.settings,
      watch: cleanWatch(
        {
          areas: [
            { where: '/dashboard', role: 'Signed-in users', count: false, rec: false },
            { where: '/dashboard/welcome', role: 'New people', count: true, rec: true },
            { where: 'admin.app.test', role: 'Admins', count: false, rec: false },
            { where: '/seller', role: 'Sellers', count: true, rec: false },
          ],
          roles: [{ name: 'Admin', count: false }],
        },
        s,
      ),
    },
  });
});

describe('the most exact area wins', () => {
  const areas = [
    { where: '/dashboard' },
    { where: '/dashboard/welcome' },
    { where: 'app.example.com' },
    { where: 'app.example.com/admin' },
  ];
  test('a longer path, then a host with a path, then a path, then a host', () => {
    expect(areaFor(areas, 'example.com', '/dashboard/x')?.where).toBe('/dashboard');
    expect(areaFor(areas, 'example.com', '/dashboard/welcome/1')?.where).toBe('/dashboard/welcome');
    expect(areaFor(areas, 'app.example.com', '/admin/users')?.where).toBe('app.example.com/admin');
    expect(areaFor(areas, 'app.example.com', '/dashboard')?.where).toBe('/dashboard');
    expect(areaFor(areas, 'app.example.com', '/billing')?.where).toBe('app.example.com');
    expect(areaFor(areas, 'WWW.App.Example.com', '/BILLING/')?.where).toBe('app.example.com');
  });
  test('a page in no area is the public website, and a word that only starts the same is not inside', () => {
    expect(areaFor(areas, 'example.com', '/pricing')).toBeNull();
    expect(areaFor(areas, 'example.com', '/dashboards-guide')).toBeNull();
  });
});

describe("the owner's choice, checked", () => {
  const site = () => getSite('app.test')!;
  test('areas are made regular; recording needs counting; the same area twice is kept once', () => {
    const w = cleanWatch(
      {
        areas: [
          { where: 'https://app.test/Dashboard/', role: ' Users ', count: false, rec: true },
          { where: '/dashboard', role: 'Again', count: true },
        ],
      },
      site(),
      5,
    );
    expect(w).toEqual({ areas: [{ where: '/dashboard', role: 'Users', count: false, rec: false }], roles: [], at: 5 });
  });
  test('the whole website, another website, or no name are refused in words', () => {
    expect(() => cleanWatch({ areas: [{ where: '/', role: 'All', count: false }] }, site())).toThrow('/dashboard');
    expect(() => cleanWatch({ areas: [{ where: 'app.test', role: 'All', count: false }] }, site())).toThrow(
      'is not a part of',
    );
    expect(() => cleanWatch({ areas: [{ where: 'evil.com/admin', role: 'Admins', count: false }] }, site())).toThrow(
      'is not a part of',
    );
    expect(() => cleanWatch({ areas: [{ where: '/admin', role: '', count: false }] }, site())).toThrow('Name who uses');
  });
  test('the recorder learns only which areas it may record', () => {
    expect(recAreas(site())).toEqual([
      ['/dashboard', 0],
      ['/dashboard/welcome', 1],
      ['admin.app.test', 0],
      ['/seller', 0],
    ]);
  });
});

describe('an area the owner left out', () => {
  test('its page views, time and clicks are not kept', async () => {
    const at = person();
    const land = await processHit({ s: 'app.test', t: 'pageview', u: 'https://app.test/pricing', pid: 'a1' }, at(T0));
    expect(land.ok).toBe(true);
    for (const t of ['pageview', 'engagement', 'ping', 'clicks'] as const) {
      const r = await processHit(
        {
          s: 'app.test',
          t,
          u: 'https://app.test/dashboard/projects',
          pid: 'a2',
          e: { ms: 4000 },
          c: [{ s: 'button' }],
        },
        at(T0 + 60_000),
      );
      expect(r).toEqual({ ok: false, reason: 'unwatched' });
    }
    // A whole host left out.
    expect(
      await processHit({ s: 'app.test', t: 'pageview', u: 'https://admin.app.test/users', pid: 'a3' }, at(T0 + 90_000)),
    ).toEqual({ ok: false, reason: 'unwatched' });
  });

  test('a sign-up or a sale made there still counts, tied to the visit that brought the person', async () => {
    const at = person();
    const land = await processHit(
      { s: 'app.test', t: 'pageview', u: 'https://app.test/', r: 'https://chatgpt.com/', pid: 'b1' },
      at(T0),
    );
    const sale = await processHit(
      { s: 'app.test', t: 'event', n: 'Purchase', u: 'https://app.test/dashboard/billing', rv: { a: 20, c: 'usd' } },
      at(T0 + 120_000),
    );
    const signedIn = await processHit(
      { s: 'app.test', t: 'identify', u: 'https://app.test/dashboard', uid: 'u_77', p: { plan: 'pro' } },
      at(T0 + 130_000),
    );
    if (!land.ok || !sale.ok || !signedIn.ok) throw new Error('expected all three kept');
    expect(sale.event!).toMatchObject({
      type: 'revenue',
      revenue: 20,
      session_id: land.event!.session_id,
      channel: 'ai_search',
    });
    expect(signedIn.event!.session_id).toBe(land.event!.session_id);
  });

  test('a smaller area inside it that the owner chose to watch is counted', async () => {
    const at = person();
    const r = await processHit(
      { s: 'app.test', t: 'pageview', u: 'https://app.test/dashboard/welcome', pid: 'c1' },
      at(T0),
    );
    expect(r.ok).toBe(true);
  });

  test('an area counted but not recorded refuses recordings; a recorded one takes them', async () => {
    const at = person();
    await processHit({ s: 'app.test', t: 'pageview', u: 'https://app.test/seller/items', pid: 'd1' }, at(T0));
    expect(await visitOf(getSite('app.test')!, 'https://app.test/seller/items', undefined, at(T0 + 1000))).toEqual({
      refused: 'unwatched',
    });
    expect(await visitOf(getSite('app.test')!, 'https://app.test/dashboard/x', undefined, at(T0 + 1000))).toEqual({
      refused: 'unwatched',
    });
    await processHit(
      { s: 'app.test', t: 'pageview', u: 'https://app.test/dashboard/welcome', pid: 'd2' },
      at(T0 + 2000),
    );
    expect(
      await visitOf(getSite('app.test')!, 'https://app.test/dashboard/welcome', undefined, at(T0 + 3000)),
    ).toMatchObject({ path: '/dashboard/welcome' });
  });
});

describe('a role the owner left out', () => {
  test("once the app says someone is an admin, their page views stop counting; other people's don't", async () => {
    const admin = person();
    const before = await processHit(
      { s: 'app.test', t: 'pageview', u: 'https://app.test/pricing', pid: 'e1' },
      admin(T0),
    );
    expect(before.ok).toBe(true);
    const tie = await processHit(
      { s: 'app.test', t: 'identify', u: 'https://app.test/pricing', uid: 'boss', p: { role: 'Admin' } },
      admin(T0 + 1000),
    );
    expect(tie.ok).toBe(true);
    expect(
      await processHit({ s: 'app.test', t: 'pageview', u: 'https://app.test/blog', pid: 'e2' }, admin(T0 + 2000)),
    ).toEqual({ ok: false, reason: 'unwatched' });
    expect(await visitOf(getSite('app.test')!, 'https://app.test/blog', undefined, admin(T0 + 3000))).toEqual({
      refused: 'unwatched',
    });

    const member = person();
    await processHit(
      { s: 'app.test', t: 'identify', u: 'https://app.test/pricing', uid: 'm1', p: { role: 'member' } },
      member(T0),
    );
    expect(
      (await processHit({ s: 'app.test', t: 'pageview', u: 'https://app.test/blog', pid: 'f1' }, member(T0 + 1000))).ok,
    ).toBe(true);
  });

  test('roles are read the ways apps write them', () => {
    expect(rolesOfTraits({ role: 'Admin' })).toEqual(['admin']);
    expect(rolesOfTraits({ 'User Type': 'Seller' })).toEqual(['seller']);
    expect(rolesOfTraits({ roles: 'admin, seller' })).toEqual(['admin', 'seller']);
    expect(rolesOfTraits({ type: 'buyer', role: 'owner' })).toEqual(['owner']);
    expect(rolesOfTraits({ plan: 'pro' })).toEqual([]);
  });
});
