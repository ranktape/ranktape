import { IDENTITY, USER } from './labels';

const enc = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

const USER_RE = /^[\w@.+:|\-]{1,128}$/;

/** An app's user id as it is fingerprinted: trimmed, up to 128 plain characters. Null when it can't be one. */
export function cleanUserId(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  return USER_RE.test(s) ? s : null;
}

/** How much of a person's details goes in their box: one hit carries it. */
const TRAIT_BYTES = 8000;

/**
 * Details as they are kept inside the box: at most 20 plain values, names cut to 40 characters and values to
 * 200, and at most 8,000 bytes in all (later ones are left out), so a box always fits in one hit.
 */
export function cleanTraits(t: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!t || typeof t !== 'object') return out;
  let bytes = 2;
  for (const [k, v] of Object.entries(t as Record<string, unknown>).slice(0, 20)) {
    if (v === null || v === undefined || typeof v === 'object' || typeof v === 'function') continue;
    const name = String(k).slice(0, 40);
    const value = String(v).slice(0, 200);
    const size = enc.encode(JSON.stringify(name) + JSON.stringify(value)).length + 2;
    if (bytes + size > TRAIT_BYTES) break;
    bytes += size;
    out[name] = value;
  }
  return out;
}

/** A user's fingerprint: 64 hex characters. */
export const USER_KEY_RE = /^[0-9a-f]{64}$/;

/** The fingerprint of an app's own user id. Never the id itself. */
export function userKey(id: string): Promise<string> {
  return sha256Hex(USER + id);
}

/** The fingerprint of an email, the same for a signed-in user and a buyer (revenue matching). */
export function emailKey(email: string): Promise<string> {
  return sha256Hex('email|' + email.trim().toLowerCase());
}

/** An email worth a fingerprint (the shape only: something@something.something). */
export const looksLikeEmail = (v: unknown): v is string => typeof v === 'string' && /\S+@\S+\.\S+/.test(v);

/**
 * Trait names an app uses for what kind of user someone is. "type" alone only when nothing more exact is
 * there.
 */
const ROLE_KEYS = [
  'role',
  'roles',
  'user_role',
  'userrole',
  'user_type',
  'usertype',
  'account_type',
  'accounttype',
  'member_type',
  'type',
];

/**
 * The roles an app gave a person (ranktape.identify(id, { role: 'admin' })), lower case. "admin, seller" is
 * two.
 */
export function rolesOfTraits(traits: Record<string, unknown>): string[] {
  const keys = new Map(Object.keys(traits).map((k) => [k.toLowerCase().replace(/[\s-]/g, '_'), k]));
  for (const want of ROLE_KEYS) {
    const k = keys.get(want);
    const raw = k === undefined ? '' : traits[k];
    const v = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    if (v)
      return [
        ...new Set(
          v
            .toLowerCase()
            .split(/[,;|]/)
            .map((r) => r.trim().slice(0, 40))
            .filter(Boolean),
        ),
      ].slice(0, 5);
  }
  return [];
}

/** A role as it is kept: short, lower case, and plain letters, digits, spaces, dots, dashes and underscores. */
export const cleanRole = (r: unknown): string | null => {
  const s = typeof r === 'string' ? r.trim().toLowerCase().slice(0, 40) : '';
  return s && /^[\p{L}\p{N} ._-]+$/u.test(s) ? s : null;
};

/** What an identity box is tied to: it opens only for the same user fingerprint. */
export function identityLabel(userKey: string): Uint8Array {
  return enc.encode(`${IDENTITY}|${userKey}`);
}

/** What goes inside the box. */
export interface SealedIdentity {
  id: string;
  traits: Record<string, string>;
}
