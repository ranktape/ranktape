import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { config } from '../config';
import { db } from '../db/app';
import { sentForTests } from '../lib/email';
import { kindOf } from '../analytics/sources';
import * as px from './proxy';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const TARGET = 'proxy.ranktape.test';
let ipSeq = 60;

/** A browser (cookie jar) talking to the app in memory. */
class Client {
  cookie = '';
  ip = `198.51.100.${ipSeq++}`;
  async req(method: string, path: string, body?: unknown) {
    const h: Record<string, string> = { 'x-forwarded-for': this.ip };
    if (this.cookie) h.cookie = this.cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET') h.origin = config.appOrigin;
    const res = await app.fetch(
      new Request('http://localhost:3300' + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('rt_s=')) this.cookie = set.split(';')[0]!;
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  }
}

async function signup(email: string): Promise<Client> {
  const c = new Client();
  const r = await c.req('POST', '/api/auth/signup', { email, password: 'a long enough password' });
  expect(r.status).toBeLessThan(300);
  return c;
}

function lastLink(to: string): string {
  const mail = [...sentForTests].reverse().find((m) => (Array.isArray(m.to) ? m.to : [m.to]).includes(to));
  return mail!.action!.url;
}

let owner: Client;
let viewer: Client;
let siteId: string;
const saved = { ...config.proxy };

beforeAll(async () => {
  owner = await signup('px-owner@example.com');
  const teamId = (await owner.req('GET', '/api/auth/me')).json.teams[0].id;
  const verify = new URL(lastLink('px-owner@example.com'));
  await owner.req('GET', verify.pathname + verify.search);
  siteId = (await owner.req('POST', '/api/sites', { domain: 'pxtest.com', teamId })).json.site.id;
  await owner.req('POST', `/api/teams/${teamId}/invites`, { email: 'px-viewer@example.com', role: 'viewer' });
  const token = new URL(lastLink('px-viewer@example.com')).searchParams.get('invite')!;
  viewer = await signup('px-viewer@example.com');
  await viewer.req('POST', '/api/auth/invite/accept', { token });
});

beforeEach(() => {
  config.proxy.target = TARGET;
  config.proxy.cfZoneId = '';
  config.proxy.cfToken = '';
  px.setProxyDepsForTests({ dns: async () => ({ cname: '', a: [] }), probe: async () => false });
});
afterEach(async () => {
  Object.assign(config.proxy, saved);
  px.setProxyDepsForTests(null);
  await db.exec('DELETE FROM proxy_domains;');
});

describe('setting up a tracking domain from the dashboard', () => {
  test('the owner picks a name and gets the exact record to add', async () => {
    const before = await owner.req('GET', `/api/sites/${siteId}/proxy`);
    expect(before.json).toMatchObject({
      available: true,
      blocked_reason: null,
      root: 'pxtest.com',
      target: TARGET,
      suggestion: 'data',
      domain: null,
    });

    const r = await owner.req('PUT', `/api/sites/${siteId}/proxy`, { hostname: 'data' });
    expect(r.status).toBe(200);
    expect(r.json.domain).toMatchObject({
      hostname: 'data.pxtest.com',
      status: 'dns',
      record: { type: 'CNAME', name: 'data', value: TARGET },
    });
    expect(r.json.domain.snippet).toContain('https://data.pxtest.com/');

    const check = await owner.req('POST', `/api/sites/${siteId}/proxy/check`);
    expect(check.status).toBe(200);
    expect(check.json.domain.checked_at).toBeGreaterThan(0);

    const gone = await owner.req('DELETE', `/api/sites/${siteId}/proxy`);
    expect(gone.json.domain).toBeNull();
    expect((await owner.req('POST', `/api/sites/${siteId}/proxy/check`)).status).toBe(404);
  });

  test('a refused name comes back as a plain message', async () => {
    const r = await owner.req('PUT', `/api/sites/${siteId}/proxy`, { hostname: 'analytics' });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain('Ad blockers');
  });

  test('switched off on this server: says so and creates nothing', async () => {
    config.proxy.target = '';
    expect((await owner.req('GET', `/api/sites/${siteId}/proxy`)).json.available).toBe(false);
    expect((await owner.req('PUT', `/api/sites/${siteId}/proxy`, { hostname: 'data' })).status).toBe(400);
    expect(await px.proxyForSite(siteId)).toBeNull();
  });

  test('a viewer can look but not change', async () => {
    expect((await viewer.req('GET', `/api/sites/${siteId}/proxy`)).status).toBe(200);
    expect((await viewer.req('PUT', `/api/sites/${siteId}/proxy`, { hostname: 'data' })).status).toBe(403);
    expect((await viewer.req('POST', `/api/sites/${siteId}/proxy/check`)).status).toBe(403);
    expect((await viewer.req('DELETE', `/api/sites/${siteId}/proxy`)).status).toBe(403);
  });

  test('strangers and logged-out people see nothing', async () => {
    const stranger = await signup('px-stranger@example.com');
    expect((await stranger.req('GET', `/api/sites/${siteId}/proxy`)).status).toBe(404);
    expect((await stranger.req('GET', `/api/sites/${siteId}/sources`)).status).toBe(404);
    expect((await new Client().req('GET', `/api/sites/${siteId}/proxy`)).status).toBe(401);
    expect((await new Client().req('GET', `/api/sites/${siteId}/sources`)).status).toBe(401);
  });

  test('a shared dashboard link shows neither this nor the exact links', async () => {
    const shared = (await owner.req('POST', `/api/sites/${siteId}/share`)).json.site.share_url as string;
    const token = new URL(shared).searchParams.get('share')!;
    const guest = new Client();
    expect((await guest.req('GET', `/api/sites/${siteId}/proxy?share=${token}`)).status).toBe(403);
    expect((await guest.req('GET', `/api/sites/${siteId}/sources?share=${token}`)).status).toBe(403);
    await owner.req('DELETE', `/api/sites/${siteId}/share`);
  });

  test('a server with its own certificates can ask if a name is ours', async () => {
    await owner.req('PUT', `/api/sites/${siteId}/proxy`, { hostname: 'data' });
    const ask = (d: string) => app.fetch(new Request(`http://localhost:3300/api/proxy/allowed?domain=${d}`));
    expect((await ask('data.pxtest.com')).status).toBe(200);
    expect((await ask('nothing.pxtest.com')).status).toBe(404);
    expect((await ask('')).status).toBe(404);
  });
});

describe('what we know about a place', () => {
  const k = (o: Partial<Parameters<typeof kindOf>[0]>) =>
    kindOf({ how: '', rhost: '', rpath: '', lid: '', camp: '', chan: 'referral', ...o });
  test('each clue gets its own kind', () => {
    expect(k({ how: 'link', lid: 'abc', rhost: 'reddit.com' })).toBe('tracked');
    expect(k({ how: 'app', rhost: 'com.linkedin.android' })).toBe('app');
    expect(k({ how: 'referrer', rhost: 't.co', rpath: '/abc' })).toBe('short');
    expect(k({ how: 'referrer', rhost: 'blog.example', rpath: '/post' })).toBe('page');
    expect(k({ how: 'referrer', rhost: 'reddit.com' })).toBe('site');
    expect(k({ how: 'in_app' })).toBe('in_app');
    expect(k({ how: 'click_id' })).toBe('click');
    expect(k({ how: 'tag', camp: 'spring' })).toBe('tag');
    expect(k({ chan: 'direct' })).toBe('direct');
  });
  test('older visits (from before we stored how) still get a kind', () => {
    expect(k({ lid: 'abc' })).toBe('tracked');
    expect(k({ rhost: 'reddit.com' })).toBe('site');
    expect(k({ camp: 'spring' })).toBe('tag');
    expect(k({ chan: 'organic_social' })).toBe('tag');
  });
});
