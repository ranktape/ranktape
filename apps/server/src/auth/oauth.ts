import { Hono, type Context } from 'hono';
import { FAVICON, PULL_CSS, pullHtml, pullTape, wordmarkSvg } from '@ranktape/shared';
import { config } from '../config';
import { db } from '../db/app';
import { safeFetch } from '../growth/safe-fetch';
import { canEmail } from '../lib/email';
import { googleEnabled } from '../lib/google';
import { randomToken, safeEqual, sha256Hex } from '../lib/crypto';
import { cameTo } from '../lib/address';
import { clientIp } from '../lib/http';
import { tell } from '../lib/fellback';
import { limits } from '../lib/ratelimit';
import { DEMO_EMAIL, roleIn, teamsForUser, type KeyScope } from './accounts';
import type { AppEnv } from './middleware';
import { issueTokens, revokeToken, rotateRefresh } from './oauth-store';

/**
 * An AI app checks that every answer names the address it started from. Apps added before the move started
 * from the old one (lib/address.ts), so each of these takes the address: `base` is what the request came to,
 * or what its `resource` says.
 */
export const MCP_RESOURCE = (base = config.appUrl) => `${base}/mcp`;
export const RESOURCE_METADATA_URL = (base = config.appUrl) => `${base}/.well-known/oauth-protected-resource/mcp`;
/** The address an app named in `resource`, when it's one of ours: now, or before the move. null: not ours. */
function startedFrom(resource: string | undefined): string | null {
  if (!resource) return config.appUrl;
  const base = resource.replace(/\/+$/, '').replace(/\/mcp$/, '');
  return base === config.appUrl || config.oldOrigins.includes(base) ? base : null;
}
const CODE_TTL = 10 * 60_000;
const SCOPES: KeyScope[] = ['read', 'write'];

type AuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';
interface Client {
  client_id: string;
  name: string;
  redirect_uris: string[];
  kind: 'dcr' | 'cimd';
  auth_method: AuthMethod;
  secret_hash: string | null;
}
interface ClientRow {
  client_id: string;
  name: string;
  redirect_uris: string;
  kind: 'dcr' | 'cimd';
  auth_method: AuthMethod;
  secret_hash: string | null;
  fetched_at: number | null;
}

const BLOCKED_SCHEMES = new Set([
  'javascript',
  'data',
  'file',
  'about',
  'blob',
  'vbscript',
  'ftp',
  'ws',
  'wss',
  'mailto',
  'tel',
]);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function validRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || uri.length > 500) return false;
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (BLOCKED_SCHEMES.has(scheme)) return false;
  if (scheme === 'https') return true;
  if (scheme === 'http') return LOOPBACK.has(u.hostname);
  // Native apps (cursor://, vscode://, com.example.app:/…).
  return /^[a-z][a-z0-9+.-]*$/.test(scheme);
}

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) return false;
  return registered.some((r) => {
    try {
      const x = new URL(r);
      return (
        x.protocol === 'http:' &&
        LOOPBACK.has(x.hostname) &&
        x.hostname === u.hostname &&
        x.pathname === u.pathname &&
        x.search === u.search
      );
    } catch {
      return false;
    }
  });
}

function rowToClient(r: ClientRow): Client {
  return {
    client_id: r.client_id,
    name: r.name,
    redirect_uris: JSON.parse(r.redirect_uris),
    kind: r.kind,
    auth_method: r.auth_method,
    secret_hash: r.secret_hash,
  };
}

/** Client ID metadata document: the client_id is an https URL that serves the client's details. */
async function loadCimd(url: string): Promise<Client | null> {
  const row = await db.get<ClientRow>('SELECT * FROM oauth_clients WHERE client_id = ?', url);
  if (row && (row.fetched_at ?? 0) > Date.now() - 86_400_000) return rowToClient(row);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.pathname === '/' || u.hash || u.username || u.password) return null;
  try {
    const res = await safeFetch(url, { timeoutMs: 5000, maxBytes: 20_000 });
    if (res.status !== 200) return row ? rowToClient(row) : null;
    const doc = JSON.parse(res.text) as { client_id?: string; client_name?: string; redirect_uris?: unknown };
    if (doc.client_id !== url || !Array.isArray(doc.redirect_uris)) return null;
    const uris = doc.redirect_uris.map(String).filter(validRedirect).slice(0, 10);
    if (!uris.length) return null;
    const name = String(doc.client_name || u.hostname).slice(0, 80);
    await db.run(
      `INSERT INTO oauth_clients (client_id, name, redirect_uris, kind, created_at, auth_method, fetched_at) VALUES (?, ?, ?, 'cimd', ?, 'none', ?)
       ON CONFLICT(client_id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = excluded.fetched_at`,
      url,
      name,
      JSON.stringify(uris),
      Date.now(),
      Date.now(),
    );
    return { client_id: url, name, redirect_uris: uris, kind: 'cimd', auth_method: 'none', secret_hash: null };
  } catch (e) {
    // What we read the day before still stands in, if we have it.
    tell("[oauth] reading an app's sign-in details", url, e);
    return row ? rowToClient(row) : null;
  }
}

export async function loadClient(clientId: string): Promise<Client | null> {
  if (!clientId || clientId.length > 300) return null;
  if (clientId.startsWith('https://')) return loadCimd(clientId);
  const row = await db.get<ClientRow>("SELECT * FROM oauth_clients WHERE client_id = ? AND kind = 'dcr'", clientId);
  return row ? rowToClient(row) : null;
}

/** Dynamic client registration (RFC 7591). */
async function registerClient(
  input: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) {
    return {
      status: 400,
      body: {
        error: 'invalid_redirect_uri',
        error_description: 'Provide 1-10 redirect_uris (https, loopback http, or an app scheme).',
      },
    };
  }
  const method = String(input.token_endpoint_auth_method || 'none') as AuthMethod;
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
    return {
      status: 400,
      body: {
        error: 'invalid_client_metadata',
        error_description: 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic',
      },
    };
  }
  const grants = Array.isArray(input.grant_types)
    ? input.grant_types.map(String)
    : ['authorization_code', 'refresh_token'];
  if (grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token')) {
    return {
      status: 400,
      body: {
        error: 'invalid_client_metadata',
        error_description: 'Only authorization_code and refresh_token grants are supported',
      },
    };
  }
  const clientId = 'rtc_' + randomToken(16);
  const secret = method === 'none' ? null : 'rtcs_' + randomToken(32);
  const name =
    String(input.client_name || 'AI app')
      .replace(/[\u0000-\u001f]/g, '')
      .slice(0, 80) || 'AI app';
  const now = Date.now();
  await db.run(
    'INSERT INTO oauth_clients (client_id, name, redirect_uris, kind, created_at, auth_method, secret_hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
    clientId,
    name,
    JSON.stringify(uris),
    'dcr',
    now,
    method,
    secret ? sha256Hex(secret) : null,
  );
  return {
    status: 201,
    body: {
      client_id: clientId,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(now / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
      scope: SCOPES.join(' '),
    },
  };
}

function pkceS256(verifier: string): string {
  return new Bun.CryptoHasher('sha256').update(verifier).digest('base64url');
}

/** Purge expired codes and registered apps that were never used (called from the hourly cleanup). */
export async function purgeOAuth(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM oauth_codes WHERE expires_at < ?', now - 86_400_000);
  await db.run(
    `DELETE FROM oauth_clients WHERE kind = 'dcr' AND created_at < ? AND last_used_at IS NULL
     AND client_id NOT IN (SELECT DISTINCT client_id FROM oauth_tokens)`,
    now - 30 * 86_400_000,
  );
  await db.run(
    'DELETE FROM oauth_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)',
    now - 86_400_000,
    now - 7 * 86_400_000,
  );
}

// Metadata (public, CORS-open)

function protectedResourceMetadata(base = config.appUrl) {
  return {
    resource: MCP_RESOURCE(base),
    authorization_servers: [base],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'RankTape',
    resource_documentation: `${config.appUrl}/docs/mcp`,
  };
}

function authServerMetadata(base = config.appUrl) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

export const wellKnownRoutes = new Hono();
wellKnownRoutes.options('*', (c) => c.body(null, 204, cors));
wellKnownRoutes.get('/oauth-protected-resource', (c) => c.json(protectedResourceMetadata(cameTo(c)), 200, cors));
wellKnownRoutes.get('/oauth-protected-resource/mcp', (c) => c.json(protectedResourceMetadata(cameTo(c)), 200, cors));
wellKnownRoutes.get('/oauth-authorization-server', (c) => c.json(authServerMetadata(cameTo(c)), 200, cors));
wellKnownRoutes.get('/oauth-authorization-server/*', (c) => c.json(authServerMetadata(cameTo(c)), 200, cors));

// Endpoints

async function readParams(c: Context): Promise<Record<string, string>> {
  const ct = c.req.header('content-type') || '';
  const text = await c.req.text();
  if (text.length > 16_000) return {};
  if (ct.includes('application/json')) {
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

function tokenError(c: Context, error: string, description: string, status: 400 | 401 = 400) {
  return c.json({ error, error_description: description }, status, { ...cors, 'Cache-Control': 'no-store' });
}

/** Client authentication at the token endpoint (public clients send only their client_id). */
async function authClient(c: Context, p: Record<string, string>): Promise<Client | null> {
  let id = p.client_id;
  let secret = p.client_secret;
  const basic = c.req.header('authorization');
  if (basic && /^basic\s+/i.test(basic)) {
    try {
      const [u, s] = atob(basic.replace(/^basic\s+/i, '')).split(':');
      id = decodeURIComponent(u ?? '');
      secret = decodeURIComponent(s ?? '');
    } catch {
      return null;
    }
  }
  const client = await loadClient(id ?? '');
  if (!client) return null;
  if (client.auth_method !== 'none') {
    if (!secret || !client.secret_hash || !safeEqual(sha256Hex(secret), client.secret_hash)) return null;
  }
  return client;
}

export const oauthRoutes = new Hono<AppEnv>();
oauthRoutes.options('*', (c) => c.body(null, 204, cors));

oauthRoutes.post('/register', async (c) => {
  if (!limits.oauthRegister.take('reg:' + clientIp(c)))
    return c.json({ error: 'slow_down', error_description: 'Too many registrations' }, 429, cors);
  const p = await c.req.json().catch(() => null);
  if (!p || typeof p !== 'object')
    return c.json({ error: 'invalid_client_metadata', error_description: 'Send JSON' }, 400, cors);
  const r = await registerClient(p as Record<string, unknown>);
  return c.json(r.body, r.status as 201 | 400, cors);
});

oauthRoutes.post('/token', async (c) => {
  if (!limits.api.take('oauth-token:' + clientIp(c))) return tokenError(c, 'slow_down', 'Too many requests');
  const p = await readParams(c);
  const client = await authClient(c, p);
  if (!client) return tokenError(c, 'invalid_client', 'Unknown client or wrong client secret', 401);
  await db.run('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?', Date.now(), client.client_id);

  if (p.grant_type === 'authorization_code') {
    const row = await db.get<{
      client_id: string;
      user_id: string;
      team_id: string;
      scope: KeyScope;
      redirect_uri: string;
      code_challenge: string;
      resource: string | null;
      expires_at: number;
      used_at: number | null;
      family: string | null;
    }>('SELECT * FROM oauth_codes WHERE code_hash = ?', sha256Hex(p.code || ''));
    if (!row || row.client_id !== client.client_id) return tokenError(c, 'invalid_grant', 'Unknown authorization code');
    if (row.used_at) {
      // A replayed code: revoke whatever it produced.
      if (row.family)
        await db.run(
          'UPDATE oauth_tokens SET revoked_at = ? WHERE family = ? AND revoked_at IS NULL',
          Date.now(),
          row.family,
        );
      return tokenError(c, 'invalid_grant', 'This code was already used');
    }
    if (row.expires_at < Date.now()) return tokenError(c, 'invalid_grant', 'This code expired. Try connecting again.');
    if (p.redirect_uri && p.redirect_uri !== row.redirect_uri)
      return tokenError(c, 'invalid_grant', 'redirect_uri does not match');
    const verifier = p.code_verifier || '';
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier) || !safeEqual(pkceS256(verifier), row.code_challenge))
      return tokenError(c, 'invalid_grant', 'PKCE verification failed');
    if (!startedFrom(p.resource)) return tokenError(c, 'invalid_target', 'Unknown resource');
    if (!(await roleIn(row.team_id, row.user_id)))
      return tokenError(c, 'invalid_grant', 'You no longer have access to that workspace');
    const family = randomToken(12);
    const used = await db.run(
      'UPDATE oauth_codes SET used_at = ?, family = ? WHERE code_hash = ? AND used_at IS NULL',
      Date.now(),
      family,
      sha256Hex(p.code || ''),
    );
    if (!used.changes) return tokenError(c, 'invalid_grant', 'This code was already used');
    const t = await issueTokens(
      { clientId: client.client_id, userId: row.user_id, teamId: row.team_id, scope: row.scope },
      family,
    );
    return c.json({ ...t, token_type: 'Bearer' }, 200, { ...cors, 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  }

  if (p.grant_type === 'refresh_token') {
    const t = await rotateRefresh(p.refresh_token || '', client.client_id);
    if (!t) return tokenError(c, 'invalid_grant', 'This refresh token is invalid, expired or was already used');
    return c.json({ ...t, token_type: 'Bearer' }, 200, { ...cors, 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  }
  return tokenError(c, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
});

oauthRoutes.post('/revoke', async (c) => {
  const p = await readParams(c);
  if (p.token && p.token.length < 200) await revokeToken(p.token);
  return c.body(null, 200, cors);
});

// authorize (consent screen)

interface AuthRequest {
  client: Client;
  redirectUri: string;
  state: string;
  challenge: string;
  scope: KeyScope;
  resource: string;
  /** the address the app started from, which the answer must name */
  issuer: string;
}

type Checked = { ok: true; req: AuthRequest } | { ok: false; fatal: string } | { ok: false; redirect: string };

async function checkAuthRequest(q: Record<string, string | undefined>): Promise<Checked> {
  const client = await loadClient(q.client_id || '');
  if (!client)
    return { ok: false, fatal: 'This app is not registered. Remove the connection in your AI app and add it again.' };
  const redirectUri = q.redirect_uri || (client.redirect_uris.length === 1 ? client.redirect_uris[0]! : '');
  if (!redirectUri || !redirectMatches(client.redirect_uris, redirectUri))
    return { ok: false, fatal: 'The return address of this app does not match its registration.' };
  const state = (q.state || '').slice(0, 1000);
  const issuer = startedFrom(q.resource);
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set('error', error);
    u.searchParams.set('error_description', description);
    if (state) u.searchParams.set('state', state);
    u.searchParams.set('iss', issuer ?? config.appUrl);
    return { ok: false as const, redirect: u.toString() };
  };
  if (q.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported');
  if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge))
    return back('invalid_request', 'PKCE with S256 is required');
  if (!issuer) return back('invalid_target', 'Unknown resource');
  const scopes = (q.scope || 'read').split(/\s+/).filter(Boolean);
  if (scopes.some((s) => !SCOPES.includes(s as KeyScope))) return back('invalid_scope', 'Scopes are read and write');
  return {
    ok: true,
    req: {
      client,
      redirectUri,
      state,
      challenge: q.code_challenge,
      scope: scopes.includes('write') ? 'write' : 'read',
      resource: q.resource || MCP_RESOURCE(),
      issuer,
    },
  };
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function page(c: Context, title: string, body: string, nonce: string, status: 200 | 400 = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · RankTape</title><link rel="icon" href="${FAVICON}">
<style>
:root{color-scheme:light dark;--page:#f5f5f3;--card:#fff;--sunken:#f3f3f1;--ink:#0b0d0c;--on:#fff;--muted:#565b58;--axis:#dfe1dd;--fold:#12c96a;--bad:#c8352b}
@media (prefers-color-scheme:dark){:root{--page:#151515;--card:#202020;--sunken:#191919;--ink:#f3f3f3;--on:#151515;--muted:#ababab;--axis:#3d3d3d;--bad:#ff7a70}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 20px;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:440px}.brand{display:flex;justify-content:center;margin-bottom:28px;color:var(--ink)}
.card{background:var(--card);border-radius:20px;padding:28px 24px}
h1{font-size:26px;line-height:1.15;letter-spacing:-.03em;font-weight:600;margin:0;text-align:center;text-wrap:balance;overflow-wrap:anywhere}
p{margin:8px 0 0;color:var(--muted);text-align:center;text-wrap:balance}.app{color:var(--ink);font-weight:600}.host{color:var(--muted)}
form{margin-top:24px}label.name{display:block;color:var(--muted);margin:16px 0 6px}
[hidden]{display:none!important}.six{height:64px!important;text-align:center;font-size:30px!important;font-weight:600!important;letter-spacing:.24em;font-variant-numeric:tabular-nums}
select,input:not([type=radio]){width:100%;height:48px;padding:0 14px;border:0;border-radius:12px;background:var(--sunken);color:var(--ink);font:inherit}
select:focus-visible,input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.one{display:flex;align-items:center;min-height:48px;padding:0 14px;border-radius:12px;background:var(--sunken);font-weight:600;overflow-wrap:anywhere}
.opts{display:grid;gap:4px;margin-top:12px}.opt{display:flex;gap:12px;align-items:flex-start;border-radius:12px;padding:12px 14px;cursor:pointer}.opt:has(:checked){background:var(--sunken)}
.opt input{appearance:none;flex:none;width:20px;height:20px;margin:2px 0 0;border-radius:50%;box-shadow:inset 0 0 0 2px var(--axis);cursor:pointer}.opt input:checked{box-shadow:inset 0 0 0 6px var(--ink)}
.opt b{display:block;font-weight:600}.opt span{color:var(--muted)}
.go{margin-top:20px}button.main,.btn{display:grid;place-items:center;width:100%;min-height:52px;padding:0 18px;border:0;border-radius:16px;background:var(--ink);color:var(--on);font:inherit;font-size:17px;font-weight:500;cursor:pointer;text-decoration:none}
.btn.quiet{background:var(--sunken);color:var(--ink)}.link{display:block;margin:10px auto 0;padding:10px 16px;border:0;background:none;color:var(--muted);font:inherit;font-weight:500;cursor:pointer}.link:hover{color:var(--ink)}
.or{margin:14px 0;text-align:center;color:var(--muted)}.foot{margin-top:18px;font-size:15px}.warn{color:var(--ink)}
#msg{min-height:24px;margin-top:12px;text-align:center}
.pull{--pull-track:var(--sunken);--pull-tape:var(--ink);--pull-on:var(--on);--pull-fold:var(--fold);--pull-say:var(--muted);--pull-ground:var(--card)}
${PULL_CSS}
</style></head><body><main><div class="brand">${wordmarkSvg(26)}</div>${body}</main></body></html>`;
  return c.html(html, status, {
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
}

function appLabel(client: Client): string {
  return `${esc(client.name)}`;
}

/**
 * The app's own web address, when it proved it by publishing its details there. A name alone is only what it
 * calls itself.
 */
const provenHost = (client: Client): string =>
  client.kind === 'cimd' ? `<p class="host">${esc(new URL(client.client_id).hostname)}</p>` : '';

function returnHost(uri: string): string {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : `the ${u.protocol.replace(':', '')} app`;
  } catch {
    return 'the app';
  }
}

oauthRoutes.get('/authorize', async (c) => {
  const nonce = randomToken(12);
  const q = c.req.query();
  const checked = await checkAuthRequest(q);
  if (!checked.ok) {
    if ('redirect' in checked) return c.redirect(checked.redirect, 302);
    return page(
      c,
      'Cannot connect',
      `<div class="card"><h1>This can't connect</h1><p>${esc(checked.fatal)}</p></div>`,
      nonce,
      400,
    );
  }
  const { req } = checked;
  const p = c.get('principal');
  const here = new URL(c.req.url);
  const next = here.pathname + here.search;

  if (!p || p.kind !== 'user') {
    // Email first. Google after it, and while Google is still checking us (config.google.checked) the page
    // says so before it does.
    const google = googleEnabled()
      ? `<div class="or">or</div><a class="btn quiet" href="/api/auth/google?next=${encodeURIComponent(next)}">Continue with Google</a>${config.google.checked ? '' : '<p class="foot">Google is still checking RankTape, so it may show a warning first. Your email works right away.</p>'}`
      : '';
    return page(
      c,
      'Sign in',
      `<div class="card"><h1>Sign in to connect ${appLabel(req.client)}</h1>${provenHost(req.client)}
<form id="login"><label class="name" for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
<label class="name" for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
<div class="go"><button class="main" type="submit">Sign in</button></div>${canEmail() ? '<button class="link" type="button" id="magic">Email me a code instead</button>' : ''}${google}</form>
<form id="code" hidden><p id="sent"></p><label class="name" for="six">The six numbers</label><input id="six" name="six" inputmode="numeric" autocomplete="one-time-code" maxlength="12" class="six">
<button class="link" type="button" id="back">Another way in</button></form>
<div id="msg" role="status"></div></div>
<script nonce="${nonce}">
const f=document.getElementById('login'),m=document.getElementById('msg'),next=${JSON.stringify(next)};
async function post(url,body){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),credentials:'same-origin'});return [r.ok,await r.json().catch(()=>({}))]}
f.addEventListener('submit',async e=>{e.preventDefault();m.textContent='Signing in…';const [ok,j]=await post('/api/auth/login',{email:f.email.value,password:f.password.value});if(ok)location.reload();else m.textContent=j.error||'Could not sign in'});
const k=document.getElementById('code'),six=document.getElementById('six'),g=document.getElementById('magic');
const turn=on=>{f.hidden=on;k.hidden=!on;m.textContent='';if(on){six.value='';six.focus()}};
if(g)g.addEventListener('click',async()=>{if(!f.email.value){m.textContent='Type your email first';return}m.textContent='Sending…';const [ok,j]=await post('/api/auth/magic',{email:f.email.value,next});if(ok||j.code==='sent_already'){document.getElementById('sent').textContent='We sent six numbers to '+f.email.value;turn(true)}else m.textContent=j.error||'Could not send it'});
document.getElementById('back').addEventListener('click',()=>turn(false));
k.addEventListener('submit',e=>e.preventDefault());
six.addEventListener('input',async()=>{const v=six.value.replace(/\\D/g,'');if(v.length!==6||six.readOnly)return;six.readOnly=true;m.textContent='';const [ok,j]=await post('/api/auth/code',{code:v});if(ok)return location.reload();six.readOnly=false;six.value='';m.textContent=j.error||'Not that one. Look again?'});
</script>`,
      nonce,
    );
  }

  const teams = await teamsForUser(p.user.id);
  if (!teams.length) {
    return page(
      c,
      'No workspace',
      `<div class="card"><h1>Add your website first</h1><p>Then connect this app again.</p><div class="go"><a class="btn" href="/">Open RankTape</a></div></div>`,
      nonce,
    );
  }
  const hidden = Object.entries({
    client_id: req.client.client_id,
    redirect_uri: req.redirectUri,
    state: req.state,
    code_challenge: req.challenge,
    code_challenge_method: 'S256',
    response_type: 'code',
    resource: req.resource,
  })
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('');
  // One workspace: nothing to choose, so it is said, not asked.
  const team =
    teams.length === 1
      ? `<input type="hidden" name="team_id" value="${esc(teams[0]!.id)}"><div class="one">${esc(teams[0]!.name)}</div>`
      : `<select id="team" name="team_id" aria-label="Workspace">${teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>`;
  const unproven =
    req.client.kind === 'dcr'
      ? `<p class="foot warn">Only go on if you just added RankTape in that app yourself.</p>`
      : '';
  const name = appLabel(req.client);
  return page(
    c,
    'Allow access',
    `<div class="card"><h1>Let ${name} see your numbers?</h1>${provenHost(req.client)}
<form method="post" action="/oauth/authorize" id="ask">${hidden}${team}
<div class="opts" role="radiogroup" aria-label="What it may do"><label class="opt"><input type="radio" name="scope" value="read"${req.scope === 'read' ? ' checked' : ''}><div><b>Look only</b><span>It reads your reports.</span></div></label>
<label class="opt"><input type="radio" name="scope" value="write"${req.scope === 'write' ? ' checked' : ''}><div><b>Look and add</b><span>It can also make links, goals and notes.</span></div></label></div>
<div class="go">${pullHtml({ say: 'Pull to allow', word: 'Allowed', id: 'allow' })}</div>
<noscript><button class="main" type="submit" name="decision" value="allow">Allow</button><style>#allow{display:none}</style></noscript>
<button class="link" type="submit" name="decision" value="deny">Cancel</button>
</form></div>${unproven}<p class="foot">You are ${esc(p.user.email)}, and you go back to ${esc(returnHost(req.redirectUri))}.<br>Disconnect any time in Settings, AI apps.</p>
<script nonce="${nonce}">
const ask=document.getElementById('ask');
(${pullTape.toString()})(document.getElementById('allow'),()=>{const d=document.createElement('input');d.type='hidden';d.name='decision';d.value='allow';ask.append(d);setTimeout(()=>ask.submit(),260)});
</script>`,
    nonce,
  );
});

oauthRoutes.post('/authorize', async (c) => {
  const nonce = randomToken(12);
  const p = c.get('principal');
  const form = await readParams(c);
  const checked = await checkAuthRequest(form);
  if (!checked.ok) {
    if ('redirect' in checked) return c.redirect(checked.redirect, 303);
    return page(
      c,
      'Cannot connect',
      `<div class="card"><h1>This can't connect</h1><p>${esc(checked.fatal)}</p></div>`,
      nonce,
      400,
    );
  }
  const { req } = checked;
  const back = new URL(req.redirectUri);
  if (req.state) back.searchParams.set('state', req.state);
  back.searchParams.set('iss', req.issuer);
  if (!p || p.kind !== 'user')
    return page(
      c,
      'Sign in',
      `<div class="card"><h1>You were signed out</h1><p>Go back to your AI app and connect again.</p></div>`,
      nonce,
      400,
    );
  if (form.decision !== 'allow') {
    back.searchParams.set('error', 'access_denied');
    back.searchParams.set('error_description', 'The user cancelled');
    return c.redirect(back.toString(), 303);
  }
  const teamId = form.team_id || '';
  if (!(await roleIn(teamId, p.user.id)))
    return page(
      c,
      'Cannot connect',
      `<div class="card"><h1>This can't connect</h1><p>You are not a member of that workspace.</p></div>`,
      nonce,
      400,
    );
  const scope: KeyScope = form.scope === 'write' && p.user.email !== DEMO_EMAIL ? 'write' : 'read';
  const code = randomToken(32);
  await db.run(
    'INSERT INTO oauth_codes (code_hash, client_id, user_id, team_id, scope, redirect_uri, code_challenge, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    sha256Hex(code),
    req.client.client_id,
    p.user.id,
    teamId,
    scope,
    req.redirectUri,
    req.challenge,
    req.resource,
    Date.now() + CODE_TTL,
  );
  back.searchParams.set('code', code);
  return c.redirect(back.toString(), 303);
});
