import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db, deleteSite, getSite, type Site } from '../db/app';
import type { OutsideRow } from '../db/clickhouse';
import { listDeploys, recordDeployOnce } from '../grow/deploys';
import { removeServerKey, serverKey, setServerKey } from '../ops/keys';
import { integrationFor, integrationHidden } from '../revenue/integrations';
import { purgeAppData } from '../sites/purge';
import { connections } from './connect';
import { githubManifest, signedByGithub } from './github';
import { setPosthogHosts } from './posthog';
import { matchProject, offersFrom } from './posthog-signin';
import { accessFor, signinNet } from './signin';
import { NEW_ACCOUNTS, SUPABASE_APP, lastDays, readSupabase } from './supabase';

/**
 * Signing in at PostHog, Supabase and GitHub, against stand-ins as strict as the real ones: a code works
 * once, only at the address it was asked for, and only with the word whose print was sent first (PKCE); a
 * lasting key works once. What a stand-in can't prove is the company's own half: until a real sign-in has
 * worked, customers don't see the button.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const json = (status: number, body: unknown) => Response.json(body, { status });
const id = () => randomBytes(9).toString('base64url');

/** One company's sign-in server. */
class Door {
  codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  access = new Set<string>();
  refresh = new Set<string>();
  givenBack: string[] = [];
  life = 3600;
  constructor(
    readonly prefix: string,
    readonly secret: string | null,
    readonly redirects: () => string[],
    readonly secretIn: 'basic' | 'form' | 'none',
  ) {}
  /** the owner says yes on the company's page: the address it sends their browser back to */
  yes(address: string): URL {
    const u = new URL(address);
    const q = u.searchParams;
    if (
      q.get('response_type') !== 'code' ||
      q.get('code_challenge_method') !== 'S256' ||
      !q.get('code_challenge') ||
      !q.get('state')
    )
      throw new Error(`the company refuses this address: ${address}`);
    if (!this.redirects().includes(q.get('redirect_uri')!)) throw new Error('redirect_uri is not registered');
    const code = id();
    this.codes.set(code, {
      challenge: q.get('code_challenge')!,
      redirect: q.get('redirect_uri')!,
      client: q.get('client_id')!,
    });
    return new URL(`${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state')!)}`);
  }
  give() {
    const access = `${this.prefix}${id()}`;
    const refresh = `r_${id()}`;
    this.access.add(access);
    this.refresh.add(refresh);
    return json(200, { access_token: access, refresh_token: refresh, expires_in: this.life, token_type: 'Bearer' });
  }
  token(req: Request, body: URLSearchParams) {
    const basic = Buffer.from((req.headers.get('authorization') ?? '').replace('Basic ', ''), 'base64').toString();
    if (this.secretIn === 'basic' && !basic.endsWith(`:${this.secret}`)) return json(401, { error: 'invalid_client' });
    if (this.secretIn === 'form' && body.get('client_secret') !== this.secret)
      return json(401, { error: 'invalid_client' });
    if (this.secretIn === 'none' && (body.get('client_secret') || basic))
      return json(400, { error: 'invalid_request' });
    if (body.get('grant_type') === 'refresh_token') {
      if (!this.refresh.delete(body.get('refresh_token') ?? '')) return json(400, { error: 'invalid_grant' });
      return this.give();
    }
    const c = this.codes.get(body.get('code') ?? '');
    this.codes.delete(body.get('code') ?? '');
    const print = createHash('sha256')
      .update(body.get('code_verifier') ?? '')
      .digest('base64url');
    if (!c || c.redirect !== body.get('redirect_uri') || c.challenge !== print)
      return json(400, { error: 'invalid_grant' });
    return this.give();
  }
}

const had = config.appUrl;
const HOME = 'https://app.standin.test';
const ph = new Door('pha_', null, () => [`${HOME}/api/auth/apps/posthog/back`], 'none');
const sb = new Door('sbp_', 'supabase-secret-supabase-secret', () => [`${HOME}/api/auth/apps/supabase/back`], 'basic');
const gh = new Door('ghu_', 'github-secret-github-secret', () => [`${HOME}/api/auth/apps/github/back`], 'form');
const SB_ID = '11111111-2222-4333-8444-555555555555';

/** What the stand-in companies hold. */
const world = {
  region: 'eu' as 'us' | 'eu',
  onlyTeams: [] as number[],
  phProjects: [] as Array<{ id: number; name: string; app_urls: string[] }>,
  events: ['$pageview', 'page scrolled', 'signed_up', 'invoice paid', '$autocapture', 'signed_up'],
  hooks: [] as Array<{ id: string; body: Record<string, unknown>; deleted: boolean }>,
  sbProjects: [] as Array<{ ref: string; name: string; status: string; site_url: string }>,
  accounts: null as PGlite | null,
  asked: [] as string[],
  installations: [] as Array<{
    id: number;
    repos: Array<{ id: number; full_name: string; homepage: string | null; pushed_at: string }>;
  }>,
};

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    const raw = await req.text();
    const form = new URLSearchParams(raw);
    const bearer = (req.headers.get('authorization') ?? '').replace('Bearer ', '');
    const [, who, ...rest] = u.pathname.split('/');
    const path = `/${rest.join('/')}`;
    world.asked.push(`${who} ${req.method} ${path}`);
    // PostHog: one sign-in address, and two clouds that each know only their own people.
    if (who === 'oauth.posthog.com') {
      if (path === '/oauth/token/') return ph.token(req, form);
      if (path === '/oauth/revoke/') return (ph.givenBack.push(form.get('token')!), json(200, {}));
    }
    if (who === 'us' || who === 'eu') {
      const known = ph.access.has(bearer) && who === world.region;
      if (path === '/oauth/introspect/')
        return known
          ? json(200, { active: true, scoped_teams: world.onlyTeams, current_team_id: world.phProjects[0]?.id })
          : json(401, {});
      if (!known) return json(401, { detail: 'Invalid access token.' });
      if (path === '/api/projects/')
        return world.onlyTeams.length
          ? json(403, { detail: 'only project-based' })
          : json(200, { results: world.phProjects.map(({ id: n, name }) => ({ id: n, name })) });
      const m = /^\/api\/projects\/(\d+)\/(.*)$/.exec(path);
      const p =
        m &&
        world.phProjects.find(
          (x) => x.id === Number(m[1]) && (!world.onlyTeams.length || world.onlyTeams.includes(x.id)),
        );
      if (!p) return json(404, {});
      if (m![2] === '') return json(200, p);
      if (m![2] === 'event_definitions/') return json(200, { results: world.events.map((name) => ({ name })) });
      if (m![2] === 'hog_functions/' && req.method === 'POST') {
        world.hooks.push({ id: `hf_${world.hooks.length + 1}`, body: JSON.parse(raw), deleted: false });
        return json(201, { id: world.hooks.at(-1)!.id });
      }
      const h = world.hooks.find((x) => m![2] === `hog_functions/${x.id}/`);
      if (h && req.method === 'PATCH') return ((h.deleted = JSON.parse(raw).deleted), json(200, {}));
    }
    if (who === 'api.supabase.com') {
      if (path === '/v1/oauth/token') return sb.token(req, form);
      if (path === '/v1/oauth/revoke') return (sb.givenBack.push(JSON.parse(raw).refresh_token), json(200, {}));
      if (!sb.access.has(bearer)) return json(401, {});
      if (path === '/v1/projects')
        return json(
          200,
          world.sbProjects.map(({ site_url: _, ...p }) => p),
        );
      const m = /^\/v1\/projects\/([^/]+)\/(.+)$/.exec(path);
      const p = world.sbProjects.find((x) => x.ref === m?.[1]);
      if (!p) return json(404, {});
      if (m![2] === 'config/auth') return json(200, { site_url: p.site_url });
      if (m![2] === 'database/query/read-only') {
        const { query, parameters } = JSON.parse(raw) as { query: string; parameters: unknown[] };
        return json(201, (await world.accounts!.query(query, parameters)).rows);
      }
    }
    if (who === 'github.com' && path === '/login/oauth/access_token') {
      // GitHub says "no" with a 200.
      const r = gh.token(req, form);
      return r.status === 400 ? json(200, { error: 'bad_verification_code' }) : r;
    }
    if (who === 'api.github.com') {
      if (path === '/app-manifests/a-code-from-github/conversions')
        return json(201, {
          slug: 'ranktape',
          client_id: 'Iv23standin',
          client_secret: gh.secret,
          webhook_secret: HOOK,
          pem: 'PRIVATE KEY WE MUST NOT KEEP',
        });
      if (path === '/applications/Iv23standin/token' && req.method === 'DELETE')
        return (gh.givenBack.push(JSON.parse(raw).access_token), new Response(null, { status: 204 }));
      if (!gh.access.has(bearer)) return json(401, {});
      if (path === '/user/installations')
        return json(200, { installations: world.installations.map((i) => ({ id: i.id })) });
      const m = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
      const i = world.installations.find((x) => x.id === Number(m?.[1]));
      if (i) return json(200, { repositories: i.repos });
    }
    return json(404, { path: u.pathname });
  },
});
const HOOK = 'github-webhook-secret-0123456789';
const real = signinNet.fetch;

beforeAll(async () => {
  (config as { appUrl: string }).appUrl = HOME;
  signinNet.fetch = (input, init) =>
    input.startsWith('http://localhost')
      ? fetch(input, init)
      : fetch(input.replace('https://', `http://localhost:${server.port}/`), init);
  setPosthogHosts({ us: `http://localhost:${server.port}/us`, eu: `http://localhost:${server.port}/eu` });
  await setServerKey('proved', 'posthog,supabase,github');
  await setServerKey('supabase_id', SB_ID);
  await setServerKey('supabase_secret', sb.secret!);
  for (const [k, v] of Object.entries({
    github_slug: 'ranktape',
    github_id: 'Iv23standin',
    github_secret: gh.secret!,
    github_hook: HOOK,
  }))
    await setServerKey(k as 'github_slug', v);
});
afterAll(async () => {
  (config as { appUrl: string }).appUrl = had;
  signinNet.fetch = real;
  setPosthogHosts(null);
  for (const k of [
    'proved',
    'supabase_id',
    'supabase_secret',
    'github_slug',
    'github_id',
    'github_secret',
    'github_hook',
  ] as const)
    await removeServerKey(k);
  server.stop(true);
  await world.accounts?.close();
});
beforeEach(() => {
  Object.assign(world, { region: 'eu', onlyTeams: [], asked: [], hooks: [], installations: [] });
  for (const d of [ph, sb, gh]) d.life = 3600;
});

const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await work();
  } finally {
    console.error = was;
  }
};

async function workspace(tag: string) {
  const owner = await createUser({ email: `si-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `si-${tag}-${stamp}.com`, teamId: team.id, timezone: 'Asia/Kolkata' });
  return { owner, team, site, cookie: `rt_s=${await createSession(owner.id)}` };
}
const call = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      Cookie: cookie,
      Origin: config.appOrigin,
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.77',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const press = async (cookie: string, site: Site, what: string): Promise<string> => {
  const r = await call(cookie, 'POST', `/api/sites/${site.id}/connect/${what}`);
  expect(r.status).toBe(200);
  return ((await r.json()) as { url: string }).url;
};
/** The browser follows the company's way back to us. Answers where we send it next. */
const comeBack = async (cookie: string, to: URL): Promise<string> =>
  (await app.request(`${to.pathname}${to.search}`, { headers: { Cookie: cookie } })).headers.get('location') ?? '';
const tile = async (site: Site, what: string, runsServer = false) =>
  (await quietly(() => connections(site, runsServer))).platforms.find((p) => p.id === what)!;

describe('PostHog in one press', () => {
  test('sign in, tap the events, done: the project is found by the site, and nothing is typed', async () => {
    const w = await workspace('ph');
    world.phProjects = [
      { id: 71, name: 'Another product', app_urls: ['https://other.example'] },
      { id: 72, name: 'This one', app_urls: [`https://www.${w.site.domain}`, 'http://localhost:3000'] },
    ];
    const url = await press(w.cookie, w.site, 'posthog');
    const q = new URL(url).searchParams;
    expect(new URL(url).origin + new URL(url).pathname).toBe('https://oauth.posthog.com/oauth/authorize/');
    expect(q.get('client_id')).toBe(`${HOME}/oauth/ranktape.json`);
    expect(q.get('scope')).toBe('project:read event_definition:read hog_function:write');
    expect(await comeBack(w.cookie, ph.yes(url))).toContain('connected=posthog');

    const t = await tile(w.site, 'posthog');
    expect([t.state, t.pick, t.property]).toEqual(['choose', 'some', 'This one']);
    // A sign-up and a payment first and ticked; PostHog's own $ events are not offered.
    expect(t.choices).toEqual([
      { id: 'signed_up', name: 'signed_up', on: true },
      { id: 'invoice paid', name: 'invoice paid', on: true },
      { id: 'page scrolled', name: 'page scrolled', on: false },
    ]);
    // An event PostHog didn't list is refused.
    expect(
      (
        await call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/posthog/property`, {
          properties: ['something else'],
        })
      ).status,
    ).toBe(400);
    const r = await quietly(async () =>
      call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/posthog/property`, {
        properties: ['signed_up', 'invoice paid'],
      }),
    );
    expect(r.status).toBe(200);
    expect(world.hooks).toHaveLength(1);
    expect((world.hooks[0]!.body.filters as { events: Array<{ id: string }> }).events.map((e) => e.id)).toEqual([
      'signed_up',
      'invoice paid',
    ]);
    expect((await tile(w.site, 'posthog')).state).toBe('live');
    expect(getSite(w.site.id)!.settings.posthog).toBe(true);

    // The key is sealed: no screen carries it. Disconnect takes our webhook out of their PostHog and gives
    // the key back.
    const grant = JSON.parse(
      (await integrationHidden((await integrationFor(w.site.id, 'posthog'))!.id, 'grantEnc'))!,
    ) as { access: string; refresh: string };
    expect(
      await (await quietly(async () => call(w.cookie, 'GET', `/api/sites/${w.site.id}/connect`))).text(),
    ).not.toContain(grant.access);
    expect(
      (await quietly(async () => call(w.cookie, 'DELETE', `/api/sites/${w.site.id}/connect/posthog`))).status,
    ).toBe(200);
    expect(world.hooks[0]!.deleted).toBe(true);
    expect(ph.givenBack).toContain(grant.refresh);
    expect(await integrationFor(w.site.id, 'posthog')).toBeNull();
  });

  test('allowed for one project only, on the US cloud: that project is read without listing the others', async () => {
    const w = await workspace('ph1');
    Object.assign(world, {
      region: 'us',
      onlyTeams: [9],
      phProjects: [
        { id: 8, name: 'Hidden', app_urls: [] },
        { id: 9, name: 'Allowed', app_urls: [] },
      ],
    });
    await comeBack(w.cookie, ph.yes(await press(w.cookie, w.site, 'posthog')));
    expect((await tile(w.site, 'posthog')).property).toBe('Allowed');
    expect(world.asked).not.toContain('us GET /api/projects/');
  });

  test('two projects and none is this site: the owner picks the project, then the events', async () => {
    const w = await workspace('ph2');
    world.phProjects = [
      { id: 1, name: 'One', app_urls: [] },
      { id: 2, name: 'Two', app_urls: [] },
    ];
    await comeBack(w.cookie, ph.yes(await press(w.cookie, w.site, 'posthog')));
    expect(await tile(w.site, 'posthog')).toMatchObject({
      state: 'choose',
      pick: 'one',
      choices: [
        { id: '1', name: 'One' },
        { id: '2', name: 'Two' },
      ],
    });
    await quietly(async () =>
      call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/posthog/property`, { property: '2' }),
    );
    expect(await tile(w.site, 'posthog')).toMatchObject({ state: 'choose', pick: 'some', property: 'Two' });
  });

  test('a deleted website takes our webhook out of their PostHog too', async () => {
    const w = await workspace('phgone');
    world.phProjects = [{ id: 5, name: 'Only', app_urls: [] }];
    await comeBack(w.cookie, ph.yes(await press(w.cookie, w.site, 'posthog')));
    await quietly(async () =>
      call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/posthog/property`, { properties: ['signed_up'] }),
    );
    expect(world.hooks[0]!.deleted).toBe(false);
    await deleteSite(w.site.id);
    await quietly(() => purgeAppData(w.site.id));
    expect(world.hooks[0]!.deleted).toBe(true);
  });

  test('which project is this site', () => {
    const p = (n: string, ...hosts: string[]) => ({ id: n, name: n, hosts });
    expect(matchProject('shop.com', [p('a', 'shop.com'), p('b', 'other.com')])?.id).toBe('a');
    expect(matchProject('www.shop.com', [p('a', 'app.shop.com'), p('b', 'other.com')])?.id).toBe('a');
    expect(matchProject('shop.com', [p('a', 'shop.com'), p('b', 'app.shop.com')])).toBeNull();
    expect(matchProject('shop.com', [p('a', 'notshop.com'), p('b', 'shop.com.evil.com')])).toBeNull();
    expect(matchProject('blog.shop.com', [p('a', '*.shop.com'), p('b', 'other.com')])?.id).toBe('a');
    expect(offersFrom([])).toEqual([]);
  });

  test('the page PostHog reads about us: its own address as our name, our one way back, three permissions, no secret', async () => {
    const r = await app.request('/oauth/ranktape.json');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('application/json');
    const text = await r.text();
    expect(text.length).toBeLessThan(5000);
    const d = JSON.parse(text) as Record<string, unknown>;
    expect(d).toMatchObject({
      client_id: `${HOME}/oauth/ranktape.json`,
      client_name: 'RankTape',
      redirect_uris: [`${HOME}/api/auth/apps/posthog/back`],
      token_endpoint_auth_method: 'none',
      'com.posthog': { scopes: ['project:read', 'event_definition:read', 'hog_function:write'] },
    });
    expect(text).not.toMatch(/secret"/);
  });
});

describe('Supabase in one press', () => {
  const NOW = Date.now();
  beforeAll(async () => {
    // Their database, as Supabase keeps accounts: the real query runs on a real Postgres.
    world.accounts = await PGlite.create();
    await world.accounts.exec(
      'create schema auth; create table auth.users (id serial, email text, created_at timestamptz, is_anonymous boolean)',
    );
    const [today, , twoAgo] = lastDays('Asia/Kolkata', 3, NOW);
    for (const [email, at, anon] of [
      ['a@secret.example', `${today} 00:05:00+05:30`, false],
      ['b@secret.example', `${today} 00:10:00+05:30`, null],
      ['guest', `${today} 00:06:00+05:30`, true],
      ['c@secret.example', `${twoAgo} 23:59:00+05:30`, false],
      ['old@secret.example', '2020-01-01 00:00:00+00', false],
    ] as const)
      await world.accounts.query('insert into auth.users (email, created_at, is_anonymous) values ($1, $2, $3)', [
        email,
        at,
        anon,
      ]);
  });
  const ref = (n: string) => `abcdefghij${n}`;
  /**
   * The read that starts by itself after connecting has asked its question (so it won't renew a key behind a
   * test).
   */
  const firstRead = async () => {
    for (let n = 0; n < 100 && !world.asked.some((a) => a.endsWith('/database/query/read-only')); n++)
      await Bun.sleep(20);
  };

  test("sign in: the project that signs people in to this site is found, asleep ones aren't offered, and only days and counts come back", async () => {
    const w = await workspace('sb');
    world.sbProjects = [
      { ref: ref('one'), name: 'side project', status: 'ACTIVE_HEALTHY', site_url: 'https://other.example' },
      { ref: ref('two'), name: 'the shop', status: 'ACTIVE_HEALTHY', site_url: `https://www.${w.site.domain}/welcome` },
      { ref: ref('zzz'), name: 'asleep', status: 'INACTIVE', site_url: `https://${w.site.domain}` },
    ];
    const url = await press(w.cookie, w.site, 'supabase');
    expect(url).toStartWith('https://api.supabase.com/v1/oauth/authorize?');
    expect(await quietly(() => comeBack(w.cookie, sb.yes(url)))).toContain('connected=supabase');
    expect((await integrationFor(w.site.id, 'supabase'))!.config).toMatchObject({
      property: ref('two'),
      propertyName: 'the shop',
    });

    const kept: OutsideRow[] = [];
    const total = await readSupabase(
      w.site,
      NOW,
      (async (_t: string, rows: OutsideRow[]) => void kept.push(...rows)) as never,
    );
    // The guest doesn't count, the one from 2020 is out of range, and midnight is India's, the site's own.
    expect(total).toBe(3);
    const days = lastDays('Asia/Kolkata', 3, NOW);
    expect(days.map((d) => kept.filter((r) => r.date === d).at(-1)!.visits)).toEqual([2, 0, 1]);
    expect(JSON.stringify(kept)).not.toContain('secret.example');
    expect(kept.every((r) => r.site_id === w.site.id && r.provider === 'supabase' && r.dim === '')).toBe(true);
    // The next read asks for the last three days only, and writes a day that fell back to 0.
    const next: OutsideRow[] = [];
    await readSupabase(w.site, NOW, (async (_t: string, rows: OutsideRow[]) => void next.push(...rows)) as never);
    expect(next.map((r) => r.date)).toEqual(days);

    await quietly(async () => call(w.cookie, 'DELETE', `/api/sites/${w.site.id}/connect/supabase`));
    expect(sb.givenBack).toHaveLength(1);
    expect(await integrationFor(w.site.id, 'supabase')).toBeNull();
  });

  test('the query names no person: only days and a count leave their database', () => {
    expect(NEW_ACCOUNTS).not.toMatch(/email|phone|\bid\b|\*(?!\))|meta/i);
    expect(NEW_ACCOUNTS).toMatch(/^select /);
  });

  test('a key about to end is renewed once, however many ask at the same moment, and the new one is kept', async () => {
    const w = await workspace('renew');
    world.sbProjects = [{ ref: ref('one'), name: 'p', status: 'ACTIVE_HEALTHY', site_url: '' }];
    sb.life = 60;
    await quietly(async () => comeBack(w.cookie, sb.yes(await press(w.cookie, w.site, 'supabase'))));
    await firstRead();
    sb.life = 3600;
    world.asked = [];
    const got = await Promise.all(Array.from({ length: 5 }, () => accessFor(SUPABASE_APP, w.site.id)));
    expect(new Set(got).size).toBe(1);
    expect(world.asked.filter((a) => a.endsWith('/v1/oauth/token')).length).toBeLessThanOrEqual(1);
    expect(await accessFor(SUPABASE_APP, w.site.id)).toBe(got[0]!);
  });

  test('taken back on Supabase: the tile says to connect again, and nothing pretends to be counting', async () => {
    const w = await workspace('taken');
    world.sbProjects = [{ ref: ref('one'), name: 'p', status: 'ACTIVE_HEALTHY', site_url: '' }];
    await quietly(async () => comeBack(w.cookie, sb.yes(await press(w.cookie, w.site, 'supabase'))));
    await firstRead();
    sb.refresh.clear();
    await expect(accessFor(SUPABASE_APP, w.site.id, Date.now() + 2 * 3_600_000, 1)).rejects.toThrow('no longer knows');
    expect(await tile(w.site, 'supabase')).toMatchObject({
      state: 'error',
      error: 'Supabase signed us out. Connect it again.',
    });
  });
});

describe('GitHub in one press', () => {
  const deployed = (over: Record<string, unknown> = {}, n = 501) => ({
    action: 'created',
    installation: { id: 31 },
    repository: { id: 900 },
    deployment: {
      id: n,
      sha: 'a'.repeat(40),
      environment: 'Production',
      production_environment: false,
      description: 'Faster checkout',
    },
    deployment_status: {
      state: 'success',
      environment_url: 'https://shop.example',
      created_at: new Date().toISOString(),
    },
    ...over,
  });
  const tell = (body: unknown, event = 'deployment_status', secret = HOOK) => {
    const raw = JSON.stringify(body);
    return app.request('/api/github/webhook', {
      method: 'POST',
      body: raw,
      headers: {
        'x-github-event': event,
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
      },
    });
  };

  test("the first time, GitHub asks which repositories; then the site's own is found, and no key of theirs is kept", async () => {
    const w = await workspace('gh');
    const first = await comeBack(w.cookie, gh.yes(await press(w.cookie, w.site, 'github')));
    expect(first).toStartWith('https://github.com/apps/ranktape/installations/new?state=');
    // They choose two repositories there; GitHub sends them back, and we ask who they are again.
    world.installations = [
      {
        id: 31,
        repos: [
          { id: 901, full_name: 'me/blog', homepage: 'https://blog.example', pushed_at: '2026-12-20' },
          { id: 900, full_name: 'me/shop', homepage: `https://${w.site.domain}`, pushed_at: '2026-01-01' },
        ],
      },
    ];
    const again = await comeBack(
      w.cookie,
      new URL(
        `${HOME}/api/auth/apps/github/back?code=x&installation_id=31&setup_action=install&state=${new URL(first).searchParams.get('state')}`,
      ),
    );
    expect(again).toStartWith('https://github.com/login/oauth/authorize?');
    expect(await comeBack(w.cookie, gh.yes(again))).toContain('connected=github');
    expect(await tile(w.site, 'github')).toMatchObject({ state: 'live', property: 'me/shop' });
    const i = (await integrationFor(w.site.id, 'github'))!;
    expect(i.has_secret).toBe(false);
    expect(await integrationHidden(i.id, 'grantEnc')).toBeNull();
    // Both sign-ins (before and after choosing) were handed back.
    expect(gh.givenBack).toHaveLength(2);

    // A release goes live: one release, with its commit, however often GitHub tells it.
    expect(await (await tell(deployed())).json()).toEqual({ ok: true, saved: 1 });
    expect(await (await tell(deployed())).json()).toEqual({ ok: true, saved: 0 });
    expect(await listDeploys(w.site.id)).toMatchObject([
      { source: 'github', sha: 'a'.repeat(40), message: 'Faster checkout', url: 'https://shop.example' },
    ]);
    // A preview, a release still building, somebody else's repository, a wrong secret: nothing.
    expect(
      (await (await tell(deployed({ deployment: { id: 502, sha: 'b'.repeat(40), environment: 'Preview' } }))).json())
        .saved,
    ).toBe(0);
    expect((await (await tell(deployed({ deployment_status: { state: 'in_progress' } }, 503))).json()).saved).toBe(0);
    expect((await (await tell(deployed({ installation: { id: 32 } }, 504))).json()).saved).toBe(0);
    expect((await tell(deployed({}, 505), 'deployment_status', 'another secret')).status).toBe(403);
    // Vercel told us about the same commit: still one release. A new commit is a new one.
    expect(
      await recordDeployOnce(w.site.id, { source: 'vercel', sha: 'a'.repeat(40), ref: 'vercel:dpl_1' }, Date.now()),
    ).toBeNull();
    expect(
      await recordDeployOnce(w.site.id, { source: 'vercel', sha: 'c'.repeat(40), ref: 'vercel:dpl_2' }, Date.now()),
    ).not.toBeNull();

    // The app removed on GitHub: the tile says so, and its messages stop counting.
    await tell({ action: 'deleted', installation: { id: 31 } }, 'installation');
    expect((await tile(w.site, 'github')).state).toBe('error');
    expect((await (await tell(deployed({}, 506))).json()).saved).toBe(0);
  });

  test('a repository taken away stops that site only', async () => {
    const w = await workspace('ghrepo');
    world.installations = [
      {
        id: 77,
        repos: [
          { id: 5, full_name: 'me/a', homepage: null, pushed_at: '2026-01-01' },
          { id: 6, full_name: 'me/b', homepage: null, pushed_at: '2026-01-02' },
        ],
      },
    ];
    await comeBack(w.cookie, gh.yes(await press(w.cookie, w.site, 'github')));
    // None says it is this site: the owner picks, the one worked on last first.
    expect(await tile(w.site, 'github')).toMatchObject({
      state: 'choose',
      choices: [
        { id: '77:6', name: 'me/b' },
        { id: '77:5', name: 'me/a' },
      ],
    });
    expect(
      (await call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/github/property`, { property: '77:999' })).status,
    ).toBe(400);
    await quietly(async () =>
      call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/github/property`, { property: '77:5' }),
    );
    await tell(
      { action: 'removed', installation: { id: 77 }, repositories_removed: [{ id: 6 }] },
      'installation_repositories',
    );
    expect((await tile(w.site, 'github')).state).toBe('live');
    await tell(
      { action: 'removed', installation: { id: 77 }, repositories_removed: [{ id: 5 }] },
      'installation_repositories',
    );
    expect((await tile(w.site, 'github')).state).toBe('error');
  });

  test("our app on GitHub sees deployments and nothing else, and GitHub's own example of a signature checks out", () => {
    expect(githubManifest().default_permissions).toEqual({ deployments: 'read', metadata: 'read' });
    expect(githubManifest().default_events).toEqual(['deployment_status']);
    // docs.github.com "Validating webhook deliveries", its test values.
    expect(
      signedByGithub(
        'Hello, World!',
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
        "It's a Secret to Everybody",
      ),
    ).toBe(true);
    expect(
      signedByGithub(
        'Hello, World?',
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
        "It's a Secret to Everybody",
      ),
    ).toBe(false);
    expect(signedByGithub('x', null, 's')).toBe(false);
  });
});

describe('only the person who pressed Connect can finish it', () => {
  test('a stranger, a teammate who may only look, a second use, and another company: all connect nothing', async () => {
    const w = await workspace('safe');
    const other = await workspace('other');
    world.sbProjects = [{ ref: 'abcdefghijone', name: 'p', status: 'ACTIVE_HEALTHY', site_url: '' }];
    expect(await comeBack(other.cookie, sb.yes(await press(w.cookie, w.site, 'supabase')))).toContain(
      'connect=app-forbidden',
    );
    expect(await comeBack('', sb.yes(await press(w.cookie, w.site, 'supabase')))).toContain('connect=app-forbidden');
    const viewer = await createUser({ email: `si-viewer-${stamp}@example.com`, password: 'a long test password' });
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      w.team.id,
      viewer.id,
      'viewer',
      Date.now(),
    );
    expect(
      (await call(`rt_s=${await createSession(viewer.id)}`, 'POST', `/api/sites/${w.site.id}/connect/supabase`)).status,
    ).toBe(403);
    // Even another admin of the same site can't finish what somebody else started: it isn't their sign-in
    // over there.
    const second = await createUser({ email: `si-admin-${stamp}@example.com`, password: 'a long test password' });
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      w.team.id,
      second.id,
      'admin',
      Date.now(),
    );
    expect(
      await comeBack(`rt_s=${await createSession(second.id)}`, sb.yes(await press(w.cookie, w.site, 'supabase'))),
    ).toContain('connect=app-forbidden');
    // One company's answer, sent to another company's way back.
    const mixed = sb.yes(await press(w.cookie, w.site, 'supabase'));
    mixed.pathname = '/api/auth/apps/posthog/back';
    expect(await comeBack(w.cookie, mixed)).toContain('connect=app-start');
    expect(await integrationFor(w.site.id, 'supabase')).toBeNull();
    // The same way back, twice.
    const once = sb.yes(await press(w.cookie, w.site, 'supabase'));
    expect(await quietly(() => comeBack(w.cookie, once))).toContain('connected=supabase');
    expect(await comeBack(w.cookie, once)).toContain('connect=app-start');
  });

  test("a code that didn't come from this Connect is refused by the company (PKCE), and the screen says to try again", async () => {
    const w = await workspace('pkce');
    const mine = sb.yes(await press(w.cookie, w.site, 'supabase'));
    const theirs = sb.yes(await press(w.cookie, w.site, 'supabase'));
    mine.searchParams.set('code', theirs.searchParams.get('code')!);
    expect(await quietly(() => comeBack(w.cookie, mine))).toContain('connect=app-failed');
    expect(await integrationFor(w.site.id, 'supabase')).toBeNull();
    // Pressed Cancel there.
    const no = sb.yes(await press(w.cookie, w.site, 'supabase'));
    no.searchParams.delete('code');
    expect(await comeBack(w.cookie, no)).toContain('connect=app-cancelled');
  });
});

describe('a button nobody has seen work is shown to nobody but the person who runs the server', () => {
  test('hidden and refused for customers, there for the owner of the server, and open to all after a real sign-in', async () => {
    const w = await workspace('proof');
    await setServerKey('proved', 'github');
    try {
      expect((await tile(w.site, 'supabase')).state).toBe('off');
      expect((await call(w.cookie, 'POST', `/api/sites/${w.site.id}/connect/supabase`)).status).toBe(409);
      expect(await tile(w.site, 'supabase', true)).toMatchObject({ state: 'ready', testing: true });
      const was = config.ownerEmails;
      (config as { ownerEmails: string[] }).ownerEmails = [w.owner.email];
      try {
        world.sbProjects = [{ ref: 'abcdefghijone', name: 'p', status: 'ACTIVE_HEALTHY', site_url: '' }];
        await quietly(async () => comeBack(w.cookie, sb.yes(await press(w.cookie, w.site, 'supabase'))));
      } finally {
        (config as { ownerEmails: string[] }).ownerEmails = was;
      }
      expect(serverKey('proved')).toBe('github,supabase');
      const customer = await workspace('customer');
      expect(await tile(customer.site, 'supabase')).toMatchObject({ state: 'ready', testing: false });
    } finally {
      await setServerKey('proved', 'posthog,supabase,github');
    }
  });

  test("the server's own set-up: only its owner, GitHub's private key is never kept, a wrong Supabase id is refused", async () => {
    const w = await workspace('setup');
    expect((await call(w.cookie, 'GET', '/api/owner/apps')).status).toBe(404);
    expect((await call(w.cookie, 'GET', '/api/auth/apps/github/make')).status).toBe(404);
    expect(
      (await call(w.cookie, 'PUT', '/api/owner/apps/supabase', { id: SB_ID, secret: 'x'.repeat(40) })).status,
    ).toBe(404);
    const was = config.ownerEmails;
    (config as { ownerEmails: string[] }).ownerEmails = [w.owner.email];
    try {
      for (const name of ['two words', '-a', 'a-', 'a--b', 'a/b', '../settings', '"><b>', 'a'.repeat(40)]) {
        expect(
          (await call(w.cookie, 'GET', `/api/auth/apps/github/make?company=${encodeURIComponent(name)}`)).status,
        ).toBe(400);
      }
      // Without a name it goes into the account somebody is signed in with at GitHub.
      expect(await (await call(w.cookie, 'GET', '/api/auth/apps/github/make?company=')).text()).toContain(
        'action="https://github.com/settings/apps/new?state=',
      );
      const page = await call(w.cookie, 'GET', '/api/auth/apps/github/make?company=ranktape');
      const html = await page.text();
      expect(page.headers.get('content-security-policy')).toContain('form-action https://github.com');
      const state = /action="https:\/\/github\.com\/organizations\/ranktape\/settings\/apps\/new\?state=([^"]+)"/.exec(
        html,
      )![1]!;
      expect(html).not.toContain('https://github.com/settings/apps/new');
      expect(
        JSON.parse(
          /name="manifest" value="([^"]+)"/
            .exec(html)![1]!
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&'),
        ),
      ).toEqual(githubManifest());
      await removeServerKey('github_id');
      expect(
        await comeBack(w.cookie, new URL(`${HOME}/api/auth/apps/github/made?code=a-code-from-github&state=${state}`)),
      ).toContain('connect=app-made');
      expect(serverKey('github_id')).toBe('Iv23standin');
      const rows = await db.all<{ name: string }>(
        "SELECT name FROM server_keys WHERE name LIKE 'github%' ORDER BY name",
      );
      expect(rows.map((r) => r.name)).toEqual(['github_hook', 'github_id', 'github_secret', 'github_slug']);
      // The state works once.
      expect(
        await comeBack(w.cookie, new URL(`${HOME}/api/auth/apps/github/made?code=a-code-from-github&state=${state}`)),
      ).toContain('connect=app-start');
      expect(
        (await call(w.cookie, 'PUT', '/api/owner/apps/supabase', { id: 'not-an-id', secret: 'x'.repeat(40) })).status,
      ).toBe(400);
    } finally {
      (config as { ownerEmails: string[] }).ownerEmails = was;
    }
  });
});
