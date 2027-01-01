import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const INFO = new TextEncoder().encode('ranktape recording v1');
const ENC_BYTES = 65;

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const newCode = (): string => codeOf(crypto.getRandomValues(new Uint8Array(32)));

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
  publicKey: string;
  pair: CryptoKeyPair;
}

export async function keysFromCode(code: string): Promise<OwnerKey | null> {
  const ikm = codeBytes(code);
  return ikm ? await pairFromSeed(ikm) : null;
}

export async function pairFromSeed(ikm: Uint8Array): Promise<OwnerKey> {
  const pair = await suite.kem.deriveKeyPair(ikm.slice().buffer);
  const publicKey = toB64(new Uint8Array(await suite.kem.serializePublicKey(pair.publicKey)));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  return { publicKey, pair: { publicKey: pair.publicKey, privateKey } };
}

export const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{87}$/;

export function boxLabel(site: string, part: string, n: number): Uint8Array {
  return new TextEncoder().encode(`omh-rec-v1|${site}|${part}|${n}`);
}

const keyCache = new Map<string, Promise<CryptoKey>>();

export async function lockBox(publicKey: string, plain: Uint8Array, label: Uint8Array): Promise<Uint8Array> {
  let key = keyCache.get(publicKey);
  if (!key) keyCache.set(publicKey, (key = suite.kem.deserializePublicKey(fromB64(publicKey).slice().buffer)));
  const { enc, ct } = await suite.seal({ recipientPublicKey: await key, info: INFO.slice().buffer }, plain, label);
  const box = new Uint8Array(enc.byteLength + ct.byteLength);
  box.set(new Uint8Array(enc), 0);
  box.set(new Uint8Array(ct), enc.byteLength);
  return box;
}

export async function openBox(pair: CryptoKeyPair, box: Uint8Array, label: Uint8Array): Promise<Uint8Array> {
  if (box.length <= ENC_BYTES) throw new Error('Not a recording box');
  const enc = box.slice(0, ENC_BYTES).buffer;
  const pt = await suite.open({ recipientKey: pair, enc, info: INFO.slice().buffer }, box.slice(ENC_BYTES), label);
  return new Uint8Array(pt);
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes.slice()]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

export const pack = (events: unknown[]): Promise<Uint8Array> =>
  through(new TextEncoder().encode(JSON.stringify(events)), new CompressionStream('gzip'));
export const unpack = async (bytes: Uint8Array): Promise<unknown[]> =>
  JSON.parse(new TextDecoder().decode(await through(bytes, new DecompressionStream('gzip')))) as unknown[];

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
