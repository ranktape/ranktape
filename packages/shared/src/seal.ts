import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { BOX, RECORDING } from './labels';

/**
 * The lock on a recording.
 *
 * The visitor's browser locks each piece of a recording with that public half before sending it, so what we
 * store are boxes that only the owner's code opens. We can see how big a box is and when it came, nothing
 * inside it.
 *
 * HPKE (RFC 9180), base mode: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM. Every step is the
 * browser's own WebCrypto; @hpke/core only puts the steps in the standard's order. Each box is tied to its
 * site, its page load and its number, so a box moved to another visit, or put in another order, does not
 * open.
 *
 * Runs the same in the visitor's browser (packages/tracker/src/rec.ts), the owner's (the player) and Bun
 * (tests).
 */

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const INFO = new TextEncoder().encode(BOX);
/** The sender's one-time public key at the front of every box (an uncompressed P-256 point). */
const ENC_BYTES = 65;

// the owner's code

/** Crockford's base32: no I, L, O or U, so a code read aloud or retyped is hard to get wrong. */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A new code: 32 random bytes (the key itself), written as 13 groups of 4 letters and digits. */
export const newCode = (): string => codeOf(crypto.getRandomValues(new Uint8Array(32)));

/** Bytes written in groups of 4 letters and digits: 32 bytes are a code, 5 bytes a fingerprint ("4F2K-9XQ1"). */
export function codeOf(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join('-');
}

/**
 * The 32 bytes behind a code, forgiving spaces, dashes, lower case and the letters people mix up. Null if it
 * isn't one.
 */
export function codeBytes(code: string): Uint8Array | null {
  const clean = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (clean.length !== 52 || /[^0-9A-HJKMNP-TV-Z]/.test(clean)) return null;
  const out = new Uint8Array(32);
  let bits = 0;
  let value = 0;
  let i = 0;
  for (const ch of clean) {
    value = ((value << 5) | B32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      if (i < 32) out[i++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  return i === 32 ? out : null;
}

export interface OwnerKey {
  /** what the server keeps and the tracker locks with: the public half, base64url */
  publicKey: string;
  /** what opens boxes. The private half can't be read back out of this browser, even by a script on the page. */
  pair: CryptoKeyPair;
}

/** The key pair a code stands for. The same code always gives the same pair, on any device. */
export async function keysFromCode(code: string): Promise<OwnerKey | null> {
  const ikm = codeBytes(code);
  return ikm ? await pairFromSeed(ikm) : null;
}

/** The key pair 32 secret bytes stand for (a code's, or a person's from their passkey: passkey.ts). */
export async function pairFromSeed(ikm: Uint8Array): Promise<OwnerKey> {
  const pair = await suite.kem.deriveKeyPair(ikm.slice().buffer);
  const publicKey = toB64(new Uint8Array(await suite.kem.serializePublicKey(pair.publicKey)));
  // Copied into a key the browser won't hand back: a script that ever ran on the dashboard could use it,
  // never take it.
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  return { publicKey, pair: { publicKey: pair.publicKey, privateKey } };
}

/** A public key as the server keeps it: base64url of the 65-byte point. */
export const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{87}$/;

// boxes

/** What a box is tied to. A box opens only with the same three. */
export function boxLabel(site: string, part: string, n: number): Uint8Array {
  return new TextEncoder().encode(`${RECORDING}|${site}|${part}|${n}`);
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** Lock bytes for the owner of `publicKey`. The box is the sender's one-time key, then the locked bytes. */
export async function lockBox(publicKey: string, plain: Uint8Array, label: Uint8Array): Promise<Uint8Array> {
  let key = keyCache.get(publicKey);
  if (!key) keyCache.set(publicKey, (key = suite.kem.deserializePublicKey(fromB64(publicKey).slice().buffer)));
  const { enc, ct } = await suite.seal({ recipientPublicKey: await key, info: INFO.slice().buffer }, plain, label);
  const box = new Uint8Array(enc.byteLength + ct.byteLength);
  box.set(new Uint8Array(enc), 0);
  box.set(new Uint8Array(ct), enc.byteLength);
  return box;
}

/** Open a box. Throws if the key is another one, or the box was changed or moved. */
export async function openBox(pair: CryptoKeyPair, box: Uint8Array, label: Uint8Array): Promise<Uint8Array> {
  if (box.length <= ENC_BYTES) throw new Error('Not a recording box');
  const enc = box.slice(0, ENC_BYTES).buffer;
  const pt = await suite.open({ recipientKey: pair, enc, info: INFO.slice().buffer }, box.slice(ENC_BYTES), label);
  return new Uint8Array(pt);
}

// packing

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes.slice()]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/**
 * Recording events, squeezed (rrweb's JSON shrinks about tenfold) before they're locked: a box is the size of
 * what it hides.
 */
export const pack = (events: unknown[]): Promise<Uint8Array> =>
  through(new TextEncoder().encode(JSON.stringify(events)), new CompressionStream('gzip'));
export const unpack = async (bytes: Uint8Array): Promise<unknown[]> =>
  JSON.parse(new TextDecoder().decode(await through(bytes, new DecompressionStream('gzip')))) as unknown[];

// base64url

export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
