import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { config } from '../config';
import { createApp } from '../app';
import { createSite, db, deleteSite, type Site } from '../db/app';
import { eventBuffer } from '../db/clickhouse';
import { HttpError } from '../lib/http';
import * as px from './proxy';
import { snippet } from '../sites/routes';

const NOW = Date.UTC(2026, 10, 2, 12);
const MIN = 60_000;
const DAY = 86_400_000;
const TARGET = 'proxy.ranktape.test';

/** A pretend DNS: name → answer. Anything else has no records. */
function fakeDns(records: Record<string, Partial<px.DnsAnswer>>) {
  return async (host: string): Promise<px.DnsAnswer> => ({ cname: '', a: [], ...(records[host] ?? {}) });
}

/** A pretend Cloudflare: remembers hostnames and every call. */
function fakeCloudflare(state: { status?: string; ssl?: string; errors?: string[]; failAll?: boolean } = {}) {
  const hostnames = new Map<string, { id: string; hostname: string }>();
  const calls: Array<{ method: string; path: string; body?: any; auth?: string }> = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const path = url.split('/custom_hostnames')[1] ?? '';
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body, auth: (init?.headers as Record<string, string>)?.Authorization });
    const reply = (status: number, result: unknown, errors: unknown[] = []) =>
      new Response(JSON.stringify({ success: status < 300, result, errors }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (state.failAll) return reply(500, null, [{ code: 1000, message: 'down' }]);
    const view = (h: { id: string; hostname: string }) => ({
      ...h,
      status: state.status ?? 'pending',
      ssl: { status: state.ssl ?? 'pending_validation' },
      verification_errors: state.errors,
    });
    if (method === 'POST') {
      const dup = [...hostnames.values()].find((h) => h.hostname === body.hostname);
      if (dup) return reply(409, null, [{ code: 1406, message: 'Duplicate custom hostname found.' }]);
      const h = { id: `cf_${hostnames.size + 1}`, hostname: body.hostname };
      hostnames.set(h.id, h);
      return reply(201, view(h));
    }
    if (method === 'GET' && path.startsWith('?hostname=')) {
      const name = decodeURIComponent(path.slice('?hostname='.length));
      return reply(200, [...hostnames.values()].filter((h) => h.hostname === name).map(view));
    }
    const h = hostnames.get(path.slice(1));
    if (!h) return reply(404, null, [{ code: 1436, message: 'not found' }]);
    if (method === 'DELETE') {
      hostnames.delete(h.id);
      return reply(200, { id: h.id });
    }
    return reply(200, view(h));
  };
  return { fetch, calls, hostnames, state };
}

let n = 0;
const newSite = async (domain = `shop${++n}.com`): Promise<Site> => await createSite({ domain });
const saved = { ...config.proxy };

function setCloudflare(on: boolean) {
  config.proxy.cfZoneId = on ? 'zone1' : '';
  config.proxy.cfToken = on ? 'secret-token' : '';
}

/** The message a setDomain/cleanHostname refusal shows. */
async function refusal(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(HttpError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  config.proxy.target = TARGET;
  setCloudflare(false);
  px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => true, now: () => NOW });
});
afterEach(async () => {
  Object.assign(config.proxy, saved);
  px.setProxyDepsForTests(null);
  await db.exec('DELETE FROM proxy_domains; DELETE FROM proxy_orphans;');
});

describe('which names can be used', () => {
  const site = { domain: 'example.com' };
  test('a short name, the full name or a pasted link all work', () => {
    for (const v of [
      'data',
      'data.example.com',
      'DATA.example.com',
      'https://data.example.com/',
      'data.example.com.',
      ' data ',
    ]) {
      expect(px.cleanHostname(site, v)).toBe('data.example.com');
    }
    expect(px.cleanHostname(site, 'a.b')).toBe('a.b.example.com');
    expect(px.cleanHostname({ domain: 'www.example.com' }, 'data')).toBe('data.example.com');
    expect(px.cleanHostname({ domain: 'shop.example.com' }, 'data')).toBe('data.example.com');
    expect(px.cleanHostname({ domain: 'shop.example.co.uk' }, 'data')).toBe('data.example.co.uk');
  });

  test('the owned part of a domain', () => {
    expect(px.rootDomain('example.com')).toBe('example.com');
    expect(px.rootDomain('app.example.com')).toBe('example.com');
    expect(px.rootDomain('app.example.co.uk')).toBe('example.co.uk');
    expect(px.rootDomain('example.co.in')).toBe('example.co.in');
    expect(px.rootDomain('a.b.example.com.au')).toBe('example.com.au');
    expect(px.rootDomain('app.example.io')).toBe('example.io');
  });

  test('refuses the site itself, other domains and bad characters', async () => {
    expect(await refusal(() => px.cleanHostname(site, 'example.com'))).toContain("website's own address");
    expect(await refusal(() => px.cleanHostname(site, 'www.example.com'))).toContain("website's own address");
    expect(await refusal(() => px.cleanHostname({ domain: 'app.example.com' }, 'app'))).toContain(
      "website's own address",
    );
    expect(await refusal(() => px.cleanHostname(site, 'data.other.com'))).toContain('.example.com');
    expect(await refusal(() => px.cleanHostname(site, 'exa mple'))).toContain('letters, numbers');
    expect(await refusal(() => px.cleanHostname(site, 'bad_name'))).toContain('letters, numbers');
    expect(await refusal(() => px.cleanHostname(site, '-bad'))).toContain('letters, numbers');
    expect(await refusal(() => px.cleanHostname(site, ''))).toContain('Type a name');
  });

  test('refuses names that block lists look for, explaining why', async () => {
    for (const name of [
      'analytics',
      'stats',
      'tracking',
      'my-metrics',
      'pixel',
      'ads',
      'tag',
      'plausible',
      'rt',
      'track.a',
    ]) {
      expect(await refusal(() => px.cleanHostname(site, name))).toContain('Ad blockers');
    }
    // Only whole words count.
    expect(px.cleanHostname(site, 'adventure')).toBe('adventure.example.com');
    expect(px.cleanHostname(site, 'catalog')).toBe('catalog.example.com');
  });

  test('sites on a shared address cannot add DNS records', () => {
    for (const d of ['acme.vercel.app', 'acme.netlify.app', 'acme.myshopify.com', 'acme.github.io', 'acme.pages.dev'])
      expect(px.whyNotPossible({ domain: d })).toContain('belongs to');
    for (const d of ['demo.ranktape.local', 'localhost', 'localhost:3000', 'site.test', '127.0.0.1'])
      expect(px.whyNotPossible({ domain: d })).toContain('public');
    for (const d of ['example.com', 'www.example.co.uk', 'shop.example.io', 'xn--80ak6aa92e.xn--p1ai'])
      expect(px.whyNotPossible({ domain: d })).toBeNull();
  });

  test("won't take a name that already serves something, and suggests a free one", async () => {
    const site = await newSite();
    px.setProxyDepsForTests({
      dns: fakeDns({
        [`data.${site.domain}`]: { a: ['1.2.3.4'] },
        [`hello.${site.domain}`]: { cname: 'x.mailhost.com' },
      }),
    });
    const msg = await refusal(() => px.setDomain(site, 'data'));
    expect(msg).toContain('already used');
    expect(msg).toContain(`go.${site.domain}`);
    expect(await px.proxyForSite(site.id)).toBeNull();
  });

  test('a wildcard record does not count as in use', async () => {
    const site = await newSite();
    const dns = async (host: string) =>
      host.endsWith(site.domain) ? { cname: '', a: ['9.9.9.9'] } : { cname: '', a: [] };
    px.setProxyDepsForTests({ dns });
    const d = await px.setDomain(site, 'data');
    expect(d.hostname).toBe(`data.${site.domain}`);
  });

  test('one name belongs to one website', async () => {
    const a = await newSite('app.brand.com');
    const b = await newSite('shop.brand.com');
    await px.setDomain(a, 'data');
    expect(await refusal(() => px.setDomain(b, 'data'))).toContain('another website');
  });

  test('tokens are random, lowercase and start with a letter', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const d = await px.setDomain(await newSite(), 'data');
      expect(d.token).toMatch(/^[a-z][a-z0-9]{7}$/);
      seen.add(d.token);
    }
    expect(seen.size).toBe(5);
  });
});

describe('reading the DNS record, in plain words', () => {
  async function start(records: (host: string) => Record<string, Partial<px.DnsAnswer>>) {
    const site = await newSite();
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => false });
    const d = await px.setDomain(site, 'data');
    px.setProxyDepsForTests({ dns: fakeDns(records(host)), probe: async () => false });
    return { site, d: await px.checkDomain(d), host };
  }

  test('nothing there yet: no complaint, still waiting', async () => {
    const { d } = await start(() => ({}));
    expect(d.status).toBe('dns');
    expect(d.detail).toBe('');
  });

  test('pointing elsewhere says where', async () => {
    const { d } = await start((h) => ({ [h]: { cname: 'elsewhere.net' } }));
    expect(d.status).toBe('dns');
    expect(d.detail).toContain('elsewhere.net');
    expect(d.detail).toContain(TARGET);
  });

  test('the Cloudflare orange cloud gets its own hint', async () => {
    const { d } = await start((h) => ({ [h]: { a: ['104.21.0.1'] } }));
    expect(d.status).toBe('dns');
    expect(d.detail).toContain('grey');
  });

  test('a provider that hides the CNAME but ends at our address counts as right', async () => {
    const { d } = await start((h) => ({ [h]: { a: ['104.21.0.1'] }, [TARGET]: { a: ['104.21.0.1', '172.67.0.1'] } }));
    expect(d.status).toBe('ssl');
  });

  test('the domain added to the end of the value', async () => {
    const site = await newSite();
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => false });
    const d = await px.setDomain(site, 'data');
    px.setProxyDepsForTests({
      dns: fakeDns({ [d.hostname]: { cname: `${TARGET}.${site.domain}` } }),
      probe: async () => false,
    });
    const next = await px.checkDomain(d);
    expect(next.detail).toContain('dot at the end');
  });

  test('the name typed in full, so the provider doubled it', async () => {
    const site = await newSite();
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => false });
    const d = await px.setDomain(site, 'data');
    px.setProxyDepsForTests({
      dns: fakeDns({ [`${d.hostname}.${site.domain}`]: { cname: TARGET } }),
      probe: async () => false,
    });
    const next = await px.checkDomain(d);
    expect(next.detail).toContain('In the Name box type only: data');
  });

  test('a failed lookup changes nothing', async () => {
    const site = await newSite();
    const d = await px.setDomain(site, 'data');
    px.setProxyDepsForTests({ dns: async () => ({ cname: '', a: [], failed: true }), now: () => NOW + MIN });
    const next = await px.checkDomain(d);
    expect(next.status).toBe('dns');
    expect(next.detail).toBe('');
    expect(next.checked_at).toBe(NOW + MIN);
  });
});

describe('going live without Cloudflare (a server that issues its own certificates)', () => {
  test('record + working page = active', async () => {
    const site = await newSite();
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({ dns: fakeDns({ [host]: { cname: TARGET } }), probe: async () => true, now: () => NOW });
    const d = await px.setDomain(site, 'data');
    expect(d.status).toBe('active');
    expect(d.active_at).toBe(NOW);
    expect(d.provider).toBe('dns');
  });

  test('record right but the page does not answer yet: securing', async () => {
    const site = await newSite();
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({ dns: fakeDns({ [host]: { cname: TARGET } }), probe: async () => false });
    expect((await px.setDomain(site, 'data')).status).toBe('ssl');
  });
});

describe('Cloudflare', () => {
  async function ready(cf: ReturnType<typeof fakeCloudflare>, probe = async () => true) {
    setCloudflare(true);
    const site = await newSite();
    const host = `data.${site.domain}`;
    const set = (records: Record<string, Partial<px.DnsAnswer>>, now = NOW) =>
      px.setProxyDepsForTests({ dns: fakeDns(records), fetch: cf.fetch, probe, now: () => now });
    set({});
    return { site, host, set };
  }

  test('no certificate is ordered until the record is right', async () => {
    const cf = fakeCloudflare();
    const { site, host, set } = await ready(cf);
    const d = await px.setDomain(site, 'data');
    expect(d.status).toBe('dns');
    expect(cf.calls).toHaveLength(0);
    set({ [host]: { cname: 'elsewhere.net' } });
    await px.checkDomain(d);
    expect(cf.calls).toHaveLength(0);
  });

  test('walks from record to certificate to working', async () => {
    const cf = fakeCloudflare();
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } });

    d = await px.checkDomain(d);
    expect(d.status).toBe('ssl');
    expect(d.provider).toBe('cloudflare');
    expect(d.provider_id).toBe('cf_1');
    const post = cf.calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ hostname: host, ssl: { method: 'http', type: 'dv' } });
    expect(post.auth).toBe('Bearer secret-token');

    cf.state.status = 'active';
    cf.state.ssl = 'active';
    d = await px.checkDomain(d);
    expect(d.status).toBe('active');
    expect(d.detail).toBe('');
    // One hostname, never created twice.
    expect(cf.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  test('a stuck certificate gets a nudge, at most every 10 minutes', async () => {
    const cf = fakeCloudflare();
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } }, NOW);
    d = await px.checkDomain(d);
    const patches = () => cf.calls.filter((c) => c.method === 'PATCH');
    expect(patches()).toHaveLength(1);
    set({ [host]: { cname: TARGET } }, NOW + MIN);
    d = await px.checkDomain(d);
    expect(patches()).toHaveLength(1);
    set({ [host]: { cname: TARGET } }, NOW + 11 * MIN);
    d = await px.checkDomain(d);
    expect(patches()).toHaveLength(2);
    expect(patches()[0]!.body).toEqual({ ssl: { method: 'http', type: 'dv' } });
  });

  test('timed out: asks the customer to press Check now, which retries', async () => {
    const cf = fakeCloudflare({ ssl: 'validation_timed_out' });
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } });
    d = await px.checkDomain(d);
    expect(d.status).toBe('error');
    expect(d.detail).toContain('Check now');
    expect(cf.calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    d = await px.checkDomain(d, { nudge: true });
    expect(cf.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  test('a CAA record is explained', async () => {
    const cf = fakeCloudflare({ errors: ['caa_error: blocked'] });
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } });
    d = await px.checkDomain(d);
    expect(d.status).toBe('ssl');
    expect(d.detail).toContain('CAA');
  });

  test('a leftover hostname is taken back instead of failing', async () => {
    const cf = fakeCloudflare();
    cf.hostnames.set('cf_old', { id: 'cf_old', hostname: 'data.leftover.com' });
    setCloudflare(true);
    const site = await newSite('leftover.com');
    px.setProxyDepsForTests({
      dns: fakeDns({ 'data.leftover.com': { cname: TARGET } }),
      fetch: cf.fetch,
      probe: async () => true,
      now: () => NOW,
    });
    await db.run(
      'INSERT INTO proxy_orphans (provider_id, hostname, created_at) VALUES (?, ?, ?)',
      'cf_old',
      'data.leftover.com',
      NOW,
    );
    const d = await px.setDomain(site, 'data');
    expect(d.provider_id).toBe('cf_old');
    expect(await db.all('SELECT * FROM proxy_orphans')).toHaveLength(0);
  });

  test('Cloudflare being down never blames the customer', async () => {
    const cf = fakeCloudflare({ failAll: true });
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } });
    d = await px.checkDomain(d);
    expect(d.status).toBe('dns');
    expect(d.detail).toBe('');
  });

  test('removing stops the cost; if Cloudflare is down the loop finishes it later', async () => {
    const cf = fakeCloudflare();
    const { site, host, set } = await ready(cf);
    let d = await px.setDomain(site, 'data');
    set({ [host]: { cname: TARGET } });
    d = await px.checkDomain(d);
    expect(cf.hostnames.size).toBe(1);
    cf.state.failAll = true;
    await px.removeDomain(site.id);
    expect(await px.proxyForSite(site.id)).toBeNull();
    expect(cf.hostnames.size).toBe(1);
    expect(await db.all('SELECT * FROM proxy_orphans')).toHaveLength(1);
    cf.state.failAll = false;
    await px.proxyTick(NOW);
    expect(cf.hostnames.size).toBe(0);
    expect(await db.all('SELECT * FROM proxy_orphans')).toHaveLength(0);
  });
});

describe('keeping it working', () => {
  async function active(given?: Site) {
    const site = given ?? (await newSite());
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({ dns: fakeDns({ [host]: { cname: TARGET } }), probe: async () => true, now: () => NOW });
    const d = await px.setDomain(site, 'data');
    expect(d.status).toBe('active');
    return { site, host, d };
  }

  test('one bad check does not break a working domain, three do', async () => {
    const { d } = await active();
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => true, now: () => NOW + DAY });
    let next = await px.checkDomain(d);
    expect(next.status).toBe('active');
    next = await px.checkDomain(next);
    expect(next.status).toBe('active');
    next = await px.checkDomain(next);
    expect(next.status).toBe('dns');
    expect(next.detail).toContain('record is gone');
    expect(next.active_at).toBe(NOW);
  });

  test('a good check clears earlier bad ones', async () => {
    const { d, host } = await active();
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => true, now: () => NOW });
    const bad = await px.checkDomain(d);
    expect(bad.fails).toBe(1);
    px.setProxyDepsForTests({ dns: fakeDns({ [host]: { cname: TARGET } }), probe: async () => true, now: () => NOW });
    expect((await px.checkDomain(bad)).fails).toBe(0);
  });

  test('checks are frequent during setup and rare once working', () => {
    const base = { since: NOW, status: 'dns', fails: 0 } as px.ProxyDomain;
    expect(px.checkEvery(base, NOW + 5 * MIN)).toBe(MIN);
    expect(px.checkEvery(base, NOW + 2 * 60 * MIN)).toBe(10 * MIN);
    expect(px.checkEvery(base, NOW + 5 * DAY)).toBe(60 * MIN);
    expect(px.checkEvery({ ...base, status: 'active' }, NOW)).toBe(DAY);
    expect(px.checkEvery({ ...base, status: 'active', fails: 1 }, NOW)).toBe(10 * MIN);
  });

  test('unfinished setups go after 7 days, broken ones after 30', () => {
    const base = { provider: 'dns', status: 'dns', created_at: NOW, since: NOW, active_at: 0 } as px.ProxyDomain;
    expect(px.isAbandoned(base, NOW + 6 * DAY)).toBe(false);
    expect(px.isAbandoned(base, NOW + 8 * DAY)).toBe(true);
    const broken = { ...base, active_at: NOW };
    expect(px.isAbandoned(broken, NOW + 8 * DAY)).toBe(false);
    expect(px.isAbandoned(broken, NOW + 31 * DAY)).toBe(true);
    expect(px.isAbandoned({ ...base, status: 'active' }, NOW + 400 * DAY)).toBe(false);
    expect(px.isAbandoned({ ...base, provider: 'demo' }, NOW + 400 * DAY)).toBe(false);
  });

  test('the loop checks what is due and removes what was abandoned', async () => {
    const { site } = await active();
    const fresh = await newSite();
    await px.setDomain(fresh, 'data');
    const old = await newSite();
    await px.setDomain(old, 'data');
    await db.run(
      'UPDATE proxy_domains SET created_at = ?, since = ?, checked_at = ? WHERE site_id = ?',
      NOW - 8 * DAY,
      NOW - 8 * DAY,
      NOW - 8 * DAY,
      old.id,
    );
    const checked = await px.proxyTick(NOW + 2 * MIN);
    expect(checked).toBe(1);
    expect(await px.proxyForSite(old.id)).toBeNull();
    expect((await px.proxyForSite(site.id))?.checked_at).toBe(NOW);
    expect(await px.proxyForSite(fresh.id)).not.toBeNull();
  });
});

describe("serving on the customer's name", () => {
  const app = createApp({ trackerJs: '/*tracker*/', widgetJs: '', viewJs: '' });
  const req = (host: string, path: string, init: RequestInit = {}) =>
    app.fetch(
      new Request(`http://${host}${path}`, { ...init, headers: { host, ...(init.headers as Record<string, string>) } }),
    );

  async function setup() {
    const site = await newSite();
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({
      dns: fakeDns({ [host]: { cname: TARGET } }),
      probe: async () => true,
      now: () => Date.now(),
    });
    const d = await px.setDomain(site, 'data');
    return { site, host, d };
  }

  test('the tracker and the health check are there, with the same script', async () => {
    const { host, d } = await setup();
    const js = await req(host, `/${d.token}/s.js`);
    expect(js.status).toBe(200);
    expect(await js.text()).toBe('/*tracker*/');
    expect(js.headers.get('content-type')).toContain('javascript');
    const ok = await req(host, `/${d.token}/ok`);
    expect(await ok.text()).toBe(d.token);
  });

  test('nothing else of the app is reachable, and no cookies', async () => {
    const { host, d } = await setup();
    for (const path of [
      '/api/health',
      '/api/sites',
      '/api/auth/me',
      '/mcp',
      '/js/rt.js',
      '/l/abc',
      '/share/x',
      '/assets/a.js',
      '/other/s.js',
      `/${d.token}/other`,
      '/oauth/authorize',
      '/.well-known/oauth-authorization-server',
    ]) {
      const r = await req(host, path);
      expect(r.status).toBe(404);
      expect(r.headers.get('set-cookie')).toBeNull();
    }
    const home = await req(host, '/');
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('statistics');
    expect(home.headers.get('x-robots-tag')).toBe('noindex');
    expect(await (await req(host, '/robots.txt')).text()).toContain('Disallow: /');
    expect(home.headers.get('strict-transport-security')).toBeNull();
  });

  test('hits for this site count; hits for another site through this name are dropped', async () => {
    const { host, d, site } = await setup();
    const other = await newSite();
    const send = (domain: string) =>
      req(host, `/${d.token}/e`, {
        method: 'POST',
        body: JSON.stringify({ t: 'pageview', s: domain, u: `https://${domain}/pricing`, r: '' }),
        headers: {
          'content-type': 'text/plain',
          origin: `https://${domain}`,
          'x-forwarded-for': '203.0.113.9',
          'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        },
      });
    const before = eventBuffer.size;
    expect((await send(other.domain)).status).toBe(202);
    expect(eventBuffer.size).toBe(before);
    expect((await send(site.domain)).status).toBe(202);
    expect(eventBuffer.size).toBe(before + 1);
    expect((await px.proxyView(site)).domain!.hits_today).toBe(1);
    const pre = await req(host, `/${d.token}/e`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('unknown names and our own address keep working as usual', async () => {
    const r = await req('localhost:3300', '/api/health');
    expect([200, 503]).toContain(r.status);
    const unknown = await req('nobody.example.org', '/js/rt.js');
    expect(unknown.status).toBe(200);
    expect(await unknown.text()).toBe('/*tracker*/');
  });

  test('the tag switches to the own domain only once it works, and the page check recognises it', async () => {
    const site = await newSite();
    const host = `data.${site.domain}`;
    px.setProxyDepsForTests({ dns: fakeDns({}), probe: async () => false });
    const d = await px.setDomain(site, 'data');
    expect(await snippet(site)).toContain('/tape.js');
    px.setProxyDepsForTests({ dns: fakeDns({ [host]: { cname: TARGET } }), probe: async () => true });
    await px.checkDomain(d);
    const tag = await snippet(site);
    expect(tag).toContain(`https://${host}/${d.token}/s.js`);
    expect(tag).toContain(`data-api="https://${host}/${d.token}/e"`);
    expect(tag).toContain(`data-site="${site.domain}"`);
    expect(tag).not.toMatch(/rt\.js|tape\.js/);
    expect(await snippet(site, true)).toContain('data-attribution="true"');
  });

  test('deleting a site gives the name back', async () => {
    const { site, host } = await setup();
    const { purgeSiteData } = await import('../sites/purge');
    await deleteSite(site.id);
    await purgeSiteData(site.id).catch(() => {});
    expect(await px.proxyForHost(host)).toBeNull();
  });
});
