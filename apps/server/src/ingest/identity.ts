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

export function emailHash(email: string): string {
  return sha256Hex('email|' + email.trim().toLowerCase());
}

const BOX_RE = /^[A-Za-z0-9_-]{110,12000}$/;

interface Identity {
  key: string;
  email: string | null;
  roles: string[];
  box: string | null;
}

async function sealIdentity(ownerKey: string, key: string, who: SealedIdentity): Promise<string> {
  return toB64(await lockBox(ownerKey, new TextEncoder().encode(JSON.stringify(who)), identityLabel(key)));
}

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

const naming = new Map<string, { names: boolean | Promise<boolean>; at: number }>();
const ASK_AGAIN_MS = 600_000;
function namesPeople(siteId: string, now = Date.now()): boolean | Promise<boolean> {
  const kept = naming.get(siteId);
  if (kept && (kept.names === true || now - kept.at < ASK_AGAIN_MS)) return kept.names;
  const asked = db.get('SELECT 1 AS yes FROM identities WHERE site_id = ? LIMIT 1', siteId).then(
    (row) => {
      const names = Boolean(row) || naming.get(siteId)?.names === true;
      naming.set(siteId, { names, at: now });
      return names;
    },
    (e) => {
      tell('[identity] does this website name people', siteId, e);
      if (naming.get(siteId)?.names === true) return true;
      if (kept) naming.set(siteId, { names: kept.names, at: now - ASK_AGAIN_MS + 60_000 });
      else naming.delete(siteId);
      return true;
    },
  );
  if (naming.size > 50_000) naming.clear();
  naming.set(siteId, { names: kept ? kept.names : asked, at: now });
  return kept ? kept.names : asked;
}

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

export async function forgetUser(siteId: string, key: string): Promise<string[]> {
  const visitors = await visitorsForUser(siteId, key);
  await db.run('DELETE FROM identities WHERE site_id = ? AND user_id = ?', siteId, key);
  await db.run('DELETE FROM profiles WHERE site_id = ? AND user_id = ?', siteId, key);
  for (const v of visitors) {
    cache.delete(siteId + '|' + v);
    roleCache.delete(siteId + '|' + v);
  }
  return visitors;
}
