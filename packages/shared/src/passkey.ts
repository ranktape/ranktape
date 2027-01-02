import { PERSONAL, SHARE } from './labels';
import { codeBytes, codeOf, fromB64, keysFromCode, lockBox, openBox, pairFromSeed, toB64, type OwnerKey } from './seal';

/**
 * Your recording key, kept with your passkey.
 *
 * A passkey can hand the page a secret of its own for an input we choose (WebAuthn's PRF extension): the same
 * passkey and input always give the same 32 bytes, and nothing else can make them. From that secret the
 * browser makes the person's own key pair (HKDF-SHA256, then the same P-256 pair a code gives).
 *
 * A site's code is then locked to that public half with the same HPKE box recordings use: a "share". One
 * passkey opens the shares of every site the person can see, on any device the passkey syncs to. A teammate
 * gets the code locked to their own public half; removing them deletes their share. The printed code still
 * opens everything, on any browser, because passkey secrets don't work everywhere yet.
 *
 * It never holds a passkey's secret, a private half or a code.
 */

const INFO = new TextEncoder().encode(PERSONAL);

/** A person's key pair from their passkey's secret. The same secret always gives the same pair. */
export async function personalKey(secret: Uint8Array): Promise<OwnerKey> {
  if (secret.length < 32) throw new Error('A passkey secret is 32 bytes');
  const ikm = await crypto.subtle.importKey('raw', secret.slice(), 'HKDF', false, ['deriveBits']);
  const seed = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
    ikm,
    256,
  );
  return pairFromSeed(new Uint8Array(seed));
}

/** What a share is tied to: its site, the recording key it opens, and the person's key it is locked to. */
const shareLabel = (site: string, lockKey: string, holderKey: string) =>
  new TextEncoder().encode(`${SHARE}|${site}|${lockKey}|${holderKey}`);

/** A share is the sender's one-time key (65 bytes), the 32-byte code and AES-GCM's tag (16), in base64url. */
export const SHARE_RE = /^[A-Za-z0-9_-]{151}$/;

/** Lock a site's code to one person's public half. Refuses a code that doesn't open the site's recording key. */
export async function shareCode(code: string, site: string, lockKey: string, holderKey: string): Promise<string> {
  const bytes = codeBytes(code);
  if (!bytes || (await keysFromCode(code))!.publicKey !== lockKey)
    throw new Error('This code doesn’t open this site’s recordings.');
  return toB64(await lockBox(holderKey, bytes, shareLabel(site, lockKey, holderKey)));
}

/**
 * Open a share with the person's own key: the site's code and its key pair. Throws if the share was changed,
 * moved to another site or person, or opens a different key from the one it claims.
 */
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
