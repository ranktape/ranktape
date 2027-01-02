import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createSite, db, type Site } from '../db/app';
import { integrationFor, saveIntegration, setIntegrationStatus } from '../revenue/integrations';
import { cacheAccessToken, keepPick, pickProperty, syncAllGsc, syncGsc } from './gsc';
import { startFound } from '../getfound/getfound';

const HOUR = 3_600_000;
const real = globalThis.fetch;
// A round reads every website there is: the ones other test files left are not part of this.
beforeAll(async () => void (await db.run("DELETE FROM integrations WHERE provider = 'gsc'")));
afterEach(() => void (globalThis.fetch = real));

type Answer = () => Response;
const down: Answer = () => new Response('{}', { status: 503 });
const nothing: Answer = () => Response.json({ rows: [] });
/** Google's answers for one website, and what it was asked. Every other address answers "not found". */
function google(
  domain: string,
  answers: Answer[],
  renew: Answer = () => Response.json({ access_token: 'token', expires_in: 3600 }),
) {
  const bodies: Array<Record<string, any>> = [];
  let renewed = 0;
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input));
    if (url.startsWith('https://oauth2.googleapis.com/token')) return (renewed++, renew());
    if (!url.includes(`sc-domain:${domain}`)) return new Response('{}', { status: 404 });
    bodies.push(JSON.parse(String(init?.body ?? '{}')));
    return (answers.length > 1 ? answers.shift()! : answers[0]!)();
  }) as unknown as typeof fetch;
  return { fetcher, bodies, renewed: () => renewed };
}

async function connected(domain: string, config: Record<string, unknown> = {}, token = true): Promise<Site> {
  const site = await createSite({ domain, teamId: null });
  const i = await saveIntegration(site.id, 'gsc', {
    secret: 'refresh',
    config: {
      via: 'oauth',
      property: `sc-domain:${domain}`,
      initialSyncDone: true,
      lastSyncAt: Date.now() - 21 * HOUR,
      ...config,
    },
  });
  await setIntegrationStatus(i.id, 'ok');
  if (token) cacheAccessToken(i.id, 'token', 90 * 24 * 3600);
  return site;
}
const now = async (site: Site) => (await integrationFor(site.id, 'gsc'))!;

describe('one bad moment is not the end of a connection', () => {
  test('Google says "busy" twice, and is asked again: the numbers come, and nobody hears of it', async () => {
    const site = await connected('busy.example');
    const g = google('busy.example', [down, () => new Response('{}', { status: 429 }), nothing]);
    await syncGsc(site, { fetcher: g.fetcher, waits: [0, 0] });
    expect(await now(site)).toMatchObject({ status: 'ok', last_error: null });
  });

  test('a bad hour at Google: the connection stays, and the next round reads', async () => {
    const site = await connected('badhour.example');
    await expect(syncGsc(site, { fetcher: google('badhour.example', [down]).fetcher, waits: [0] })).rejects.toThrow(
      '503',
    );
    expect((await now(site)).status).toBe('ok');
    const g = google('badhour.example', [nothing]);
    globalThis.fetch = g.fetcher;
    await syncAllGsc(Date.now() + HOUR);
    expect(g.bodies.length).toBeGreaterThan(0);
    expect(Number((await now(site)).config.lastSyncAt)).toBeGreaterThan(Date.now());
  });

  test('no answer in time, and our own database away: the same', async () => {
    const site = await connected('noanswer.example');
    const slow = google('noanswer.example', [
      () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      },
    ]);
    await expect(syncGsc(site, { fetcher: slow.fetcher, waits: [] })).rejects.toThrow('timed out');
    expect((await now(site)).status).toBe('ok');
    // There is no ClickHouse behind these tests: rows that must be saved can't be.
    const day = new Date(Date.now() - 48 * HOUR).toISOString().slice(0, 10);
    const rows = google('noanswer.example', [
      () =>
        Response.json({
          rows: [{ keys: [day], clicks: 0, impressions: 0, position: 0 }],
          metadata: { first_incomplete_date: '2099-01-01' },
        }),
    ]);
    await expect(syncGsc(site, { fetcher: rows.fetcher, waits: [] })).rejects.toThrow();
    expect((await now(site)).status).toBe('ok');
  });

  test('Google\'s own trouble renewing the key is not "your access was removed"', async () => {
    const site = await connected('renew.example', {}, false);
    await expect(
      syncGsc(site, { fetcher: google('renew.example', [nothing], down).fetcher, waits: [0] }),
    ).rejects.toThrow('503');
    expect((await now(site)).status).toBe('ok');
    const gone = google('renew.example', [nothing], () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    await expect(syncGsc(site, { fetcher: gone.fetcher, waits: [0, 0] })).rejects.toThrow('invalid_grant');
    // A real no is told at once, not after waiting.
    expect(gone.renewed()).toBe(1);
    expect(await now(site)).toMatchObject({
      status: 'error',
      last_error: 'Google access was removed or expired. Reconnect Search Console.',
    });
  });

  test('"not so fast" and "not yours" come with the same number, and only one of them is for the owner', async () => {
    const site = await connected('fast.example');
    const said = (reason: string) =>
      google('fast.example', [
        () => Response.json({ error: { code: 403, errors: [{ domain: 'global', reason }] } }, { status: 403 }),
      ]).fetcher;
    await expect(syncGsc(site, { fetcher: said('quotaExceeded'), waits: [] })).rejects.toThrow('busy');
    expect((await now(site)).status).toBe('ok');
    await expect(syncGsc(site, { fetcher: said('forbidden'), waits: [] })).rejects.toThrow('cannot read that property');
    expect((await now(site)).status).toBe('error');
  });

  test('days go by: numbers we have stay, and only a connection that never brought any is told so', async () => {
    const later = Date.now() + 5 * 24 * HOUR;
    const read = await connected('days.example');
    await expect(
      syncGsc(read, { fetcher: google('days.example', [down]).fetcher, waits: [], now: later }),
    ).rejects.toThrow('503');
    expect(await now(read)).toMatchObject({ status: 'ok', last_error: null });
    const never = await connected('never.example', { initialSyncDone: false, lastSyncAt: 0 });
    const busy = google('never.example', [down]).fetcher;
    await expect(syncGsc(never, { fetcher: busy, waits: [] })).rejects.toThrow('503');
    expect((await now(never)).status).toBe('ok');
    await expect(syncGsc(never, { fetcher: busy, waits: [], now: later })).rejects.toThrow('503');
    expect(await now(never)).toMatchObject({
      status: 'error',
      last_error: "We couldn't read it yet. We keep trying; connecting again can help.",
    });
  });

  test('another property picked in the middle of a read: the old read stops, and says nothing about the new one', async () => {
    const site = await connected('picked.example');
    const g = google('picked.example', [
      () => Response.json({ rows: [], metadata: { first_incomplete_date: '2099-01-01' } }),
    ]);
    const fetcher = (async (u: string | URL, init?: RequestInit) => {
      await pickProperty(site, 'https://www.picked.example/');
      return g.fetcher(String(u), init);
    }) as unknown as typeof fetch;
    await expect(syncGsc(site, { fetcher, waits: [] })).rejects.toThrow('another property was picked');
    expect(await now(site)).toMatchObject({
      status: 'ok',
      last_error: null,
      config: { property: 'https://www.picked.example/', initialSyncDone: false, lastSyncAt: 0 },
    });
  });

  test('signing in again keeps the property they had picked', async () => {
    const props = ['sc-domain:kept.example', 'https://kept.example/', 'sc-domain:other.example'].map((siteUrl) => ({
      siteUrl,
      permissionLevel: 'siteOwner',
    }));
    const held = (property: string | null) => ({ config: { property } }) as unknown as Parameters<typeof keepPick>[1];
    // The same website under the name they chose; another website only when no property names this one.
    expect(keepPick('sc-domain:kept.example', held('https://kept.example/'), props)).toBe('https://kept.example/');
    expect(keepPick('sc-domain:kept.example', held('sc-domain:other.example'), props)).toBe('sc-domain:kept.example');
    expect(keepPick(null, held('sc-domain:other.example'), props)).toBe('sc-domain:other.example');
    // Not in this Google account, or never picked.
    expect(keepPick(null, held('sc-domain:gone.example'), props)).toBe(null);
    expect(keepPick('sc-domain:kept.example', null, props)).toBe('sc-domain:kept.example');

    // On the real way back, where Google's first answer is "busy".
    const site = await connected('kept.example', { property: 'https://kept.example/' });
    let asked = 0;
    const back = (async (input: string | URL) => {
      if (String(input).endsWith('/sites')) return ++asked === 1 ? down() : Response.json({ siteEntry: props });
      return Response.json({ email: 'owner@kept.example' });
    }) as unknown as typeof fetch;
    expect(
      await startFound(
        site,
        { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: '' } as Parameters<typeof startFound>[1],
        null,
        { google: back, after: async () => {} },
      ),
    ).toBe('gsc');
    expect(asked).toBe(2);
    expect((await now(site)).config.property).toBe('https://kept.example/');
  });

  test('access taken away is said at once, asked again once a day, and heals by itself when it is given back', async () => {
    const site = await connected('taken.example', { lastSyncAt: Date.now() - 12 * 24 * HOUR });
    await expect(
      syncGsc(site, {
        fetcher: google('taken.example', [() => new Response('{}', { status: 403 })]).fetcher,
        waits: [0, 0],
      }),
    ).rejects.toThrow('cannot read that property');
    expect((await now(site)).status).toBe('error');
    const g = google('taken.example', [nothing]);
    globalThis.fetch = g.fetcher;
    await syncAllGsc(Date.now() + HOUR);
    expect(g.bodies).toEqual([]);
    await syncAllGsc(Date.now() + 21 * HOUR);
    expect(await now(site)).toMatchObject({ status: 'ok', last_error: null });
    // The twelve days nobody could read are read now, not only the usual last ones.
    const { startDate, endDate } = g.bodies[0]! as { startDate: string; endDate: string };
    expect((Date.parse(endDate) - Date.parse(startDate)) / (24 * HOUR)).toBeGreaterThanOrEqual(12);
  });
});
