const enc = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

const USER_RE = /^[\w@.+:|\-]{1,128}$/;

export function cleanUserId(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  return USER_RE.test(s) ? s : null;
}

const TRAIT_BYTES = 8000;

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

export const USER_KEY_RE = /^[0-9a-f]{64}$/;

export function userKey(id: string): Promise<string> {
  return sha256Hex('omh-user|' + id);
}

export function emailKey(email: string): Promise<string> {
  return sha256Hex('email|' + email.trim().toLowerCase());
}

export const looksLikeEmail = (v: unknown): v is string => typeof v === 'string' && /\S+@\S+\.\S+/.test(v);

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

export const cleanRole = (r: unknown): string | null => {
  const s = typeof r === 'string' ? r.trim().toLowerCase().slice(0, 40) : '';
  return s && /^[\p{L}\p{N} ._-]+$/u.test(s) ? s : null;
};

export function identityLabel(userKey: string): Uint8Array {
  return enc.encode(`omh-id-v1|${userKey}`);
}

export interface SealedIdentity {
  id: string;
  traits: Record<string, string>;
}
