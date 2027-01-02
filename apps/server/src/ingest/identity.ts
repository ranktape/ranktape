import { db } from '../db/app';
import { sha256Hex } from '../lib/crypto';
import { tell } from '../lib/fellback';
import {
  cleanRole,
  cleanTraits,
  cleanUserId,
  identityLabel,
  looksLikeEmail,
  rolesOfTraits,
  userKey,
  USER_KEY_RE,
  type SealedIdentity,
} from '@ranktape/shared/src/identity';
import { lockBox, toB64 } from '@ranktape/shared/src/seal';

export { cleanTraits, cleanUserId, rolesOfTraits };

/**
 * Signed-in users, sealed (packages/shared/src/identity.ts says how). What this server keeps of a person:
 *  - identities: which visitor is which user fingerprint (never the app's own user id);
 *  - profiles: the fingerprint, the box only the owner's key opens, the roles (readable on purpose), an email
 *    fingerprint, and when they were first and last seen.
 * An older tracker still sends the id and details as they are: they are locked here the moment they arrive,
 * with the same key, and only the locked copy is kept. A site whose owner hasn't made a key keeps no box at
 * all.
 */

/** The same fingerprint as emailKey in packages/shared/src/identity.ts, without waiting. */
export function emailHash(email: string): string {
  return sha256Hex('email|' + email.trim().toLowerCase());
}

/**
 * A locked box as it arrives: base64url, from a one-time key and a tag (at least 82 bytes) to 12,000
 * characters.
 */
const BOX_RE = /^[A-Za-z0-9_-]{110,12000}$/;

/** What an identify hit tells us, in the only form we keep. */
interface Identity {
  /** the user's fingerprint */
  key: string;
  /** the fingerprint of their email, when there was one */
  email: string | null;
  roles: string[];
  /** locked with the owner's key; null when there is none */
  box: string | null;
}

/** Locks an id and its details with the owner's key. */
async function sealIdentity(ownerKey: string, key: string, who: SealedIdentity): Promise<string> {
  return toB64(await lockBox(ownerKey, new TextEncoder().encode(JSON.stringify(who)), identityLabel(key)));
}

/**
 * An identify hit as an Identity: sealed in the browser (uk, eh, ro, bx), or from an older tracker (uid and
 * details as they are), locked here with `ownerKey` the moment it arrives. Null when it names nobody.
 */
export async function identityOf(
  p: { uk?: unknown; eh?: unknown; ro?: unknown; bx?: unknown; uid?: unknown; p?: unknown },
  ownerKey: string | null,
): Promise<Identity | null> {
  if (typeof p.uk === 'string' && USER_KEY_RE.test(p.uk)) {
    const roles = Array.isArray(p.ro)
      ? [
          ...new Set(
            p.ro
              .slice(0, 5)
              .map(cleanRole)
              .filter((r): r is string => !!r),
          ),
        ]
      : [];
    return {
      key: p.uk,
      email: typeof p.eh === 'string' && USER_KEY_RE.test(p.eh) ? p.eh : null,
      roles,
      box: typeof p.bx === 'string' && BOX_RE.test(p.bx) ? p.bx : null,
    };
  }
  const uid = cleanUserId(p.uid);
  if (!uid) return null;
  const traits = cleanTraits(p.p);
  const key = await userKey(uid);
  return {
    key,
    email: looksLikeEmail(traits.email) ? emailHash(traits.email) : null,
    roles: rolesOfTraits(traits),
    box: ownerKey ? await sealIdentity(ownerKey, key, { id: uid, traits }) : null,
  };
}

const cache = new Map<string, string>();
const roleCache = new Map<string, string[]>();
const rolesOf = (s: string | null | undefined) => (s ? s.split(',').filter(Boolean) : []);

/**
 * The roles of the person behind a visitor ([] when the app never said). Cached; read only on sites that need
 * it.
 */
export async function rolesOfVisitor(siteId: string, visitorId: string): Promise<string[]> {
  const k = siteId + '|' + visitorId;
  const hit = roleCache.get(k);
  if (hit !== undefined) return hit;
  const row = await db.get<{ roles: string }>(
    'SELECT p.roles FROM identities i JOIN profiles p ON p.site_id = i.site_id AND p.user_id = i.user_id WHERE i.site_id = ? AND i.visitor_id = ?',
    siteId,
    visitorId,
  );
  const v = rolesOf(row?.roles);
  if (roleCache.size > 50_000) roleCache.clear();
  roleCache.set(k, v);
  return v;
}

/** How many people the app gave each role, from its most recent 5,000 signed-in people who have one. */
export async function rolesSeen(siteId: string): Promise<Array<{ name: string; people: number }>> {
  const rows = await db.all<{ roles: string }>(
    "SELECT roles FROM profiles WHERE site_id = ? AND roles <> '' ORDER BY last_seen DESC LIMIT 5000",
    siteId,
  );
  const n = new Map<string, number>();
  for (const r of rows) for (const role of rolesOf(r.roles)) n.set(role, (n.get(role) ?? 0) + 1);
  return [...n]
    .map(([name, people]) => ({ name, people }))
    .sort((a, b) => b.people - a.people)
    .slice(0, 12);
}

/**
 * Does this website name its signed-in people at all? Most never do, and then a new visitor needs no
 * question: the accounts database can be an ocean away. Asked once for each website, and a name makes it true
 * right here (`identify`). A "no" is asked again after ten minutes, beside the visits and not before them: a
 * website that was moved here brings its names in by another door, and during a release the version before
 * this one still writes.
 */
const naming = new Map<string, { names: boolean | Promise<boolean>; at: number }>();
const ASK_AGAIN_MS = 600_000;
function namesPeople(siteId: string, now = Date.now()): boolean | Promise<boolean> {
  const kept = naming.get(siteId);
  if (kept && (kept.names === true || now - kept.at < ASK_AGAIN_MS)) return kept.names;
  const asked = db.get('SELECT 1 AS yes FROM identities WHERE site_id = ? LIMIT 1', siteId).then(
    (row) => {
      // Somebody may have been named while this was on its way.
      const names = Boolean(row) || naming.get(siteId)?.names === true;
      naming.set(siteId, { names, at: now });
      return names;
    },
    (e) => {
      tell('[identity] does this website name people', siteId, e);
      if (naming.get(siteId)?.names === true) return true;
      // An older "no" stands for another minute. Without one nothing is known, and the visitor is asked about
      // as if it did.
      if (kept) naming.set(siteId, { names: kept.names, at: now - ASK_AGAIN_MS + 60_000 });
      else naming.delete(siteId);
      return true;
    },
  );
  if (naming.size > 50_000) naming.clear();
  naming.set(siteId, { names: kept ? kept.names : asked, at: now });
  return kept ? kept.names : asked;
}

/** The user fingerprint known for this visitor ('' if none). Cached; fast enough for every hit. */
export async function userForVisitor(siteId: string, visitorId: string, now = Date.now()): Promise<string> {
  const k = siteId + '|' + visitorId;
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const names = namesPeople(siteId, now);
  if (names !== true && !(await names)) return '';
  const row = await db.get<{ user_id: string }>(
    'SELECT user_id FROM identities WHERE site_id = ? AND visitor_id = ?',
    siteId,
    visitorId,
  );
  const v = row?.user_id ?? '';
  if (cache.size > 50_000) cache.clear();
  cache.set(k, v);
  return v;
}

/** Ties a visitor to a user. A newer box replaces the older one; roles stay until the app sends others. */
export async function identify(siteId: string, visitorId: string, who: Identity, now = Date.now()): Promise<void> {
  cache.set(siteId + '|' + visitorId, who.key);
  naming.set(siteId, { names: true, at: now });
  await db.run(
    'INSERT INTO identities (site_id, visitor_id, user_id, updated_at, sealed) VALUES (?, ?, ?, ?, true) ON CONFLICT(site_id, visitor_id) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at, sealed = true',
    siteId,
    visitorId,
    who.key,
    now,
  );
  const saved = await db.get<{ roles: string }>(
    `INSERT INTO profiles (site_id, user_id, box, roles, email_hash, first_seen, last_seen, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, true)
     ON CONFLICT(site_id, user_id) DO UPDATE SET sealed = true, box = CASE WHEN excluded.box <> '' THEN excluded.box ELSE profiles.box END,
       roles = CASE WHEN excluded.roles <> '' THEN excluded.roles ELSE profiles.roles END,
       email_hash = COALESCE(excluded.email_hash, profiles.email_hash), last_seen = excluded.last_seen
     RETURNING roles`,
    siteId,
    who.key,
    who.box ?? '',
    who.roles.join(','),
    who.email,
    now,
    now,
  );
  roleCache.set(siteId + '|' + visitorId, rolesOf(saved?.roles));
}

/**
 * The fingerprints a person named in a request may have: a fingerprint as the dashboard links it, or the
 * app's own user id (a privacy request names someone by it), fingerprinted the way their browser did.
 */
export async function userKeysOf(v: string): Promise<string[]> {
  const keys = USER_KEY_RE.test(v) ? [v] : [];
  const id = cleanUserId(v);
  if (id) keys.push(await userKey(id));
  return [...new Set(keys)];
}

export async function visitorsForUser(siteId: string, key: string): Promise<string[]> {
  return (
    await db.all<{ visitor_id: string }>(
      'SELECT visitor_id FROM identities WHERE site_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 50',
      siteId,
      key,
    )
  ).map((r) => r.visitor_id);
}

export async function userByEmail(siteId: string, email: string): Promise<string | null> {
  return (
    (
      await db.get<{ user_id: string }>(
        'SELECT user_id FROM profiles WHERE site_id = ? AND email_hash = ?',
        siteId,
        emailHash(email),
      )
    )?.user_id ?? null
  );
}

/** A signed-in user as the dashboard gets them: the box goes to the owner's browser, which opens it. */
export interface Profile {
  user_id: string;
  box: string;
  roles: string[];
  first_seen: number;
  last_seen: number;
}

export async function getProfile(siteId: string, key: string): Promise<Profile | null> {
  const row = await db.get<{ user_id: string; box: string; roles: string; first_seen: number; last_seen: number }>(
    'SELECT user_id, box, roles, first_seen, last_seen FROM profiles WHERE site_id = ? AND user_id = ?',
    siteId,
    key,
  );
  return row
    ? {
        user_id: row.user_id,
        box: row.box,
        roles: rolesOf(row.roles),
        first_seen: Number(row.first_seen),
        last_seen: Number(row.last_seen),
      }
    : null;
}

export async function forgetIdentity(siteId: string, visitors: string[], users: string[]): Promise<void> {
  await db.run(
    'DELETE FROM identities WHERE site_id = ? AND (visitor_id = ANY(?::text[]) OR user_id = ANY(?::text[]))',
    siteId,
    visitors,
    users,
  );
  await db.run('DELETE FROM profiles WHERE site_id = ? AND user_id = ANY(?::text[])', siteId, users);
  for (const v of visitors) {
    cache.delete(siteId + '|' + v);
    roleCache.delete(siteId + '|' + v);
  }
}
