import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { config } from '../config';

/** URL-safe random token (for sessions, API keys, links in emails). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** Random id from letters and digits (no symbols), e.g. for database ids. */
export function randomId(len = 12, alphabet = ALNUM): string {
  // Rejection sampling keeps every character equally likely.
  const max = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < max) out += alphabet[b % alphabet.length];
      if (out.length === len) break;
    }
  }
  return out;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hmac(key: string | Uint8Array, data: string | Uint8Array, encoding: 'hex' | 'base64' = 'hex'): string {
  return createHmac('sha256', key).update(data).digest(encoding);
}

/** Constant-time string comparison (prevents timing attacks on signatures and tokens). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

// secrets at rest (payment webhook secrets, OAuth refresh tokens)
const ENC_KEY = Buffer.from(hkdfSync('sha256', config.appSecret, 'ranktape', 'secrets-v1', 32));

/** AES-256-GCM. Output: v1.<iv>.<ciphertext>.<tag> (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), ct.toString('base64url'), c.getAuthTag().toString('base64url')].join('.');
}

export function decryptSecret(enc: string): string {
  const [v, iv, ct, tag] = enc.split('.');
  if (v !== 'v1' || !iv || !ct || !tag) throw new Error('Unreadable secret');
  const d = createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/** Short stable public id for a visitor (never expose raw visitor ids in public places). */
export function publicVisitorId(visitorId: string): string {
  return sha256Hex('pv|' + visitorId).slice(0, 10);
}
