import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite } from '../db/app';
import { GA_SCOPE, ONE_YES, giveBack } from '../gsc/gsc';
import {
  getIntegration,
  integrationFor,
  integrationSecret,
  saveIntegration,
  setIntegrationStatus,
} from '../revenue/integrations';
import { finishLink, platformById } from './connect';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const names = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'COMPOSIO_API_KEY'] as const;
const had = Object.fromEntries(names.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
const domain = `ourgoogle-${Date.now().toString(36)}.example`;
const analytics = `ga-${domain}`;
const second = `ga2-${domain}`;
/** what this Google account has in Analytics: property id → the website it measures */
let properties: Record<string, string> = {};
let ticked = ONE_YES;
/** the websites it has in Search Console */
const listed = [domain, analytics];
let keys = 0;
/** every key given back to Google */
const given: string[] = [];

beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  delete process.env.COMPOSIO_API_KEY;
  // Google, as its docs say it answers. Nothing reaches the real one.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token')
      return json({
        access_token: 'at',
        refresh_token: `rt${++keys}`,
        scope: ticked.join(' '),
        expires_in: 3600,
        token_type: 'Bearer',
      });
    if (url === 'https://oauth2.googleapis.com/revoke')
      return (given.push(String((init?.body as URLSearchParams).get('token'))), json({}));
    if (url.startsWith('https://analyticsadmin.googleapis.com/v1beta/accountSummaries'))
      return json({
        accountSummaries: [
          {
            propertySummaries: Object.keys(properties).map((id) => ({
              property: `properties/${id}`,
              displayName: `Property ${id}`,
            })),
          },
        ],
      });
    const streams = /properties\/(\d+)\/dataStreams/.exec(url);
    if (streams)
      return json({ dataStreams: [{ webStreamData: { defaultUri: `https://${properties[streams[1]!]}` } }] });
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo')
      return json({ sub: 'g1', email: 'owner@shop.example', email_verified: true, name: 'Asha Test' });
    if (url === 'https://www.googleapis.com/webmasters/v3/sites')
      return json({ siteEntry: listed.map((d) => ({ siteUrl: `sc-domain:${d}`, permissionLevel: 'siteOwner' })) });
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const k of names) had[k] === undefined ? delete process.env[k] : (process.env[k] = had[k]);
});

describe('Search Console through our own Google sign-in', () => {
  test('from "Connect" to connected, with nothing but one yes at Google; the owner\'s AI is sent the same way', async () => {
    const owner = await createUser({ email: `own-${domain}@mail.test`, password: 'a long test password' });
    const team = await createTeam('Shop', owner.id);
    const site = await createSite({ domain, teamId: team.id });
    const cookie = `rt_s=${await createSession(owner.id)}`;
    const call = (method: string, path: string, headers: Record<string, string> = { Cookie: cookie }) =>
      app.request(path, { method, redirect: 'manual', headers: { Origin: config.appOrigin, ...headers } });
    const gsc = async () => {
      const d = (await (await call('GET', `/api/sites/${site.id}/connect`)).json()) as {
        on: boolean;
        composio: boolean;
        platforms: Array<{ id: string; state: string }>;
      };
      return {
        on: d.on,
        composio: d.composio,
        gsc: d.platforms.find((p) => p.id === 'gsc')!.state,
        ga4: d.platforms.find((p) => p.id === 'ga4')!.state,
      };
    };

    expect(await gsc()).toEqual({ on: true, composio: false, gsc: 'ready', ga4: 'ready' });
    const press = (await (await call('POST', `/api/sites/${site.id}/connect/gsc`)).json()) as { url: string };
    const start = await call('GET', press.url);
    expect(start.status).toBe(302);
    const google = new URL(start.headers.get('location')!);
    expect(google.host).toBe('accounts.google.com');
    const back = await call(
      'GET',
      `/api/auth/google/callback?state=${encodeURIComponent(google.searchParams.get('state')!)}&code=from-google`,
    );
    // Back on the Connect screen, where they pressed it.
    expect(new URL(back.headers.get('location')!).searchParams.get('view')).toBe('grow');
    expect(['reading', 'live', 'error']).toContain((await gsc()).gsc);
    expect((await integrationFor(site.id, 'gsc'))?.config).toMatchObject({
      via: 'oauth',
      property: `sc-domain:${domain}`,
    });

    // The owner's AI is sent to the page with the button, never told it isn't switched on.
    const { key } = await createApiKey(team.id, 'AI', 'write', owner.id);
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'connect_platform', arguments: { site: domain, platform: 'gsc' } },
      }),
    });
    const said = await res.text();
    expect(said).toContain('view=grow&tab=connect');
    expect(said).not.toContain('switched on');
  });
});

describe('Google Analytics through our own Google sign-in', () => {
  let userId = '';
  let teamId = '';
  const setUp = async (d: string) => {
    if (!userId) {
      userId = (await createUser({ email: `ga-${domain}@mail.test`, password: 'a long test password' })).id;
      teamId = (await createTeam('Analytics', userId)).id;
    }
    const site = await createSite({ domain: d, teamId });
    const cookie = `rt_s=${await createSession(userId)}`;
    const call = (method: string, path: string) =>
      app.request(path, {
        method,
        redirect: 'manual',
        headers: { Origin: config.appOrigin, Cookie: cookie, 'content-type': 'application/json' },
      });
    /** Press Connect, say yes at Google, come back: the code the screen turns into words. */
    const yes = async (id: 'ga4' | 'gsc') => {
      const press = (await (await call('POST', `/api/sites/${site.id}/connect/${id}`)).json()) as { url: string };
      const google = new URL((await call('GET', press.url)).headers.get('location')!);
      const back = await call(
        'GET',
        `/api/auth/google/callback?state=${encodeURIComponent(google.searchParams.get('state')!)}&code=from-google`,
      );
      await Bun.sleep(60);
      return {
        scopes: google.searchParams.get('scope')!.split(' '),
        said: new URL(back.headers.get('location')!).searchParams.get('connect'),
      };
    };
    const state = async (id: string) =>
      (
        (await (await call('GET', `/api/sites/${site.id}/connect`)).json()) as {
          platforms: Array<{ id: string; state: string; choices: unknown[] }>;
        }
      ).platforms.find((p) => p.id === id)!;
    return { site, call, yes, state };
  };

  test('one press reads the property that measures this site, and Search Console comes with the same yes', async () => {
    properties = { '111': `www.${analytics}`, '222': 'another-shop.example' };
    const s = await setUp(analytics);
    const r = await s.yes('ga4');
    expect(r.scopes).toContain(GA_SCOPE);
    expect(r.said).toBe('ga4-reading');
    expect((await integrationFor(s.site.id, 'ga4'))!.config).toMatchObject({
      via: 'google',
      property: '111',
      account: 'owner@shop.example',
    });
    expect(['reading', 'live', 'error']).toContain((await s.state('ga4')).state);
    expect((await integrationFor(s.site.id, 'gsc'))!.config).toMatchObject({ property: `sc-domain:${analytics}` });
    expect(await finishLink(s.site, platformById('ga4')!)).toBe(
      (await integrationFor(s.site.id, 'ga4'))!.status !== 'error',
    );
  });

  test('no property names the site: pressed, they pick; with Search Console, nobody is asked', async () => {
    properties = { '222': 'another-shop.example', '333': 'third-shop.example' };
    const s = await setUp(second);
    await s.yes('gsc');
    expect(await integrationFor(s.site.id, 'ga4')).toBeNull();
    expect((await s.yes('ga4')).said).toBe('ga4-choose');
    const tile = await s.state('ga4');
    expect(tile.state).toBe('choose');
    expect(tile.choices).toHaveLength(2);
  });

  test('left unticked, or an account with no Analytics: said so, and nothing is saved', async () => {
    const s = await setUp(`ga3-${domain}`);
    ticked = ONE_YES.filter((x) => x !== GA_SCOPE);
    expect((await s.yes('ga4')).said).toBe('ga4-unticked');
    ticked = ONE_YES;
    properties = {};
    expect((await s.yes('ga4')).said).toBe('ga4-none');
    expect(await integrationFor(s.site.id, 'ga4')).toBeNull();
  });

  test('signing in once is enough for all the websites of that account in the workspace, and for nobody else', async () => {
    const mineIs = `keys-${domain}`;
    listed.push(mineIs);
    const s = await setUp(mineIs);
    const hold = async (name: string, team: string, provider: 'gsc' | 'ga4', account: string, stopped = false) => {
      const site = await createSite({ domain: `${name}-${domain}`, teamId: team });
      const i = await saveIntegration(site.id, provider, {
        secret: 'older key',
        config: {
          via: provider === 'gsc' ? 'oauth' : 'google',
          account,
          property: 'x',
          initialSyncDone: true,
          lastSyncAt: Date.now(),
        },
      });
      await setIntegrationStatus(
        i.id,
        stopped ? 'error' : 'ok',
        stopped ? 'Google access was removed or expired. Reconnect Search Console.' : null,
      );
      return async () => ({ key: await integrationSecret(i.id), status: (await getIntegration(i.id))!.status });
    };
    const elsewhere = (await createTeam('Another workspace', userId)).id;
    const stopped = await hold('stopped', teamId, 'gsc', 'owner@shop.example', true);
    const working = await hold('working', teamId, 'ga4', 'owner@shop.example');
    const client = await hold('client', teamId, 'gsc', 'client@else.example');
    const outside = await hold('outside', elsewhere, 'gsc', 'owner@shop.example');

    // Something left unticked at Google: the older keys may do more, so they stay.
    ticked = ONE_YES.filter((x) => x !== GA_SCOPE);
    await s.yes('gsc');
    expect(await stopped()).toEqual({ key: 'older key', status: 'error' });
    ticked = ONE_YES;
    await s.yes('gsc');
    const newest = `rt${keys}`;
    expect(await integrationSecret((await integrationFor(s.site.id, 'gsc'))!.id)).toBe(newest);
    // The one that had stopped is asked again at the next round; the one that worked goes on.
    expect(await stopped()).toEqual({ key: newest, status: 'waiting' });
    expect(await working()).toEqual({ key: newest, status: 'ok' });
    expect(await client()).toEqual({ key: 'older key', status: 'ok' });
    expect(await outside()).toEqual({ key: 'older key', status: 'ok' });
  });

  test('disconnecting one website never ends the same Google account on the others; the last one gives the key back', async () => {
    const { db } = await import('../db/app');
    const mine = async () =>
      await db.all<{ id: string; site_id: string; provider: string }>(
        "SELECT id, site_id, provider FROM integrations WHERE provider IN ('gsc', 'ga4') AND secret_enc IS NOT NULL AND config LIKE '%owner@shop.example%'",
      );
    given.length = 0;
    const all = await mine();
    expect(all.length).toBeGreaterThan(2);
    const last = (await integrationSecret(all.at(-1)!.id))!;
    for (const [n, i] of all.entries()) {
      // The old code gave the key back here, the first time, and every other website stopped.
      expect(given).toEqual([]);
      await giveBack((await integrationFor(i.site_id, i.provider))!);
      if (n < all.length - 1) expect((await mine()).length).toBe(all.length - 1 - n);
    }
    expect(given).toEqual([last]);
  });
});
