import { createHash } from 'node:crypto';
import { createToken } from '../auth/accounts';
import { config } from '../config';
import { randomToken } from '../lib/crypto';
import { integrationFor, integrationHidden, saveIntegration, setIntegrationStatus } from '../revenue/integrations';

export interface App {
  id: string;
  name: string;
  authorize: string;
  token: string;
  scopes: string[];
  says: 'form' | 'basic' | 'nothing';
  client: () => { id: string; secret?: string } | null;
  giveBack?: (grant: Grant, client: { id: string; secret?: string }) => { url: string; init: RequestInit };
}

export interface Grant {
  access: string;
  refresh: string | null;
  until: number;
}

export class SignedOut extends Error {}

export const signinNet = { fetch: (input: string, init?: RequestInit): Promise<Response> => fetch(input, init) };

export const backUrl = (app: App): string => `${config.appUrl}/api/auth/apps/${app.id}/back`;

export interface Started {
  mode: 'app';
  app: string;
  siteId: string;
  userId: string;
  verifier: string;
}

const STATE_MS = 30 * 60_000;

export function startState(app: App, siteId: string, userId: string, verifier: string): Promise<string> {
  const data: Started = { mode: 'app', app: app.id, siteId, userId, verifier };
  return createToken('oauth_state', STATE_MS, { data });
}

export async function signInUrl(app: App, siteId: string, userId: string): Promise<string> {
  const client = app.client();
  if (!client) throw new Error(`${app.name} is not switched on for this server yet.`);
  const verifier = randomToken(48);
  const url = new URL(app.authorize);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.id,
    redirect_uri: backUrl(app),
    ...(app.scopes.length ? { scope: app.scopes.join(' ') } : {}),
    state: await startState(app, siteId, userId, verifier),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

async function askToken(app: App, fields: Record<string, string>, now: number): Promise<Grant> {
  const client = app.client();
  if (!client) throw new Error(`${app.name} is not switched on for this server yet.`);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (app.says === 'basic')
    headers.Authorization = `Basic ${Buffer.from(`${client.id}:${client.secret ?? ''}`).toString('base64')}`;
  const body = new URLSearchParams({
    ...fields,
    ...(app.says === 'basic' ? {} : { client_id: client.id }),
    ...(app.says === 'form' && client.secret ? { client_secret: client.secret } : {}),
  });
  const res = await signinNet.fetch(app.token, {
    method: 'POST',
    headers,
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const said = (await res.json().catch(() => ({}))) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    error?: unknown;
  };
  const error = typeof said.error === 'string' ? said.error.replace(/[^a-z_]/gi, '').slice(0, 40) : '';
  if (error === 'invalid_grant' || error === 'bad_refresh_token' || error === 'bad_verification_code')
    throw new SignedOut(`${app.name} no longer knows this sign-in.`);
  if (!res.ok || error || typeof said.access_token !== 'string' || !said.access_token)
    throw new Error(`${app.name} didn't give a sign-in (${res.status}${error ? `, ${error}` : ''}).`);
  const life = Number(said.expires_in);
  return {
    access: said.access_token,
    refresh: typeof said.refresh_token === 'string' && said.refresh_token ? said.refresh_token : null,
    until: now + (Number.isFinite(life) && life > 0 ? Math.min(life, 365 * 86_400) : 3600) * 1000,
  };
}

export const swapCode = (app: App, code: string, verifier: string, now = Date.now()): Promise<Grant> =>
  askToken(app, { grant_type: 'authorization_code', code, redirect_uri: backUrl(app), code_verifier: verifier }, now);

export const sealGrant = (g: Grant): { grantEnc: string } => ({ grantEnc: JSON.stringify(g) });

async function openGrant(integrationId: string): Promise<Grant | null> {
  const raw = await integrationHidden(integrationId, 'grantEnc');
  if (!raw) return null;
  const g = JSON.parse(raw) as Partial<Grant>;
  return typeof g.access === 'string'
    ? { access: g.access, refresh: g.refresh ?? null, until: Number(g.until) || 0 }
    : null;
}

const renewing = new Map<string, Promise<string>>();

async function renew(
  app: App,
  siteId: string,
  integrationId: string,
  had: Grant,
  now: number,
  wait: number,
): Promise<string> {
  try {
    if (!had.refresh) throw new SignedOut(`${app.name} signed us out.`);
    const next = await askToken(app, { grant_type: 'refresh_token', refresh_token: had.refresh }, now);
    await saveIntegration(siteId, app.id, { hidden: sealGrant({ ...next, refresh: next.refresh ?? had.refresh }) });
    return next.access;
  } catch (e) {
    if (!(e instanceof SignedOut)) throw e;
    await Bun.sleep(wait);
    const saved = await openGrant(integrationId);
    if (saved && saved.refresh !== had.refresh && saved.until - now > MARGIN_MS) return saved.access;
    await setIntegrationStatus(integrationId, 'error', `${app.name} signed us out. Connect it again.`);
    throw e;
  }
}

const MARGIN_MS = 2 * 60_000;

export async function accessFor(app: App, siteId: string, now = Date.now(), wait = 2000): Promise<string> {
  const i = await integrationFor(siteId, app.id);
  const grant = i ? await openGrant(i.id) : null;
  if (!i || !grant) throw new SignedOut(`${app.name} isn't connected.`);
  if (grant.until - now > MARGIN_MS) return grant.access;
  let p = renewing.get(i.id);
  if (!p) {
    p = renew(app, siteId, i.id, grant, now, wait).finally(() => renewing.delete(i.id));
    renewing.set(i.id, p);
  }
  return p;
}

export async function giveBack(app: App, siteId: string): Promise<boolean> {
  const i = await integrationFor(siteId, app.id);
  const grant = i ? await openGrant(i.id) : null;
  return grant ? giveBackGrant(app, grant) : true;
}

export async function giveBackGrant(app: App, grant: Grant): Promise<boolean> {
  const client = app.client();
  if (!app.giveBack || !client) return false;
  try {
    const { url, init } = app.giveBack(grant, client);
    const res = await signinNet.fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) console.error(`[signin] ${app.id} did not take a sign-in back: ${res.status}`);
    return res.ok;
  } catch (e) {
    console.error(`[signin] ${app.id} could not be told to forget a sign-in`, (e as Error).message);
    return false;
  }
}

export function hostOf(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname
      .toLowerCase()
      .replace(/^www\./, '');
  } catch {
    return '';
  }
}
