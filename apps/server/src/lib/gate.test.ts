import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, type Site } from '../db/app';
import { COUNTED_THERE, gates } from './gate';
import { RateLimiter } from './ratelimit';

/**
 * The gate before every address (gate.ts): each one there is, asked by somebody who has used up their share,
 * says "wait". So an address made tomorrow has a limit, or is named in COUNTED_THERE with the limit it has
 * instead, or fails here.
 */

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const trust = config as unknown as { trustProxy: string };
const was = trust.trustProxy;
let cookie = '';
let key = '';
let site: Site;
let n = 0;
/** A network nobody called from yet. */
const network = () => `203.0.${113 + (++n >> 8)}.${n & 255}`;
/**
 * Used up, and nothing comes back for a minute: a slow computer that stops for a moment in between must not
 * change the answer.
 */
const used = (by: RateLimiter, who: string) => {
  const ahead = Date.now() + 60_000;
  while (by.take(who, 1, ahead));
};
let user = '';
let team = '';

beforeAll(async () => {
  trust.trustProxy = 'any';
  const u = await createUser({ email: `gate-${Date.now()}@example.com`, verified: true });
  user = u.id;
  team = (await createTeam('Gate', u.id)).id;
  site = await createSite({ domain: `gate-${Date.now()}.com`, teamId: team });
  cookie = `rt_s=${await createSession(u.id)}`;
  key = (await createApiKey(team, 'laptop', 'write', u.id)).key;
});
afterAll(() => void (trust.trustProxy = was));
beforeEach(() => {
  for (const by of Object.values(gates)) (by as unknown as { buckets: Map<string, unknown> }).buckets.clear();
});

type Who = 'owner' | 'key' | 'guest';
const ask = (method: string, path: string, ip: string, who: Who = 'guest') =>
  app.request(path, {
    method,
    headers: {
      'x-forwarded-for': ip,
      'content-type': 'application/json',
      ...(who === 'owner'
        ? { cookie, origin: config.appOrigin }
        : who === 'key'
          ? { authorization: `Bearer ${key}` }
          : {}),
    },
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
  });
/** Every address of the app, written out with a real website and workspace. */
const addresses = [
  ...new Set(
    app.routes
      .filter((r) => !r.path.includes('*') && r.method !== 'OPTIONS')
      .map((r) => `${r.method === 'ALL' ? 'GET' : r.method} ${r.path}`),
  ),
].map((a) => {
  const [method, path] = a.split(' ') as [string, string];
  return {
    name: a,
    method,
    path: () =>
      path
        .replace(/(\/api\/sites\/):[a-zA-Z_]+/, `$1${site.id}`)
        .replace(/(\/api\/teams\/):[a-zA-Z_]+/, `$1${team}`)
        .replace(/:[a-zA-Z_]+(\{[^}]*\})?\??/g, 'x1y2z3'),
  };
});
/**
 * Answered before anybody is asked who they are, so only the first gate stands before them; each is light, or
 * has a limit of its own too.
 */
const SOONER: Record<string, string> = {
  'GET /api/health': 'both databases are asked once a second at most, however many ask',
  'POST /api/screen-error': 'limits.screenError',
  'GET /api/proxy/allowed':
    'our own door asks whether a name is a customer’s before it makes a certificate; a look in memory',
  'GET /api/icon': 'limits.iconFetch, for what isn’t kept yet',
  'GET /api/view/:token': 'limits.viewData',
  'GET /api/lens/:token': 'limits.viewData',
  'POST /api/connect/woocommerce/keys': 'a limit by network of its own (revenue/woo-connect.ts)',
};
const elsewhere = (path: string) => COUNTED_THERE.some(([p]) => p.test(path));

describe('every address there is', () => {
  test('says "wait" to a network that used up its share, before anything is read', async () => {
    const ip = network();
    used(gates.network, ip);
    const open: string[] = [];
    for (const a of addresses) {
      const path = a.path();
      if (elsewhere(path)) continue;
      const res = await ask(a.method, path, ip);
      if (res.status !== 429 || Number(res.headers.get('retry-after')) < 1) open.push(`${res.status} ${a.name}`);
      // The next one finds the share used up too, however long this loop takes.
      used(gates.network, ip);
    }
    expect(open).toEqual([]);
    expect(addresses.length).toBeGreaterThan(300);
  });

  test('of the app says "wait" to a person, and to a key, that used up their own share, from whichever network', async () => {
    const open: string[] = [];
    for (const who of ['owner', 'key'] as const)
      for (const a of addresses.filter((x) => x.name.includes(' /api/') && !SOONER[x.name])) {
        const path = a.path();
        if (elsewhere(path)) continue;
        used(gates.caller, `u:${user}`);
        used(gates.caller, `t:${team}`);
        // Where nobody is asked who they are, it is the network that counts.
        const ip = network();
        used(gates.guest, ip);
        const res = await ask(a.method, path, ip, who);
        if (res.status !== 429) open.push(`${res.status} ${who} ${a.name}`);
      }
    expect(open).toEqual([]);
  });

  test('that is counted somewhere else says where', () => {
    for (const [path, by] of COUNTED_THERE) expect([String(path), by.length > 10]).toEqual([String(path), true]);
    // Nothing of a website's, a workspace's or an account's own is on that list.
    expect(
      addresses
        .filter((a) => elsewhere(a.path()) && /^\/api\/(sites|teams|auth|owner|keys)/.test(a.path()))
        .map((a) => a.name),
    ).toEqual([]);
  });
});

describe('whoever uses it as it is meant', () => {
  test('opens ten screens one after the other, and never waits', async () => {
    const ip = network();
    const seen = new Set<number>();
    for (let i = 0; i < 400; i++) seen.add((await ask('GET', `/api/sites/${site.id}/checklist`, ip, 'owner')).status);
    expect(seen.has(429)).toBe(false);
  });

  test('one person’s rush never makes another wait', async () => {
    const other = await createUser({ email: `gate-other-${Date.now()}@example.com`, verified: true });
    const theirs = `rt_s=${await createSession(other.id)}`;
    const ip = network();
    used(gates.caller, `u:${user}`);
    expect((await ask('GET', '/api/teams', ip, 'owner')).status).toBe(429);
    expect((await app.request('/api/teams', { headers: { cookie: theirs, 'x-forwarded-for': ip } })).status).toBe(200);
  });

  test('this computer itself is let by: nobody outside can be it', async () => {
    used(gates.network, '127.0.0.1');
    expect((await ask('GET', '/api/auth/me', '127.0.0.1')).status).toBe(200);
  });
});

describe('the wait it names', () => {
  test('is long enough, also for what counts as more than one', () => {
    const by = new RateLimiter(100, 10);
    used(by, 'x');
    expect([by.retryAfter('x'), by.retryAfter('x', 60), by.retryAfter('x', 500), by.retryAfter('nobody', 5)]).toEqual([
      1, 6, 10, 0,
    ]);
  });
});
