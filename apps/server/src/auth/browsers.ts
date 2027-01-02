import { getCookie, setCookie } from 'hono/cookie';
import { deviceWords } from './where';
import { config } from '../config';
import { db } from '../db/app';
import { placeWords } from '../letters/door';
import { randomToken, sha256Hex } from '../lib/crypto';
import { clearKeyCache, consumeToken, createToken, deleteUserSessions, forgetSessions, type User } from './accounts';
import type { Ctx } from './middleware';

/**
 * Is this a browser the person has signed in with before? Each browser is given a random name in a cookie of
 * its own, and we keep its fingerprint per person. It opens nothing: it only decides whether a sign-in is
 * worth a letter ("Was this you?"), so people hear about a stranger and never about themselves.
 */
const COOKIE = 'rt_b';
const YEAR = 365 * 86_400_000;

/** The name this browser goes by, or a new one for it (meetBrowser hands it over). */
export function nameOf(c: Ctx): string {
  const name = getCookie(c, COOKIE);
  return name && name.length >= 20 && name.length <= 80 ? name : randomToken(24);
}
/** What we keep of it. */
export const printOf = (name: string): string => sha256Hex(name);

export async function meetBrowser(c: Ctx, name: string, userId: string): Promise<{ first: boolean; known: boolean }> {
  setCookie(c, COOKIE, name, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: config.appUrl.startsWith('https://'),
    path: '/',
    maxAge: 365 * 86_400,
  });
  const print = printOf(name);
  const now = Date.now();
  const before = await db.get<{ n: number; mine: number }>(
    'SELECT count(*) AS n, count(*) FILTER (WHERE browser = ?) AS mine FROM known_browsers WHERE user_id = ?',
    print,
    userId,
  );
  await db.run(
    'INSERT INTO known_browsers (user_id, browser, first_at, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, browser) DO UPDATE SET seen_at = excluded.seen_at',
    userId,
    print,
    now,
    now,
  );
  return { first: Number(before?.n ?? 0) === 0, known: Number(before?.mine ?? 0) > 0 };
}

export async function purgeBrowsers(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM known_browsers WHERE seen_at < ?', now - YEAR);
}

// where someone is signed in

export interface SignedIn {
  id: string;
  /** "Chrome on macOS" */
  device: string;
  /** "Surat, India", as near as its address says */
  place: string;
  created_at: number;
  seen_at: number;
  here: boolean;
}

export async function signedIn(userId: string, token: string): Promise<SignedIn[]> {
  const here = sha256Hex(token);
  const rows = await db.all<{
    id_hash: string;
    ua: string | null;
    city: string | null;
    country: string | null;
    created_at: number;
    last_seen_at: number;
  }>(
    'SELECT id_hash, ua, city, country, created_at, last_seen_at FROM auth_sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50',
    userId,
    Date.now(),
  );
  return rows
    .map((r) => ({
      id: r.id_hash.slice(0, 16),
      device: deviceWords(r.ua ?? ''),
      place: placeWords(r.city, r.country),
      created_at: Number(r.created_at),
      seen_at: Number(r.last_seen_at),
      here: r.id_hash === here,
    }))
    .sort((a, b) => Number(b.here) - Number(a.here));
}

export async function signOut(userId: string, short: string): Promise<boolean> {
  if (!/^[0-9a-f]{16}$/.test(short)) return false;
  const { changes } = await db.run(
    'DELETE FROM auth_sessions WHERE user_id = ? AND left(id_hash, 16) = ?',
    userId,
    short,
  );
  forgetSessions(userId);
  return changes > 0;
}

// "It wasn't me"

/** The button in a letter about something that changed. It works for a week: people read such mail late. */
export const notMeToken = (user: User, since = Date.now()): Promise<string> =>
  createToken('not_me', 7 * 86_400_000, { userId: user.id, email: user.email, data: { since } });

/**
 * Put the account back in the hands of whoever reads its inbox: every browser out, the password off, and gone
 * with it whatever was added from that moment on (passkeys, keys, connected apps), which a stranger would
 * have left behind to come back through.
 */
export async function lockToInbox(token: string): Promise<{ userId: string; email: string } | null> {
  const t = await consumeToken<{ since: number }>('not_me', token);
  if (!t?.userId || !t.email) return null;
  // A minute before: the thing itself was written just ahead of its letter.
  const since = Number(t.data?.since ?? 0) - 60_000;
  const now = Date.now();
  await db.tx(async () => {
    await db.run('UPDATE users SET password_hash = NULL WHERE id = ?', t.userId);
    await db.run('DELETE FROM passkeys WHERE user_id = ? AND created_at >= ?', t.userId, since);
    await db.run('DELETE FROM known_browsers WHERE user_id = ?', t.userId);
    await db.run(
      'UPDATE api_keys SET revoked_at = ? WHERE created_by = ? AND created_at >= ? AND revoked_at IS NULL',
      now,
      t.userId,
      since,
    );
    await db.run(
      'UPDATE oauth_tokens SET revoked_at = ? WHERE user_id = ? AND created_at >= ? AND revoked_at IS NULL',
      now,
      t.userId,
      since,
    );
    // Links and codes still waiting in the air for this person end too.
    await db.run(
      "UPDATE auth_tokens SET used_at = ? WHERE used_at IS NULL AND ((kind = 'magic' AND email = ?) OR (kind IN ('reset', 'passkey') AND user_id = ?))",
      now,
      t.email,
      t.userId,
    );
  });
  await deleteUserSessions(t.userId);
  clearKeyCache();
  return { userId: t.userId, email: t.email };
}
