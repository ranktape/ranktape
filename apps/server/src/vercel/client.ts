import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { integrationSecret, type Integration } from '../revenue/integrations';

/**
 * Talking to Vercel as one installation of our integration: the install's code swapped for the installation's
 * id, and an hour's token bought with it whenever a call needs one (Vercel's "short-lived access tokens").
 * The token stays in this server's memory only.
 */

export const vercelOn = (): boolean =>
  Boolean(config.vercel.clientId && config.vercel.clientSecret && config.vercel.slug);
export const VERCEL_REDIRECT = (): string => `${config.appUrl}/api/auth/vercel/callback`;
export const VERCEL_WEBHOOK = (): string => `${config.appUrl}/api/vercel/webhook`;

/** Vercel's own install page for our integration; it sends the owner back with the state we gave it. */
export const installUrl = (state: string): string =>
  `${config.vercel.site}/integrations/${encodeURIComponent(config.vercel.slug)}/new?state=${encodeURIComponent(state)}`;

/** How this module reaches Vercel (tests put a stand-in here). */
export const vercelNet = { fetch: (input: string, init?: RequestInit): Promise<Response> => fetch(input, init) };

/** The installation is gone on Vercel's side (uninstalled, or the team removed it). */
export class VercelGone extends Error {}

export interface VercelLink {
  installation: string;
  teamId: string | null;
  userId: string;
}

/** Who owns the installation: the team, or the person for a personal account. Webhooks name the same. */
export const ownerOf = (l: Pick<VercelLink, 'teamId' | 'userId'>): string => l.teamId ?? l.userId;

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

async function errorCode(res: Response): Promise<string> {
  const j = (await res.json().catch(() => ({}))) as { error?: unknown; error_description?: unknown };
  return typeof j.error === 'string' ? j.error : '';
}

/**
 * The install's `code`, swapped once for the installation's id. The token in the same answer is not used or
 * kept.
 */
export async function exchangeCode(code: string): Promise<VercelLink> {
  const res = await vercelNet.fetch(`${config.vercel.api}/v2/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({
      client_id: config.vercel.clientId,
      client_secret: config.vercel.clientSecret,
      code,
      redirect_uri: VERCEL_REDIRECT(),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const why = await errorCode(res);
    throw new Error(`Vercel didn't accept the sign-in (${res.status}${why ? `, ${why}` : ''}).`);
  }
  const j = (await res.json()) as { installation_id?: unknown; team_id?: unknown; user_id?: unknown };
  const installation = typeof j.installation_id === 'string' ? j.installation_id : '';
  const userId = typeof j.user_id === 'string' ? j.user_id : '';
  if (!/^icfg_[A-Za-z0-9]{6,64}$/.test(installation) || !userId)
    throw new Error("Vercel's answer had no installation in it.");
  return { installation, teamId: typeof j.team_id === 'string' && j.team_id ? j.team_id : null, userId };
}

const tokens = new Map<string, { token: string; exp: number }>();
const asking = new Map<string, Promise<string>>();

/** For tests, and for an installation that's gone. */
export const forgetToken = (installation: string): void => void tokens.delete(installation);

async function newToken(installation: string, now: number): Promise<string> {
  const basic = Buffer.from(`${config.vercel.clientId}:${config.vercel.clientSecret}`).toString('base64');
  const res = await vercelNet.fetch(`${config.vercel.api}/v2/oauth/access_token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ grant_type: 'client_credentials', installation_id: installation }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const code = await errorCode(res);
    if (code === 'invalid_grant') throw new VercelGone('Removed on Vercel.');
    throw new Error(`Vercel didn't give a token (${res.status}${code ? `, ${code}` : ''}).`);
  }
  const j = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof j.access_token !== 'string' || !j.access_token) throw new Error("Vercel's token answer was empty.");
  const life = Math.max(60, Math.min(3600, Number(j.expires_in) || 3600));
  tokens.set(installation, { token: j.access_token, exp: now + life * 1000 });
  return j.access_token;
}

/**
 * An hour's token for one installation: kept in memory and used until a few minutes before it ends, one ask
 * at a time.
 */
async function tokenFor(installation: string, now = Date.now()): Promise<string> {
  const hit = tokens.get(installation);
  if (hit && hit.exp - now > 5 * 60_000) return hit.token;
  let p = asking.get(installation);
  if (!p) {
    p = newToken(installation, now).finally(() => asking.delete(installation));
    asking.set(installation, p);
  }
  return p;
}

/** One call to Vercel's API as an installation, on its team when it has one. */
export async function ask<T>(
  link: VercelLink,
  path: string,
  query: Record<string, string> = {},
  send?: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown },
): Promise<{ status: number; body: T }> {
  const q = new URLSearchParams(query);
  if (link.teamId) q.set('teamId', link.teamId);
  const url = `${config.vercel.api}${path}${q.size ? `?${q}` : ''}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${await tokenFor(link.installation)}` };
  if (send?.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await vercelNet.fetch(url, {
    method: send?.method ?? 'GET',
    headers,
    body: send?.body === undefined ? undefined : JSON.stringify(send.body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) forgetToken(link.installation);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

/** The installation's id, from the encrypted row. */
export async function linkOf(i: Integration): Promise<VercelLink | null> {
  const raw = await integrationSecret(i.id);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as { installation?: unknown };
    if (typeof s.installation !== 'string') return null;
    return {
      installation: s.installation,
      teamId: (i.config.team as string | null | undefined) ?? null,
      userId: String(i.config.user ?? ''),
    };
  } catch (e) {
    console.error('[vercel] a saved installation could not be read', i.site_id, (e as Error).message);
    return null;
  }
}

/**
 * Vercel signs each delivery: HMAC-SHA1 of the raw body with our client secret, in hex, in
 * x-vercel-signature.
 */
export function signatureOk(raw: string, header: string | undefined | null, secret: string): boolean {
  if (!secret || !header) return false;
  const want = Buffer.from(createHmac('sha1', secret).update(raw, 'utf8').digest('hex'));
  const got = Buffer.from(header.trim().toLowerCase());
  return got.length === want.length && timingSafeEqual(got, want);
}
