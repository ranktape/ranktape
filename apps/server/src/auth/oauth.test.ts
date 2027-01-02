import { beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../app';
import { config } from '../config';
import { createSite, db } from '../db/app';
import { sha256Hex } from '../lib/crypto';
import { createSession, createTeam, createUser, DEMO_EMAIL, findUserByEmail } from './accounts';
import { MCP_RESOURCE } from './oauth';
import { RENEW_AGAIN_MS, revokeGrant } from './oauth-store';

/**
 * An AI app (Claude, ChatGPT, Cursor…) connecting to RankTape the way the MCP spec describes: discovery →
 * dynamic registration → consent → code + PKCE → tokens → tools → refresh.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));
const REDIRECT = 'http://127.0.0.1:33418/callback';

let cookie = '';
let teamId = '';
let clientId = '';

beforeAll(async () => {
  const user = await createUser({ email: 'ai-owner@example.com', password: 'a long enough password', verified: true });
  teamId = (await createTeam('AI workspace', user.id)).id;
  await createSite({ domain: 'ai-shop.example', teamId });
  cookie = `rt_s=${await createSession(user.id)}`;
});

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Consent: the signed-in person picks the workspace and allows access. Returns the code. */
async function authorize(
  challenge: string,
  scope = 'read',
  decision = 'allow',
  who = { cookie, teamId, label: 'AI workspace' },
): Promise<URL> {
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st8',
    scope,
    resource: MCP_RESOURCE(),
  };
  const page = await call('/oauth/authorize?' + new URLSearchParams(params), { headers: { cookie: who.cookie } });
  expect(page.status).toBe(200);
  expect(await page.text()).toContain(who.label);
  const res = await call('/oauth/authorize', {
    method: 'POST',
    headers: { cookie: who.cookie, origin: config.appOrigin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, decision, team_id: who.teamId }),
  });
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location')!);
}

async function token(params: Record<string, string>) {
  const res = await call('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, ...params }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, string> };
}

let rpcId = 1;
async function mcp(accessToken: string, method: string, params: object = {}, path = '/mcp') {
  const res = await call(path, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  });
  return { status: res.status, headers: res.headers, json: (await res.json().catch(() => null)) as any };
}
const toolText = (r: Awaited<ReturnType<typeof mcp>>) => String(r.json?.result?.content?.[0]?.text ?? '');

describe('connecting an AI app', () => {
  test('discovery: /mcp points to the sign-in server', async () => {
    const res = await mcp('', 'initialize');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
    const meta = (await (await call('/.well-known/oauth-protected-resource/mcp')).json()) as {
      authorization_servers: string[];
    };
    expect(meta.authorization_servers).toEqual([config.appUrl]);
    const as = (await (await call('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
  });

  test('registration', async () => {
    const res = await call('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test AI',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    expect(res.status).toBe(201);
    clientId = ((await res.json()) as { client_id: string }).client_id;
    expect(clientId).toBeTruthy();
  });

  test('forty people of one AI app, which all come from one address, can connect in the same hour', async () => {
    // From an address of their own, as the server sees it: the other tests share the one without a name.
    const from = (address: string) => ({ server: { requestIP: () => ({ address, port: 1, family: 'IPv4' }) } });
    const one = (address: string) =>
      app.fetch(
        new Request('http://localhost:3300/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Shared AI',
            redirect_uris: ['https://ai.example/callback'],
            token_endpoint_auth_method: 'none',
          }),
        }),
        from(address),
      );
    const all = await Promise.all(Array.from({ length: 40 }, () => one('203.0.113.9')));
    expect(all.filter((r) => r.status !== 201).length).toBe(0);
    // Still not a door for filling our tables.
    const more = await Promise.all(Array.from({ length: 40 }, () => one('203.0.113.9')));
    expect(more.some((r) => r.status === 429)).toBe(true);
    // And nobody else waits for it.
    expect((await one('203.0.113.10')).status).toBe(201);
  });

  test('saying no sends the app away with nothing', async () => {
    const back = await authorize(pkce().challenge, 'read', 'deny');
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  test('read access: tools work, changes are refused, refresh rotates, a stolen refresh token kills the session', async () => {
    const { verifier, challenge } = pkce();
    const back = await authorize(challenge);
    expect(back.searchParams.get('state')).toBe('st8');
    expect(back.searchParams.get('iss')).toBe(config.appUrl);
    const code = back.searchParams.get('code')!;

    expect(
      (await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: pkce().verifier }))
        .json.error,
    ).toBe('invalid_grant');
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(t.status).toBe(200);
    expect(t.json.access_token).toStartWith('rtat_');

    const init = await mcp(t.json.access_token!, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.json.result.serverInfo.name).toBeTruthy();
    // Every tool by name (/mcp?tools=all). /mcp shows a short list and find_tools for the rest:
    // mcp/front.test.ts.
    const tools = (await mcp(t.json.access_token!, 'tools/list', {}, '/mcp?tools=all')).json.result.tools.map(
      (x: { name: string }) => x.name,
    );
    for (const name of [
      'list_sites',
      'get_overview',
      'get_revenue',
      'create_link',
      'get_search_console',
      'run_site_audit',
      'create_alert',
      'get_sources',
      'get_tracking_domain',
      'set_tracking_domain',
    ])
      expect(tools).toContain(name);
    // Mentions were removed on 2 Nov (they needed a paid 𝕏 token) and came back on 21 Dec from free sources
    // and capped Google (README decisions): a read tool like the others.
    expect(tools).toContain('get_mentions');
    expect(tools.length).toBeGreaterThanOrEqual(48);
    for (const name of ['add_site', 'get_setup_status', 'connect_payment', 'disconnect_payment', 'report_setup_step'])
      expect(tools).toContain(name);
    expect(toolText(await mcp(t.json.access_token!, 'tools/call', { name: 'list_sites', arguments: {} }))).toContain(
      'ai-shop.example',
    );
    const write = await mcp(t.json.access_token!, 'tools/call', {
      name: 'create_link',
      arguments: { site: 'ai-shop.example', url: 'https://ai-shop.example/' },
    });
    expect(write.json.result.isError).toBe(true);

    // Refresh: a new pair, and the old refresh token is spent.
    const r = await token({ grant_type: 'refresh_token', refresh_token: t.json.refresh_token! });
    expect(r.status).toBe(200);
    expect(r.json.refresh_token).not.toBe(t.json.refresh_token);
    expect((await mcp(r.json.access_token!, 'tools/list')).status).toBe(200);
    // Someone replays the old refresh token later on (within a minute it is the app itself, asking again: the
    // next test).
    await db.run(
      'UPDATE oauth_tokens SET revoked_at = revoked_at - ? WHERE token_hash = ?',
      RENEW_AGAIN_MS + 1000,
      sha256Hex(t.json.refresh_token!),
    );
    expect((await token({ grant_type: 'refresh_token', refresh_token: t.json.refresh_token! })).json.error).toBe(
      'invalid_grant',
    );
    expect((await mcp(r.json.access_token!, 'tools/list')).status).toBe(401);
  });

  test('a renewal whose answer got lost can be asked again, two at once both work, and a disconnected app stays out', async () => {
    const connect = async () => {
      const { verifier, challenge } = pkce();
      const code = (await authorize(challenge)).searchParams.get('code')!;
      return (await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier }))
        .json;
    };
    const renew = (refresh: string) => token({ grant_type: 'refresh_token', refresh_token: refresh });
    const works = async (access: string) => (await mcp(access, 'tools/list')).status === 200;

    // The first answer never reaches the app, so it sends the same token again.
    const a = await connect();
    const lost = await renew(a.refresh_token!);
    const again = await renew(a.refresh_token!);
    expect(again.status).toBe(200);
    expect(await works(again.json.access_token!)).toBe(true);
    expect((await renew(again.json.refresh_token!)).status).toBe(200);
    expect(lost.json.refresh_token).not.toBe(again.json.refresh_token);

    // Two chats open at once, both renewing with the token they share.
    const b = await connect();
    const both = await Promise.all([renew(b.refresh_token!), renew(b.refresh_token!), renew(b.refresh_token!)]);
    expect(both.map((r) => r.status)).toEqual([200, 200, 200]);
    for (const r of both) expect(await works(r.json.access_token!)).toBe(true);

    // The owner disconnects the app a moment after it renewed: neither token brings it back.
    const d = await connect();
    const next = await renew(d.refresh_token!);
    const { family } = (await db.get<{ family: string }>(
      'SELECT family FROM oauth_tokens WHERE token_hash = ?',
      sha256Hex(d.refresh_token!),
    ))!;
    await revokeGrant(teamId, family);
    expect((await renew(d.refresh_token!)).json.error).toBe('invalid_grant');
    expect((await renew(next.json.refresh_token!)).json.error).toBe('invalid_grant');
    expect(await works(next.json.access_token!)).toBe(false);
    expect(
      (await db.get<{ n: number }>(
        'SELECT CAST(count(*) AS INTEGER) AS n FROM oauth_tokens WHERE family = ? AND revoked_at IS NULL',
        family,
      ))!.n,
    ).toBe(0);
  });

  test('a wrong argument gets a plain answer, and a mistyped one is never ignored', async () => {
    const { verifier, challenge } = pkce();
    const code = (await authorize(challenge)).searchParams.get('code')!;
    const access = (
      await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier })
    ).json.access_token!;
    const say = async (name: string, args: object) =>
      toolText(await mcp(access, 'tools/call', { name, arguments: args }));

    expect(await say('no_such_tool', {})).toContain('There is no tool called no_such_tool');
    expect(await say('get_overview', { site: 'ai-shop.example', period: 'last_week' })).toContain('period: use one of');
    expect(await say('get_visit', { site: 'ai-shop.example' })).toContain('session_id: this is required');
    expect(await say('get_overview', { site: 'ai-shop.example', from: '2026-13-45' })).toContain(
      'from: Use a real date',
    );
    const typo = await say('get_overview', { site: 'ai-shop.example', start_date: '2026-10-01' });
    expect(typo).toContain('No argument called start_date');
    expect(typo).toContain('This tool takes: site, period');
    expect(typo).not.toContain('MCP error');
    // Some apps send a placeholder to tools that take nothing.
    expect(await say('list_sites', { random_string: 'x' })).toContain('ai-shop.example');

    const tools = (await mcp(access, 'tools/list', {}, '/mcp?tools=all')).json.result.tools as Array<{
      name: string;
      inputSchema: any;
    }>;
    const schema = (name: string) => tools.find((t) => t.name === name)!.inputSchema;
    expect(schema('get_overview').additionalProperties).toBe(false);
    expect(schema('run_funnel').properties.breakdown.enum).toContain('channel');
    // Journeys' page has its own name, so a custom period's "from" stays a date.
    expect(schema('get_journeys').properties.page).toBeTruthy();
    expect(schema('get_journeys').properties.from.pattern).toBeTruthy();
  });

  test('the shared demo account can only ever give an AI view-only access', async () => {
    const demo = (await findUserByEmail(DEMO_EMAIL)) ?? (await createUser({ email: DEMO_EMAIL, verified: true }));
    const demoTeam = (await createTeam('Demo workspace', demo.id)).id;
    const { verifier, challenge } = pkce();
    const code = (
      await authorize(challenge, 'write', 'allow', {
        cookie: `rt_s=${await createSession(demo.id)}`,
        teamId: demoTeam,
        label: 'Demo workspace',
      })
    ).searchParams.get('code')!;
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(t.status).toBe(200);
    expect(t.json.scope).toBe('read');
  });

  test('a replayed authorization code revokes the tokens it produced', async () => {
    const { verifier, challenge } = pkce();
    const code = (await authorize(challenge, 'write')).searchParams.get('code')!;
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(t.json.scope).toBe('write');
    expect((await mcp(t.json.access_token!, 'tools/list')).status).toBe(200);
    expect(
      (await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier })).json
        .error,
    ).toBe('invalid_grant');
    expect((await mcp(t.json.access_token!, 'tools/list')).status).toBe(401);
  });

  test('requests without PKCE or from unknown apps are refused', async () => {
    const res = await call(
      '/oauth/authorize?' +
        new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 's' }),
      { headers: { cookie } },
    );
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const unknown = await call(
      '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: 'nope', redirect_uri: REDIRECT }),
      { headers: { cookie } },
    );
    expect(unknown.status).toBe(400);
  });
});
