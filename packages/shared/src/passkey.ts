import { codeBytes, codeOf, fromB64, keysFromCode, lockBox, openBox, pairFromSeed, toB64, type OwnerKey } from './seal';

const PERSONAL = new TextEncoder().encode('ranktape personal key v1');

export async function personalKey(secret: Uint8Array): Promise<OwnerKey> {
  if (secret.length < 32) throw new Error('A passkey secret is 32 bytes');
  const ikm = await crypto.subtle.importKey('raw', secret.slice(), 'HKDF', false, ['deriveBits']);
  const seed = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: PERSONAL },
    ikm,
    256,
  );
  return pairFromSeed(new Uint8Array(seed));
}

const shareLabel = (site: string, lockKey: string, holderKey: string) =>
  new TextEncoder().encode(`omh-share-v1|${site}|${lockKey}|${holderKey}`);

export const SHARE_RE = /^[A-Za-z0-9_-]{151}$/;

export async function shareCode(code: string, site: string, lockKey: string, holderKey: string): Promise<string> {
  const bytes = codeBytes(code);
  if (!bytes || (await keysFromCode(code))!.publicKey !== lockKey)
    throw new Error('This code doesn’t open this site’s recordings.');
  return toB64(await lockBox(holderKey, bytes, shareLabel(site, lockKey, holderKey)));
}

export async function openShare(
  holder: OwnerKey,
  share: string,
  site: string,
  lockKey: string,
): Promise<{ code: string; key: OwnerKey }> {
  const code = codeOf(await openBox(holder.pair, fromB64(share), shareLabel(site, lockKey, holder.publicKey)));
  const key = (await keysFromCode(code))!;
  if (key.publicKey !== lockKey) throw new Error('This share opens another key.');
  return { code, key };
}

export async function fingerprint(publicKey: string): Promise<string> {
  return codeOf(new Uint8Array(await crypto.subtle.digest('SHA-256', fromB64(publicKey).slice())).slice(0, 5));
}
