import { createHash, createSign } from 'node:crypto';
import { config } from '../config';
import { randomToken } from './crypto';

/**
 * Google OAuth helpers: "Sign in with Google" and the Search Console connection share them. Dormant until
 * GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are set.
 */
const GOOGLE_REDIRECT = () => `${config.appUrl}/api/auth/google/callback`;
export const googleEnabled = () => Boolean(config.google.clientId && config.google.clientSecret);

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function googleAuthUrl(opts: {
  state: string;
  challenge: string;
  scopes: string[];
  offline?: boolean;
  loginHint?: string;
}): string {
  const q = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: GOOGLE_REDIRECT(),
    response_type: 'code',
    scope: ['openid', 'email', 'profile', ...opts.scopes].join(' '),
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
    include_granted_scopes: 'true',
    prompt: opts.offline ? 'consent select_account' : 'select_account',
  });
  if (opts.offline) q.set('access_type', 'offline');
  if (opts.loginHint) q.set('login_hint', opts.loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
}

export async function googleExchange(
  code: string,
  verifier: string,
  fetcher: typeof fetch = fetch,
): Promise<GoogleTokens> {
  const res = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      code_verifier: verifier,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: GOOGLE_REDIRECT(),
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google sign-in failed (${res.status})`);
  return (await res.json()) as GoogleTokens;
}

export async function googleRefresh(refreshToken: string, fetcher: typeof fetch = fetch): Promise<GoogleTokens> {
  const res = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google token refresh failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as GoogleTokens;
}

export async function googleUser(
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<{ sub: string; email: string; email_verified: boolean; name?: string }> {
  const res = await fetcher('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Could not read your Google profile (${res.status})`);
  return (await res.json()) as { sub: string; email: string; email_verified: boolean; name?: string };
}

// service account

/**
 * A Google identity that belongs to this server. A customer adds its address as a user of their Search
 * Console property, and that's the whole connection: no consent screen, and no Google review of RankTape
 * needed.
 */
interface ServiceAccount {
  client_email: string;
  private_key: string;
}

let parsed: { raw: string; account: ServiceAccount | null } | null = null;

export function serviceAccount(raw = config.google.serviceAccount): ServiceAccount | null {
  if (!raw) return null;
  if (parsed?.raw === raw) return parsed.account;
  let account: ServiceAccount | null = null;
  for (const text of [raw, Buffer.from(raw, 'base64').toString('utf8')]) {
    try {
      const j = JSON.parse(text) as Partial<ServiceAccount>;
      if (j.client_email && j.private_key) account = { client_email: j.client_email, private_key: j.private_key };
      break;
    } catch {}
  }
  if (!account) console.error('[google] GOOGLE_SERVICE_ACCOUNT_JSON could not be read');
  parsed = { raw, account };
  return account;
}

export const serviceAccountEmail = (): string | null => serviceAccount()?.client_email ?? null;

const serviceTokens = new Map<string, { token: string; exp: number }>();

/**
 * Google's way for a server to sign in as itself: a signed note, swapped for an access token good for an
 * hour.
 */
export async function serviceAccountToken(
  scope: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<string> {
  const sa = serviceAccount();
  if (!sa) throw new Error('Google Search is not switched on for this server.');
  const key = `${sa.client_email} ${scope}`;
  const hit = serviceTokens.get(key);
  if (hit && hit.exp > now + 60_000) return hit.token;
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const res = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Google refused this server's key (${res.status}).`);
  const j = (await res.json()) as { access_token: string; expires_in: number };
  serviceTokens.set(key, { token: j.access_token, exp: now + j.expires_in * 1000 });
  return j.access_token;
}
