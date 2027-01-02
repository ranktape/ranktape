import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR ??= mkdtempSync(join(tmpdir(), 'rt-vercel-'));

const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { config } = await import('../config');
const { createSite, db } = await import('../db/app');
const { recordDeploy } = await import('../grow/deploys');
const { integrationFor, integrationSecret } = await import('../revenue/integrations');
const v = await import('./vercel');
const d = await import('./drain');
const bots = await import('../ingest/bots');
const { readerPattern } = await import('@ranktape/shared');

/**
 * Vercel, connected and kept: who may connect, which project, every release once, and nothing secret ever
 * shown. Vercel itself is a stand-in here, answering as its docs say it does. Nothing reaches the real
 * Vercel.
 */

const SECRET = 'test-vercel-client-secret-0123456789';
const INSTALL = 'icfg_PlantedInstall0123456789';
/** A token the stand-in hands out: no answer to a screen or an AI may carry it. */
const TOKEN = 'vca_PlantedAccessToken_9f8e7d6c5b4a';
const MY_TEAM = 'team_mine0123456789';
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const env = ['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG'] as const;
const had = Object.fromEntries(env.map((k) => [k, process.env[k]]));
const realFetch = v.vercelNet.fetch;

/** What the stand-in Vercel holds: the installation's own projects only, as Vercel shows them. */
const stand = {
  projects: [] as Array<{ id: string; name: string; domains: Array<{ name: string; verified: boolean }> }>,
  deployments: [] as Array<Record<string, unknown>>,
  gone: false,
  calls: [] as string[],
  /** every token Vercel was called with */
  bearers: new Set<string>(),
  plan: 'pro' as 'pro' | 'hobby',
  drains: [] as Array<{ id: string; body: Record<string, unknown> }>,
  dropped: [] as string[],
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeAll(() => {
  process.env.VERCEL_CLIENT_ID = 'oac_TestClient01';
  process.env.VERCEL_CLIENT_SECRET = SECRET;
  process.env.VERCEL_INTEGRATION_SLUG = 'ranktape-test';
  v.vercelNet.fetch = async (input, init) => {
    const u = new URL(input);
    stand.calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
    if (u.pathname === '/v2/oauth/access_token') {
      const body = new URLSearchParams(String(init?.body ?? ''));
      if (body.get('grant_type') === 'client_credentials') {
        const basic = new Headers(init?.headers).get('authorization') ?? '';
        if (basic !== `Basic ${Buffer.from(`oac_TestClient01:${SECRET}`).toString('base64')}`)
          return json(401, { error: 'invalid_client' });
        if (stand.gone || body.get('installation_id') !== INSTALL) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: TOKEN, token_type: 'Bearer', expires_in: 3600 });
      }
      if (body.get('code') !== 'good-code' || body.get('client_secret') !== SECRET)
        return json(400, { error: 'invalid_grant' });
      // The token in this answer is the long-lived kind Vercel says not to keep: it must not be used or
      // stored.
      return json(200, {
        token_type: 'Bearer',
        access_token: 'install-token-not-kept',
        installation_id: INSTALL,
        user_id: 'usr_owner01',
        team_id: MY_TEAM,
      });
    }
    const bearer = new Headers(init?.headers).get('authorization') ?? '';
    stand.bearers.add(bearer);
    if (bearer !== `Bearer ${TOKEN}`) return json(401, { error: { code: 'forbidden' } });
    if (u.searchParams.get('teamId') !== MY_TEAM) return json(403, { error: { code: 'forbidden' } });
    if (u.pathname === '/v9/projects')
      return json(200, {
        projects: stand.projects.map(({ id, name }) => ({ id, name })),
        pagination: { count: stand.projects.length, next: null },
      });
    const domains = /^\/v9\/projects\/([^/]+)\/domains$/.exec(u.pathname);
    if (domains) {
      const p = stand.projects.find((x) => x.id === decodeURIComponent(domains[1]!));
      return p
        ? json(200, { domains: p.domains, pagination: { count: p.domains.length, next: null } })
        : json(404, { error: { code: 'not_found' } });
    }
    const one = /^\/v9\/projects\/([^/]+)$/.exec(u.pathname);
    if (one) {
      const p = stand.projects.find((x) => x.id === decodeURIComponent(one[1]!));
      return p ? json(200, { id: p.id, name: p.name }) : json(404, { error: { code: 'not_found' } });
    }
    if (u.pathname === '/v1/drains' && init?.method === 'POST') {
      if (stand.plan === 'hobby')
        return json(402, {
          error: { code: 'payment_required', message: 'Drains are available on Pro and Enterprise plans.' },
        });
      const drain = {
        id: `drn_${stand.drains.length + 1}${stamp}`,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      };
      stand.drains.push(drain);
      return json(200, {
        id: drain.id,
        ownerId: MY_TEAM,
        name: drain.body.name,
        status: 'enabled',
        source: { kind: 'integration', integrationConfigurationId: INSTALL, integrationId: 'oac_TestClient01' },
      });
    }
    const dropDrain = /^\/v1\/drains\/([^/]+)$/.exec(u.pathname);
    if (dropDrain && init?.method === 'DELETE') {
      stand.dropped.push(decodeURIComponent(dropDrain[1]!));
      return new Response(null, { status: 204 });
    }
    if (u.pathname === '/v6/deployments') {
      const since = Number(u.searchParams.get('since') || 0);
      return json(200, {
        deployments: stand.deployments.filter(
          (d) => d.projectId === u.searchParams.get('projectId') && Number(d.created) >= since,
        ),
        pagination: { count: 0, next: null },
      });
    }
    return json(404, { error: { code: 'not_found' } });
  };
});

afterAll(() => {
  v.vercelNet.fetch = realFetch;
  for (const k of env) had[k] === undefined ? delete process.env[k] : (process.env[k] = had[k]);
});

async function workspace(tag: string) {
  const owner = await createUser({
    email: `${tag}-${stamp}@example.com`,
    password: 'a long test password',
    verified: true,
  });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const viewer = await createUser({
    email: `${tag}-viewer-${stamp}@example.com`,
    password: 'a long test password',
    verified: true,
  });
  await db.run(
    "INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    team.id,
    viewer.id,
    Date.now(),
  );
  const key = await createApiKey(team.id, 'My AI', 'write', owner.id);
  return {
    site,
    team,
    owner: `rt_s=${await createSession(owner.id)}`,
    viewer: `rt_s=${await createSession(viewer.id)}`,
    key: key.key,
  };
}

const ask = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    redirect: 'manual',
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

let rpc = 1;
async function tool(key: string, name: string, args: object): Promise<string> {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  const data = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
  return (data.result?.content?.[0]?.text ?? JSON.stringify(data.error ?? {})) as string;
}

/** Press Connect, then come back from Vercel's page the way Vercel sends people back. */
async function connect(cookie: string, siteId: string, as = cookie): Promise<Response> {
  const r = await ask(cookie, 'POST', `/api/sites/${siteId}/connect/vercel`);
  expect(r.status).toBe(200);
  const url = new URL(((await r.json()) as { url: string }).url);
  expect(`${url.origin}${url.pathname}`).toBe('https://vercel.com/integrations/ranktape-test/new');
  const state = url.searchParams.get('state')!;
  return ask(
    as,
    'GET',
    `/api/auth/vercel/callback?code=good-code&configurationId=${INSTALL}&teamId=${MY_TEAM}&next=${encodeURIComponent('https://vercel.com/x')}&state=${encodeURIComponent(state)}&source=external`,
  );
}

async function settled(siteId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const i2 = await integrationFor(siteId, 'vercel');
    if (!i2?.config.property || i2.config.initialSyncDone) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

const releases = (siteId: string) =>
  db.all<{ source: string; sha: string; message: string; url: string; at: number; ref: string }>(
    'SELECT source, sha, message, url, at, ref FROM deploys WHERE site_id = ? ORDER BY at, seq',
    siteId,
  );

/** Vercel's deployment.succeeded webhook, shaped as its docs show it (webhooks-api reference). */
function hook(
  type: string,
  deployment: string,
  project: string,
  extra: { sha?: string; message?: string; target?: string | null; team?: string; createdAt?: number } = {},
) {
  return JSON.stringify({
    id: `evt_${deployment}_${type}`,
    type,
    createdAt: extra.createdAt ?? Date.now() - 60_000,
    region: 'iad1',
    payload: {
      team: { id: extra.team ?? MY_TEAM },
      user: { id: 'usr_owner01' },
      deployment: {
        id: deployment,
        name: 'shop',
        url: `shop-${deployment}.vercel.app`,
        meta: {
          githubCommitSha: extra.sha ?? 'a1b2c3d',
          githubCommitMessage: extra.message ?? 'Fix the price on the home page\n\nlonger notes',
          githubCommitRef: 'main',
        },
        inspectorUrl: 'https://vercel.com/x',
      },
      links: { deployment: 'https://vercel.com/x', project: 'https://vercel.com/x/p' },
      target: extra.target === undefined ? 'production' : extra.target,
      project: { id: project },
      plan: 'hobby',
      regions: ['iad1'],
    },
  });
}
const sign = (raw: string, secret = SECRET) => createHmac('sha1', secret).update(raw, 'utf8').digest('hex');
const deliver = (raw: string, signature?: string) =>
  app.request('/api/vercel/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signature === undefined ? {} : { 'x-vercel-signature': signature }),
    },
    body: raw,
  });

/** A site already connected to its project, as the callback leaves it. */
async function linked(tag: string, project = `prj_${tag}`) {
  const w = await workspace(tag);
  stand.projects = [{ id: project, name: tag, domains: [{ name: w.site.domain, verified: true }] }];
  stand.deployments = [];
  expect((await connect(w.owner, w.site.id)).headers.get('location')).toContain('connected=vercel');
  await settled(w.site.id);
  return { ...w, project };
}

describe('connecting Vercel', () => {
  test('Connect, Vercel, back: the project is found by the domain, with nothing typed or pasted', async () => {
    const w = await workspace('match');
    stand.projects = [
      { id: 'prj_blog', name: 'blog', domains: [{ name: `blog-${stamp}.example.org`, verified: true }] },
      {
        id: 'prj_match',
        name: 'shop',
        domains: [
          { name: `www.${w.site.domain}`, verified: true },
          { name: 'shop.vercel.app', verified: true },
        ],
      },
      // Someone else's claim on the same name, not verified: never matched.
      { id: 'prj_claim', name: 'claim', domains: [{ name: w.site.domain, verified: false }] },
    ];
    stand.deployments = [];
    const back = await connect(w.owner, w.site.id);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe(
      `${config.appUrl}/?site=${encodeURIComponent(w.site.domain)}&view=grow&tab=connect&connected=vercel`,
    );
    await settled(w.site.id);
    const i = (await integrationFor(w.site.id, 'vercel'))!;
    expect([i.config.via, i.config.property, i.status]).toEqual(['vercel', 'prj_match', 'ok']);
    expect(await db.get('SELECT project_id, owner_id FROM vercel_links WHERE site_id = ?', w.site.id)).toEqual({
      project_id: 'prj_match',
      owner_id: MY_TEAM,
    });
    const tile = (
      (await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/connect`)).json()) as {
        platforms: Array<{ id: string; state: string; own: boolean }>;
      }
    ).platforms.find((p) => p.id === 'vercel');
    expect(tile).toMatchObject({ state: 'live', own: true });
  });

  test('two projects on the same domain: the owner picks one, and only one Vercel showed them', async () => {
    const w = await workspace('pick');
    stand.projects = [
      { id: 'prj_one', name: 'one', domains: [{ name: w.site.domain, verified: true }] },
      { id: 'prj_two', name: 'two', domains: [{ name: `www.${w.site.domain}`, verified: true }] },
    ];
    stand.deployments = [];
    await connect(w.owner, w.site.id);
    const i = (await integrationFor(w.site.id, 'vercel'))!;
    expect(i.config.property).toBeNull();
    expect((i.config.choices as Array<{ id: string }>).map((c) => c.id)).toEqual(['prj_one', 'prj_two']);
    expect(await db.get('SELECT 1 AS one FROM vercel_links WHERE site_id = ?', w.site.id)).toBeFalsy();

    // Another team's project, not offered: refused, and nothing is linked.
    expect(
      (await ask(w.owner, 'POST', `/api/sites/${w.site.id}/connect/vercel/property`, { property: 'prj_other_team' }))
        .status,
    ).toBe(400);
    // Offered once, but Vercel no longer shows it to this installation: refused too.
    stand.projects = stand.projects.filter((p) => p.id !== 'prj_two');
    expect(
      (await ask(w.owner, 'POST', `/api/sites/${w.site.id}/connect/vercel/property`, { property: 'prj_two' })).status,
    ).toBe(400);
    expect(await db.get('SELECT 1 AS one FROM vercel_links WHERE site_id = ?', w.site.id)).toBeFalsy();

    expect(
      (await ask(w.owner, 'POST', `/api/sites/${w.site.id}/connect/vercel/property`, { property: 'prj_one' })).status,
    ).toBe(200);
    expect(await db.get('SELECT project_id FROM vercel_links WHERE site_id = ?', w.site.id)).toEqual({
      project_id: 'prj_one',
    });
  });

  test("a viewer can't connect, and nobody can finish someone else's Connect", async () => {
    const w = await workspace('viewer');
    stand.projects = [{ id: 'prj_v', name: 'v', domains: [{ name: w.site.domain, verified: true }] }];
    expect((await ask(w.viewer, 'POST', `/api/sites/${w.site.id}/connect/vercel`)).status).toBe(403);
    expect(
      (await ask(w.viewer, 'POST', `/api/sites/${w.site.id}/connect/vercel/property`, { property: 'prj_v' })).status,
    ).toBe(403);
    // The owner pressed Connect, but the browser coming back is the viewer's: nothing is saved.
    const asViewer = await connect(w.owner, w.site.id, w.viewer);
    expect(asViewer.headers.get('location')).toContain('connect=vercel-forbidden');
    // And a stranger with no sign-in at all.
    const asStranger = await connect(w.owner, w.site.id, '');
    expect(asStranger.headers.get('location')).toContain('connect=vercel-forbidden');
    expect(await integrationFor(w.site.id, 'vercel')).toBeNull();
    // A made-up state, or one used already, connects nothing.
    const made = await ask(w.owner, 'GET', `/api/auth/vercel/callback?code=good-code&state=made-up`);
    expect(made.headers.get('location')).not.toContain('connected=vercel');
    expect(await integrationFor(w.site.id, 'vercel')).toBeNull();
  });

  test('a stolen code or a wrong secret connects nothing, and says so', async () => {
    const w = await workspace('badcode');
    const r = await ask(w.owner, 'POST', `/api/sites/${w.site.id}/connect/vercel`);
    const state = new URL(((await r.json()) as { url: string }).url).searchParams.get('state')!;
    const back = await ask(w.owner, 'GET', `/api/auth/vercel/callback?code=stolen&state=${encodeURIComponent(state)}`);
    expect(back.headers.get('location')).toContain('connect=vercel-failed');
    expect(await integrationFor(w.site.id, 'vercel')).toBeNull();
  });

  test('the installation is kept encrypted, and no screen or AI answer carries it or a token', async () => {
    const w = await linked('secret');
    const row = (await db.get<{ secret_enc: string; config: string }>(
      "SELECT secret_enc, config FROM integrations WHERE site_id = ? AND provider = 'vercel'",
      w.site.id,
    ))!;
    expect(row.secret_enc).not.toContain(INSTALL);
    expect(row.config).not.toContain(INSTALL);
    expect(await integrationSecret((await integrationFor(w.site.id, 'vercel'))!.id)).toBe(
      JSON.stringify({ installation: INSTALL }),
    );
    const link = (await db.get<{ install_hash: string }>(
      'SELECT install_hash FROM vercel_links WHERE site_id = ?',
      w.site.id,
    ))!;
    expect(link.install_hash).not.toContain(INSTALL);

    const answers = [
      await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/connect`)).text(),
      await (await ask(w.owner, 'POST', `/api/sites/${w.site.id}/connect/vercel/check`)).text(),
      await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/integrations`)).text(),
      await tool(w.key, 'get_connections', { site: w.site.domain }),
      await tool(w.key, 'connect_platform', { site: w.site.domain, platform: 'vercel' }),
    ];
    for (const a of answers) {
      expect(a).not.toContain(INSTALL);
      expect(a).not.toContain(TOKEN);
      expect(a).not.toContain('install-token-not-kept');
      expect(a).not.toContain(SECRET);
    }
    expect(JSON.parse(answers[3]!).platforms.find((p: { id: string }) => p.id === 'vercel')).toMatchObject({
      state: 'live',
    });
    // The AI hands out the dashboard's Connect page: the owner's own sign-in finishes it.
    expect(JSON.parse(answers[4]!).address).toBe(
      `${config.appUrl}/?site=${encodeURIComponent(w.site.domain)}&view=grow&tab=connect`,
    );
    // Vercel was only ever called with the hour-long token, never with the one the install handed over.
    expect([...stand.bearers]).toEqual([`Bearer ${TOKEN}`]);
  });
});

describe("Vercel's webhook", () => {
  test('a wrong signature, or none, saves nothing', async () => {
    const w = await linked('badsig');
    const raw = hook('deployment.succeeded', 'dpl_bad1', w.project);
    expect((await deliver(raw)).status).toBe(403);
    expect((await deliver(raw, sign(raw, 'someone-elses-secret-0123456789'))).status).toBe(403);
    expect(
      (
        await deliver(
          raw,
          sign(raw).replace(/^./, (c) => (c === '0' ? '1' : '0')),
        )
      ).status,
    ).toBe(403);
    // Signed, then changed on the way.
    expect((await deliver(raw.replace('a1b2c3d', 'e5f6a7b'), sign(raw))).status).toBe(403);
    expect(await releases(w.site.id)).toEqual([]);
  });

  test('the right signature saves exactly one release, with its commit, message and time', async () => {
    const w = await linked('goodsig');
    const at = Date.now() - 120_000;
    const raw = hook('deployment.succeeded', 'dpl_good1', w.project, { createdAt: at });
    const r = await deliver(raw, sign(raw));
    expect([r.status, await r.json()]).toEqual([200, { ok: true, saved: 1 }]);
    expect(await releases(w.site.id)).toEqual([
      {
        source: 'vercel',
        sha: 'a1b2c3d',
        message: 'Fix the price on the home page',
        url: 'https://shop-dpl_good1.vercel.app',
        at,
        ref: 'vercel:dpl_good1',
      },
    ]);
  });

  test('the same deployment told twice, or succeeded then promoted, is one release', async () => {
    const w = await linked('twice');
    const raw = hook('deployment.succeeded', 'dpl_twice', w.project);
    expect((await deliver(raw, sign(raw))).status).toBe(200);
    expect((await deliver(raw, sign(raw))).status).toBe(200);
    const promoted = hook('deployment.promoted', 'dpl_twice', w.project);
    expect((await deliver(promoted, sign(promoted))).status).toBe(200);
    // At the same moment, too.
    const again = await Promise.all([1, 2, 3].map(() => deliver(raw, sign(raw))));
    expect(again.map((x) => x.status)).toEqual([200, 200, 200]);
    expect((await releases(w.site.id)).map((x) => x.ref)).toEqual(['vercel:dpl_twice']);
  });

  test('a redeploy of the commit already live is not a new release; a new commit is', async () => {
    const w = await linked('redeploy');
    const first = hook('deployment.succeeded', 'dpl_r1', w.project, {
      sha: 'c0ffee1',
      createdAt: Date.now() - 300_000,
    });
    const redeploy = hook('deployment.succeeded', 'dpl_r2', w.project, {
      sha: 'c0ffee1',
      createdAt: Date.now() - 200_000,
    });
    const next = hook('deployment.succeeded', 'dpl_r3', w.project, { sha: 'beef002', createdAt: Date.now() - 100_000 });
    for (const raw of [first, redeploy, next]) expect((await deliver(raw, sign(raw))).status).toBe(200);
    expect((await releases(w.site.id)).map((x) => x.sha)).toEqual(['c0ffee1', 'beef002']);
  });

  test("previews are not releases, and another Vercel team's delivery for the same project id is not recorded", async () => {
    const w = await linked('owner');
    const preview = hook('deployment.succeeded', 'dpl_p1', w.project, { target: null });
    const stranger = hook('deployment.succeeded', 'dpl_s1', w.project, { team: 'team_someone_else' });
    for (const raw of [preview, stranger])
      expect(await (await deliver(raw, sign(raw))).json()).toMatchObject({ ok: true, saved: 0 });
    expect(await releases(w.site.id)).toEqual([]);
  });

  test('uninstalled on Vercel: the tile says so, and its deliveries stop counting', async () => {
    const w = await linked('removed');
    const raw = JSON.stringify({
      id: 'evt_rm',
      type: 'integration-configuration.removed',
      createdAt: Date.now(),
      payload: {
        configuration: { id: INSTALL, projects: [w.project] },
        team: { id: MY_TEAM },
        user: { id: 'usr_owner01' },
      },
    });
    expect((await deliver(raw, sign(raw))).status).toBe(200);
    expect((await integrationFor(w.site.id, 'vercel'))!.status).toBe('error');
    expect(await db.get('SELECT 1 AS one FROM vercel_links WHERE site_id = ?', w.site.id)).toBeFalsy();
    const late = hook('deployment.succeeded', 'dpl_late', w.project);
    expect(await (await deliver(late, sign(late))).json()).toMatchObject({ saved: 0 });
  });

  test('not switched on here: Vercel is asked to try again later, and nothing is read', async () => {
    const raw = hook('deployment.succeeded', 'dpl_off', 'prj_off');
    delete process.env.VERCEL_CLIENT_SECRET;
    try {
      expect((await deliver(raw, sign(raw))).status).toBe(503);
    } finally {
      process.env.VERCEL_CLIENT_SECRET = SECRET;
    }
  });
});

describe("the daily read, for any delivery that didn't arrive", () => {
  test('production deployments since the last read become releases, once, in order; previews and failures are skipped', async () => {
    const w = await linked('daily');
    const now = Date.now();
    const d = (id: string, sha: string, created: number, more: Record<string, unknown> = {}) => ({
      uid: id,
      url: `${id}.vercel.app`,
      created,
      ready: created + 40_000,
      readyState: 'READY',
      target: 'production',
      projectId: w.project,
      source: 'git',
      meta: { githubCommitSha: sha, githubCommitMessage: `ship ${sha}` },
      ...more,
    });
    stand.deployments = [
      d('dpl_d2', 'bbb2222', now - 5 * 3_600_000),
      d('dpl_d1', 'aaa1111', now - 30 * 3_600_000),
      d('dpl_d3', 'bbb2222', now - 4 * 3_600_000, { source: 'redeploy' }),
      d('dpl_pre', 'ccc3333', now - 3 * 3_600_000, { target: null }),
      d('dpl_err', 'ddd4444', now - 2 * 3_600_000, { readyState: 'ERROR' }),
    ];
    await v.saveConnection(
      w.site,
      { installation: INSTALL, teamId: MY_TEAM, userId: 'usr_owner01' },
      await v.listProjects({ installation: INSTALL, teamId: MY_TEAM, userId: 'usr_owner01' }),
      null,
    );
    expect(await v.catchUp(w.site, now)).toBe(2);
    expect((await releases(w.site.id)).map((x) => `${x.ref} ${x.sha}`)).toEqual([
      'vercel:dpl_d1 aaa1111',
      'vercel:dpl_d2 bbb2222',
    ]);
    // A webhook that arrives late for one already read is still one release.
    const late = hook('deployment.succeeded', 'dpl_d2', w.project, { sha: 'bbb2222' });
    expect(await (await deliver(late, sign(late))).json()).toMatchObject({ saved: 0 });
    expect(await v.catchUp(w.site, now + 60_000)).toBe(0);
    expect((await integrationFor(w.site.id, 'vercel'))!.config).toMatchObject({ initialSyncDone: true, lastFound: 0 });
  });

  test('a release the tag noticed first becomes the Vercel release, not a second one', async () => {
    const w = await linked('noticed');
    const at = Date.now() - 10 * 60_000;
    await recordDeploy(w.site.id, { source: 'tracker', page: '/' }, at - 60_000);
    const raw = hook('deployment.succeeded', 'dpl_n1', w.project, { createdAt: at, sha: 'feed123' });
    expect(await (await deliver(raw, sign(raw))).json()).toMatchObject({ saved: 1 });
    expect((await releases(w.site.id)).map((x) => `${x.source} ${x.sha} ${x.ref}`)).toEqual([
      'vercel feed123 vercel:dpl_n1',
    ]);
  });

  test('uninstalled on Vercel, found by the daily read: the tile says so', async () => {
    const w = await linked('gone');
    stand.gone = true;
    v.forgetToken(INSTALL);
    try {
      expect(await v.catchUp(w.site)).toBe(0);
    } finally {
      stand.gone = false;
    }
    expect((await integrationFor(w.site.id, 'vercel'))!.status).toBe('error');
  });

  test('disconnecting keeps the releases already here', async () => {
    const w = await linked('keep');
    const raw = hook('deployment.succeeded', 'dpl_k1', w.project);
    await deliver(raw, sign(raw));
    expect((await ask(w.owner, 'DELETE', `/api/sites/${w.site.id}/connect/vercel`)).status).toBe(200);
    expect(await integrationFor(w.site.id, 'vercel')).toBeNull();
    expect((await releases(w.site.id)).length).toBe(1);
  });
});

describe("AI reads from Vercel's logs (Pro)", () => {
  /** What Vercel's logs reference shows for one request, a robot's or a person's. */
  const line = (o: {
    ua: string;
    ip?: string;
    path?: string;
    status?: number;
    requestId?: string;
    env?: string;
    project: string;
    at?: number;
  }) => ({
    id: `log_${Math.random().toString(36).slice(2)}`,
    deploymentId: 'dpl_live',
    source: 'static',
    host: 'shop.example.com',
    timestamp: o.at ?? Date.now() - 2_000,
    projectId: o.project,
    level: 'info',
    requestId: o.requestId ?? `req_${Math.random().toString(36).slice(2)}`,
    environment: o.env ?? 'production',
    proxy: {
      timestamp: o.at ?? Date.now() - 2_000,
      method: 'GET',
      host: 'shop.example.com',
      path: o.path ?? '/pricing?ref=x',
      userAgent: [o.ua],
      statusCode: o.status ?? 200,
      clientIp: o.ip ?? '23.98.142.180',
      scheme: 'https',
      vercelCache: 'HIT',
    },
  });
  const GPT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot';
  const PERSON =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const rows: Array<{
    site_id: string;
    bot: string;
    org: string;
    path: string;
    status: number;
    verified: number;
    via: string;
    ts: string;
  }> = [];
  const realPush = bots.sink.push;
  beforeAll(() => {
    bots.sink.push = (r) => void rows.push(r as (typeof rows)[number]);
    // OpenAI's published addresses for GPTBot, as the tests of the other ways in plant them.
    for (const url of bots.listUrls({ name: 'GPTBot', org: 'OpenAI' }) ?? []) bots.useList(url, ['23.98.142.176/28']);
  });
  afterAll(() => {
    bots.sink.push = realPush;
  });
  const drainOf = async (siteId: string) => (await integrationFor(siteId, 'vercel'))!;
  const send = (id: string, body: string, secret = d.drainSecret(id)) =>
    app.request(`/api/vercel/drain/${id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-ndjson',
        'x-vercel-signature': createHmac('sha1', secret).update(body, 'utf8').digest('hex'),
      },
      body,
    });
  const ndjson = (lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n');
  /** Connected, with its drain made (Pro). */
  async function draining(tag: string) {
    stand.plan = 'pro';
    const w = await linked(tag);
    const state = await d.ensureDrain(w.site.id);
    expect(state?.state).toBe('on');
    rows.length = 0;
    return { ...w, integration: (await drainOf(w.site.id)).id };
  }

  test('on Pro, connecting makes one drain for the project, sending only robots, signed with its own secret', async () => {
    const before = stand.drains.length;
    const w = await draining('drainmade');
    const made = stand.drains.slice(before);
    expect(made.length).toBe(1);
    const body = made[0]!.body as {
      projects: string;
      projectIds: string[];
      schemas: unknown;
      delivery: { endpoint: string; encoding: string; secret: string };
      filter: { version: string; filter: { type: string; text: string } };
    };
    expect([body.projects, body.projectIds, body.schemas]).toEqual(['some', [w.project], { log: { version: 'v1' } }]);
    expect(body.delivery).toMatchObject({
      endpoint: `${config.appUrl}/api/vercel/drain/${w.integration}`,
      encoding: 'ndjson',
      secret: d.drainSecret(w.integration),
    });
    expect(body.filter.version).toBe('v2');
    expect(body.filter.filter.type).toBe('odata');
    expect(
      body.filter.filter.text.startsWith(
        "deployment/environment eq 'production' and matchesPattern(log/userAgent, '(?i)(?:",
      ),
    ).toBe(true);
    // The same readers RankTape counts: the filter's pattern picks GPTBot and Googlebot, never a person's
    // browser.
    const re = new RegExp(readerPattern().replace('(?i)', ''), 'i');
    expect([
      re.test(GPT),
      re.test('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'),
      re.test(PERSON),
    ]).toEqual([true, true, false]);
    expect(readerPattern()).not.toContain("'");
    // Asked again: still one drain. The secret is never kept or shown.
    await d.ensureDrain(w.site.id);
    expect(stand.drains.length).toBe(before + 1);
    expect(JSON.stringify((await drainOf(w.site.id)).config)).not.toContain(d.drainSecret(w.integration));
    expect(await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/connect`)).text()).not.toContain(
      d.drainSecret(w.integration),
    );
    const tile = (
      (await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/connect`)).json()) as {
        platforms: Array<{ id: string; note: string | null }>;
      }
    ).platforms.find((p) => p.id === 'vercel');
    expect(tile?.note).toBe("AI reads come straight from Vercel's logs.");
  });

  test('a delivery with a wrong signature, or none, is read by nothing and saves nothing', async () => {
    const w = await draining('drainsig');
    const body = ndjson([line({ ua: GPT, project: w.project })]);
    expect((await send(w.integration, body, 'not-the-drain-secret')).status).toBe(403);
    expect((await app.request(`/api/vercel/drain/${w.integration}`, { method: 'POST', body })).status).toBe(403);
    // Another connection's secret doesn't open this one.
    expect((await send(w.integration, body, d.drainSecret('someone-elses-id'))).status).toBe(403);
    expect(rows).toEqual([]);
  });

  test("a robot's read becomes one read of the page, with its real status; people, previews and other projects don't", async () => {
    const w = await draining('drainread');
    const body = ndjson([
      line({ ua: GPT, project: w.project, path: '/pricing/?ref=chat', status: 404, requestId: 'req_one' }),
      // The same request's other lines (a function's own logs carry its id): still one read.
      line({ ua: GPT, project: w.project, path: '/pricing/?ref=chat', status: 404, requestId: 'req_one' }),
      line({ ua: PERSON, project: w.project }),
      line({ ua: GPT, project: w.project, env: 'preview' }),
      line({ ua: GPT, project: 'prj_someone_else' }),
      line({ ua: GPT, project: w.project, status: -1 }),
    ]);
    const r = await send(w.integration, body);
    expect([r.status, await r.json()]).toEqual([200, { ok: true, saved: 1 }]);
    expect(rows.map((x) => [x.bot, x.org, x.path, x.status, x.verified, x.via])).toEqual([
      ['GPTBot', 'OpenAI', '/pricing', 404, 1, 'vercel'],
    ]);
    // The same delivery again (Vercel retries): nothing new.
    expect(await (await send(w.integration, body)).json()).toEqual({ ok: true, saved: 0 });
    // JSON arrays work too.
    const arr = JSON.stringify([line({ ua: GPT, project: w.project, requestId: 'req_two', path: '/docs' })]);
    expect(await (await send(w.integration, arr)).json()).toEqual({ ok: true, saved: 1 });
  });

  test("a robot at an address not on its company's list is not counted as that company", async () => {
    const w = await draining('drainfake');
    const r = await send(
      w.integration,
      ndjson([line({ ua: GPT, project: w.project, ip: '203.0.113.9', requestId: 'req_fake' })]),
    );
    expect(r.status).toBe(200);
    // verified 2 = "it has a list and this isn't on it": every count by company leaves these out
    // (analytics/ai.ts).
    expect(rows.map((x) => [x.bot, x.verified])).toEqual([['GPTBot', 2]]);
    // Addresses hidden by the team (Vercel's Security & Privacy setting): nothing to check against, never
    // "OpenAI, checked".
    await send(
      w.integration,
      ndjson([
        {
          ...line({ ua: GPT, project: w.project, requestId: 'req_hidden' }),
          proxy: { ...line({ ua: GPT, project: w.project }).proxy, clientIp: undefined },
        },
      ]),
    );
    expect(rows.at(-1)?.verified).toBe(0);
  });

  test("a robot is counted once: with Vercel's logs on, the site's own server lines and the tag step aside", async () => {
    const w = await draining('drainonce');
    await send(w.integration, ndjson([line({ ua: GPT, project: w.project, requestId: 'req_once' })]));
    expect(rows.length).toBe(1);
    // The CLI's lines on the same site report the same read: dropped.
    expect(
      await bots.handleBeacon({
        s: w.site.domain,
        u: `https://${w.site.domain}/pricing`,
        a: GPT,
        i: '23.98.142.180',
        c: 200,
      }),
    ).toBeNull();
    // Googlebot running the tag on a page: dropped too (the drain hears Google's reads).
    expect(
      await bots.noteRender(
        w.site,
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        '/pricing',
        '66.249.66.1',
      ),
    ).toBeNull();
    expect(rows.length).toBe(1);
  });

  test('"Test it" passes when Vercel\'s logs bring its request back, and is never counted as a read', async () => {
    const w = await draining('draintest');
    const ua = bots.CHECK_UA('abcdef0123456789');
    expect(await (await send(w.integration, ndjson([line({ ua, project: w.project })]))).json()).toEqual({
      ok: true,
      saved: 0,
    });
    expect(rows).toEqual([]);
  });

  test('on Hobby, no drain: the tile says once what Pro would add, and a Pro webhook later asks again', async () => {
    stand.plan = 'hobby';
    const w = await linked('hobby');
    const state = await d.ensureDrain(w.site.id);
    expect(state).toMatchObject({ state: 'pro' });
    const tile = async () =>
      (
        (await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/connect`)).json()) as {
          platforms: Array<{ id: string; state: string; note: string | null }>;
        }
      ).platforms.find((p) => p.id === 'vercel');
    expect(await tile()).toMatchObject({
      state: 'live',
      note: 'On Vercel Pro, every AI read would come from its logs too, with no code.',
    });
    expect(d.drainDue((await drainOf(w.site.id)).config.drain as never, Date.now() + 60_000)).toBe(false);
    stand.plan = 'pro';
    await saveIntegrationAt(w.site.id, Date.now() - 2 * 3_600_000);
    const before = stand.drains.length;
    const raw = JSON.stringify({
      ...JSON.parse(hook('deployment.succeeded', 'dpl_pro1', w.project)),
      payload: { ...JSON.parse(hook('deployment.succeeded', 'dpl_pro1', w.project)).payload, plan: 'pro' },
    });
    expect((await deliver(raw, sign(raw))).status).toBe(200);
    for (let i = 0; i < 50 && stand.drains.length === before; i++) await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 50 && (await tile())?.note?.startsWith('On Vercel Pro'); i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(stand.drains.length).toBe(before + 1);
    expect((await tile())?.note).toBe("AI reads come straight from Vercel's logs.");
  });

  test('disconnecting removes the drain at Vercel, and its deliveries stop counting', async () => {
    const w = await draining('drainoff');
    const id = ((await drainOf(w.site.id)).config.drain as { id: string }).id;
    expect((await ask(w.owner, 'DELETE', `/api/sites/${w.site.id}/connect/vercel`)).status).toBe(200);
    expect(stand.dropped).toContain(id);
    expect((await send(w.integration, ndjson([line({ ua: GPT, project: w.project })]))).status).toBe(410);
    expect(rows).toEqual([]);
  });

  test('deleting the site removes its drain at Vercel too', async () => {
    const w = await draining('draingone');
    const id = ((await drainOf(w.site.id)).config.drain as { id: string }).id;
    const { purgeAppData } = await import('../sites/purge');
    await purgeAppData(w.site.id);
    expect(stand.dropped).toContain(id);
  });
});

/** Make the saved drain refusal look older, as if it happened a while ago. */
async function saveIntegrationAt(siteId: string, at: number): Promise<void> {
  const i = (await integrationFor(siteId, 'vercel'))!;
  await db.run(
    'UPDATE integrations SET config = ? WHERE id = ?',
    JSON.stringify({ ...i.config, drain: { ...(i.config.drain as object), at } }),
    i.id,
  );
}
