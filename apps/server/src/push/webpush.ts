import { db, kvGet, kvSet } from '../db/app';
import { config } from '../config';
import { decryptSecret, encryptSecret } from '../lib/crypto';
import { safePost } from '../growth/safe-fetch';
import { tell } from '../lib/fellback';

/**
 * Web Push: a notification on the owner's own phone or computer, with no outside account and no app store.
 *
 * The browser hands us a "subscription": an address at its maker's push service (Google, Mozilla, Apple,
 * Microsoft) and two keys. A message is encrypted so that only that browser can read it (RFC 8291), and
 * signed so the push service knows it comes from this server (RFC 8292). The push service carries bytes it
 * cannot read.
 */

const enc = new TextEncoder();

export const b64u = (b: ArrayBuffer | Uint8Array): string =>
  Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('base64url');

/** Reads base64 in either alphabet, with or without padding. Anything else is nothing. */
export function unb64u(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (!clean || clean.length > 400 || !/^[A-Za-z0-9_-]+$/.test(clean)) return new Uint8Array(0);
  return new Uint8Array(Buffer.from(clean, 'base64url'));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The same bytes, as the type the browser-style crypto calls ask for. */
const src = (b: Uint8Array): BufferSource => b as unknown as BufferSource;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bits: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', src(ikm), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: src(salt), info: src(info) }, key, bits),
  );
}

/** Push services refuse anything over 4096 bytes; a notification is a few lines. */
const MAX_PAYLOAD = 3000;

/**
 * One message, sealed for one browser ("aes128gcm", RFC 8291). `fixed` exists for the test that reproduces
 * the RFC's own example byte for byte; in real use the salt and our half of the key agreement are new every
 * time.
 */
export async function encryptPush(
  payload: Uint8Array,
  p256dh: Uint8Array,
  auth: Uint8Array,
  fixed?: { salt: Uint8Array; keys: CryptoKeyPair },
): Promise<Uint8Array> {
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) throw new Error('Not a browser subscription.');
  if (payload.length > MAX_PAYLOAD) throw new Error('Too long for a notification.');
  const theirs = await crypto.subtle.importKey('raw', src(p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ours =
    fixed?.keys ?? (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']));
  const ourPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ours.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, ours.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), p256dh, ourPublic), 256);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    src(await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 128)),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 96);
  // One record: the message, then the mark that says it is the last one.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: src(nonce), tagLength: 128 },
      key,
      src(concat(payload, Uint8Array.of(2))),
    ),
  );
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = ourPublic.length;
  return concat(head, ourPublic, sealed);
}

// who we are to the push services

interface Vapid {
  publicKey: string;
  privateKey: CryptoKey;
}
let vapid: Promise<Vapid> | null = null;
const KEPT = 'push:vapid';

/**
 * Our signing keys, made once and kept in the app database (the private half sealed with the server's own
 * secret), so nothing has to be typed into a server setting. A browser's subscription is bound to the public
 * half: if the keys can no longer be read, every subscription made with them is dead, and is forgotten with
 * them.
 */
async function loadVapid(): Promise<Vapid> {
  const kept = await kvGet<{ pub: string; jwk: string }>(KEPT);
  if (kept?.pub && kept.jwk) {
    try {
      const jwk = JSON.parse(decryptSecret(kept.jwk)) as JsonWebKey;
      return {
        publicKey: kept.pub,
        privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
      };
    } catch (e) {
      // Sealed with a secret this server no longer has: new keys are made below, and old subscriptions are
      // forgotten.
      tell('[push] opening the kept notification keys', 'this server', e);
    }
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  await kvSet(KEPT, {
    pub: publicKey,
    jwk: encryptSecret(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey))),
  });
  if (kept) await db.run('DELETE FROM push_devices');
  return {
    publicKey,
    privateKey: await crypto.subtle.importKey(
      'jwk',
      await crypto.subtle.exportKey('jwk', pair.privateKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    ),
  };
}

const keys = (): Promise<Vapid> => (vapid ??= loadVapid().catch((e) => ((vapid = null), Promise.reject(e))));

/** What a browser needs to subscribe to us. */
export const pushPublicKey = async (): Promise<string> => (await keys()).publicKey;

/** For tests: start again as a server that has just been switched on. */
export function forgetPushKeys(): void {
  vapid = null;
  tokens.clear();
}

const tokens = new Map<string, { value: string; until: number }>();

/** "This is from us", for one push service, good for twelve hours and made again every six. */
async function signedBy(endpoint: string, now: number): Promise<string> {
  const v = await keys();
  const aud = new URL(endpoint).origin;
  let t = tokens.get(aud);
  if (!t || t.until < now) {
    const part = (o: unknown) => b64u(enc.encode(JSON.stringify(o)));
    const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.appUrl })}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.privateKey, src(enc.encode(unsigned)));
    t = { value: `${unsigned}.${b64u(sig)}`, until: now + 6 * 3_600_000 };
    if (tokens.size > 50) tokens.clear();
    tokens.set(aud, t);
  }
  return `vapid t=${t.value}, k=${v.publicKey}`;
}

// sending

/** The only places a notification is ever sent: the push services of the browser makers. */
const PUSH_SERVICES = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export function isPushService(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2000) return false;
  try {
    const u = new URL(endpoint);
    const host = u.hostname.toLowerCase();
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      PUSH_SERVICES.some((s) => host === s || host.endsWith(`.${s}`))
    );
  } catch {
    return false;
  }
}

export type PushSender = (url: string, body: Uint8Array, headers: Record<string, string>) => Promise<number>;
const overTheWire: PushSender = (url, body, headers) => safePost(url, body, headers, 10_000);
let sendWith: PushSender = overTheWire;
/** For tests: stand in for the push services. With nothing given, the real ones are used again. */
export const usePushSender = (s?: PushSender): void => void (sendWith = s ?? overTheWire);

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * 'ok': the push service took it. 'gone': the browser no longer has this subscription (the person switched it
 * off or cleared the browser), so it should be forgotten. 'failed': try again another time.
 */
export async function sendPush(
  to: Subscription,
  payload: string,
  opts: { ttl?: number; urgent?: boolean } = {},
  sender: PushSender = sendWith,
  now = Date.now(),
): Promise<'ok' | 'gone' | 'failed'> {
  if (!isPushService(to.endpoint)) return 'gone';
  let body: Uint8Array;
  try {
    body = await encryptPush(enc.encode(payload), unb64u(to.p256dh), unb64u(to.auth));
  } catch (e) {
    // The browser's keys can't seal a message: this subscription is broken, so it is forgotten.
    tell('[push] sealing a message for a browser', new URL(to.endpoint).host, e);
    return 'gone';
  }
  try {
    const status = await sender(to.endpoint, body, {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttl ?? 86_400),
      Urgency: opts.urgent ? 'high' : 'normal',
      Authorization: await signedBy(to.endpoint, now),
    });
    if (status >= 200 && status < 300) return 'ok';
    return status === 404 || status === 410 ? 'gone' : 'failed';
  } catch (e) {
    tell('[push] handing a message to the push service', new URL(to.endpoint).host, e);
    return 'failed';
  }
}
