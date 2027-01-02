import { db } from '../db/app';
import { randomToken, sha256Hex } from '../lib/crypto';
import { markAi } from '../lib/presence';
import type { KeyScope } from './accounts';
import { aiOfApp } from './ai-apps';

const ACCESS_TTL = 3600_000;
const REFRESH_TTL = 60 * 86_400_000;

export interface OAuthGrant {
  clientId: string;
  userId: string;
  teamId: string;
  scope: KeyScope;
}

export async function issueTokens(
  g: OAuthGrant,
  family = randomToken(12),
): Promise<{ access_token: string; refresh_token: string; expires_in: number; scope: string }> {
  const access = 'rtat_' + randomToken(32);
  const refresh = 'rtrt_' + randomToken(32);
  const now = Date.now();
  const ins =
    'INSERT INTO oauth_tokens (token_hash, kind, family, client_id, user_id, team_id, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
  await db.run(
    ins,
    sha256Hex(access),
    'access',
    family,
    g.clientId,
    g.userId,
    g.teamId,
    g.scope,
    now,
    now + ACCESS_TTL,
  );
  await db.run(
    ins,
    sha256Hex(refresh),
    'refresh',
    family,
    g.clientId,
    g.userId,
    g.teamId,
    g.scope,
    now,
    now + REFRESH_TTL,
  );
  return { access_token: access, refresh_token: refresh, expires_in: ACCESS_TTL / 1000, scope: g.scope };
}

interface TokenRow {
  kind: string;
  family: string;
  client_id: string;
  user_id: string;
  team_id: string;
  scope: KeyScope;
  expires_at: number;
  revoked_at: number | null;
}

/** Validate an access token from an Authorization header. */
export async function authOAuthToken(raw: string): Promise<OAuthGrant | null> {
  if (!raw.startsWith('rtat_') || raw.length > 120) return null;
  // An AI connected by a paused person stops working until they're turned back on.
  const row = await db.get<TokenRow & { paused: number | null }>(
    'SELECT t.*, u.suspended_at AS paused FROM oauth_tokens t LEFT JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?',
    sha256Hex(raw),
  );
  const now = Date.now();
  if (!row || row.kind !== 'access' || row.revoked_at || row.expires_at < now || row.paused) return null;
  markAi(row.team_id, { at: now, userId: row.user_id, via: row.client_id, kind: 'oauth' });
  return { clientId: row.client_id, userId: row.user_id, teamId: row.team_id, scope: row.scope };
}

/**
 * How long a spent refresh token still renews. An answer can get lost on the way (Claude waits 30 seconds for
 * one, then asks again with the token it has), and an app can renew twice at once. Without this, both looked
 * like theft and the owner was signed out of their AI for nothing.
 */
export const RENEW_AGAIN_MS = 60_000;

const endFamily = (family: string) =>
  db.run('UPDATE oauth_tokens SET revoked_at = ? WHERE family = ? AND revoked_at IS NULL', Date.now(), family);

/**
 * Refresh-token rotation: each refresh token works once. If an old one is reused later than RENEW_AGAIN_MS (a
 * sign of theft), the whole family of tokens is revoked. A disconnected app never comes back this way: a
 * spent token renews only while the sign-in has another live one.
 */
export async function rotateRefresh(raw: string, clientId: string): Promise<ReturnType<typeof issueTokens> | null> {
  const hash = sha256Hex(raw);
  const row = await db.get<TokenRow>('SELECT * FROM oauth_tokens WHERE token_hash = ?', hash);
  if (!row || row.kind !== 'refresh' || row.client_id !== clientId) return null;
  if (row.revoked_at && Date.now() - row.revoked_at > RENEW_AGAIN_MS) {
    await endFamily(row.family);
    return null;
  }
  if (row.expires_at < Date.now()) return null;
  // The new pair first, then the old token is spent: whoever finds it spent also finds the live one that took
  // its place.
  const fresh = await issueTokens(
    { clientId: row.client_id, userId: row.user_id, teamId: row.team_id, scope: row.scope },
    row.family,
  );
  const spent = await db.run(
    'UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
    Date.now(),
    hash,
  );
  if (spent.changes) return fresh;
  const other = await db.get(
    "SELECT 1 AS live FROM oauth_tokens WHERE family = ? AND kind = 'refresh' AND revoked_at IS NULL AND token_hash <> ?",
    row.family,
    sha256Hex(fresh.refresh_token),
  );
  if (other) return fresh;
  await endFamily(row.family);
  return null;
}

export async function revokeToken(raw: string): Promise<void> {
  const row = await db.get<TokenRow>('SELECT * FROM oauth_tokens WHERE token_hash = ?', sha256Hex(raw));
  if (row) await endFamily(row.family);
}

/**
 * Apps connected to a workspace (Settings → Connect AI). Each sign-in is one family of tokens; the refresh
 * token rotates on each use, so the newest one says when the app last came back, and the oldest one in the
 * family says when it was first connected.
 */
export async function listGrants(teamId: string) {
  const rows = await db.all<{
    family: string;
    client_id: string;
    name: string;
    redirect_uris: string | null;
    user_id: string;
    scope: string;
    created_at: number;
    used_at: number;
  }>(
    `SELECT t.family, min(t.client_id) AS client_id, min(COALESCE(c.name, t.client_id)) AS name, min(c.redirect_uris) AS redirect_uris, min(t.user_id) AS user_id, min(t.scope) AS scope,
       (SELECT min(f.created_at) FROM oauth_tokens f WHERE f.family = t.family) AS created_at, max(t.created_at) AS used_at
       FROM oauth_tokens t LEFT JOIN oauth_clients c ON c.client_id = t.client_id
       WHERE t.team_id = ? AND t.kind = 'refresh' AND t.revoked_at IS NULL AND t.expires_at > ?
       GROUP BY t.family ORDER BY used_at DESC`,
    teamId,
    Date.now(),
  );
  return rows.map(({ redirect_uris, ...g }) => ({ ...g, ai: aiOfApp(g.name, redirect_uris ?? '') }));
}

export async function revokeGrant(teamId: string, family: string): Promise<void> {
  await db.run(
    'UPDATE oauth_tokens SET revoked_at = ? WHERE team_id = ? AND family = ? AND revoked_at IS NULL',
    Date.now(),
    teamId,
    family,
  );
}
