import { openShare, personalKey, shareCode } from '@ranktape/shared/src/passkey';
import { fromB64, toB64, type OwnerKey } from '@ranktape/shared/src/seal';
import { getJSON, send } from './api';
import { keepKey } from './recKey';

/**
 * Passkeys that keep recording keys, in this browser (the lock: packages/shared/src/passkey.ts; the server:
 * apps/server/src/rec/keys.ts). The passkey's secret comes from WebAuthn's PRF extension and stays in this
 * page's memory for the moment it takes to make the person's key: it is never stored and never sent.
 */

export interface PasskeyKey {
  id: string;
  credential_id: string;
  rp_id: string;
  salt: string;
  public_key: string;
  name: string;
  created_at: number;
}

export interface Share {
  id: string;
  key_id: string;
  lock_key: string;
  box: string;
}

export interface SiteKeys {
  lock: string;
  mine: Share[];
  team: Array<{
    user_id: string;
    name: string;
    you: boolean;
    keys: Array<{ id: string; public_key: string; name: string; created_at: number; holds: boolean }>;
  }>;
}

/** base64url to bytes WebAuthn accepts (a plain ArrayBuffer behind them). */
const bin = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(fromB64(s));

type Prf = { enabled?: boolean; results?: { first?: ArrayBuffer } };

/**
 * true or false when the browser says whether its passkeys can keep keys; null when it doesn't say (then we
 * try).
 */
export async function passkeysWork(): Promise<boolean | null> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) return false;
  const ask = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
    .getClientCapabilities;
  if (!ask) return null;
  try {
    const caps = await ask.call(PublicKeyCredential);
    return 'extension:prf' in caps ? caps['extension:prf'] === true : null;
  } catch (e) {
    console.warn('[passkey] capabilities', (e as Error).message);
    return null;
  }
}

/** This browser's own name for a passkey row: "Mac · Chrome". */
function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua)
    ? 'iPhone'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac/.test(ua)
        ? 'Mac'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  return `${os} · ${browser}`;
}

const NO_PRF =
  'This passkey can’t keep keys. Use your printed key here, or a passkey saved in iCloud Keychain or Google Password Manager.';

/** Ask one of these passkeys for its secret: the person picks one, the browser checks it's them. */
async function secretOf(keys: PasskeyKey[]): Promise<{ key: PasskeyKey; mine: OwnerKey }> {
  const here = keys.filter((k) => k.rp_id === location.hostname);
  if (!here.length) throw new Error('Your passkeys were made on another address. Use your printed key here.');
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: here.map((k) => ({ type: 'public-key' as const, id: bin(k.credential_id) })),
      userVerification: 'required',
      extensions: {
        prf: { evalByCredential: Object.fromEntries(here.map((k) => [k.credential_id, { first: bin(k.salt) }])) },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!got) throw new Error('No passkey was chosen.');
  const key = here.find((k) => k.credential_id === toB64(new Uint8Array(got.rawId)));
  const first = (got.getClientExtensionResults() as { prf?: Prf }).prf?.results?.first;
  if (!key) throw new Error('That passkey doesn’t keep a key here.');
  if (!first) throw new Error(NO_PRF);
  const mine = await personalKey(new Uint8Array(first));
  if (mine.publicKey !== key.public_key)
    throw new Error('That passkey gave a different key from the one kept. Remove it and add it again.');
  return { key, mine };
}

/** Make a new passkey for keys, and keep its public half with us. One fingerprint or face, sometimes two. */
export async function addPasskey(me: { id: string; email: string; name: string | null }): Promise<PasskeyKey> {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const made = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'RankTape', id: location.hostname },
      user: { id: new TextEncoder().encode(me.id).slice(0, 64), name: me.email, displayName: me.name || me.email },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error('No passkey was made.');
  const prf = (made.getClientExtensionResults() as { prf?: Prf }).prf;
  if (!prf?.enabled && !prf?.results?.first) throw new Error(NO_PRF);
  const credential = toB64(new Uint8Array(made.rawId));
  // Some passkeys give their secret when made; the rest are asked once more.
  const first = prf.results?.first;
  const pending: PasskeyKey = {
    id: '',
    credential_id: credential,
    rp_id: location.hostname,
    salt: toB64(salt),
    public_key: '',
    name: deviceName(),
    created_at: Date.now(),
  };
  const mine = first ? await personalKey(new Uint8Array(first)) : await secretOfNew(pending);
  const { key } = await send<{ key: PasskeyKey }>('POST', '/api/keys', {
    credential_id: credential,
    rp_id: location.hostname,
    salt: pending.salt,
    public_key: mine.publicKey,
    name: pending.name,
  });
  return key;
}

/** A passkey just made that didn't give its secret yet: ask it, before anything is kept. */
async function secretOfNew(k: PasskeyKey): Promise<OwnerKey> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: bin(k.credential_id) }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: bin(k.salt) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = (got?.getClientExtensionResults() as { prf?: Prf } | undefined)?.prf?.results?.first;
  if (!first) throw new Error(NO_PRF);
  return personalKey(new Uint8Array(first));
}

export const myPasskeys = async (): Promise<PasskeyKey[]> => (await getJSON<{ keys: PasskeyKey[] }>('/api/keys')).keys;

/** Open this site's keys with a passkey and keep them in this browser. How many it opened. */
export async function openWithPasskey(siteId: string, keys: PasskeyKey[], shares: Share[]): Promise<number> {
  const { key, mine } = await secretOf(keys.filter((k) => shares.some((s) => s.key_id === k.id)));
  let opened = 0;
  // Oldest first, so the newest key ends up first in this browser.
  for (const s of [...shares].reverse().filter((x) => x.key_id === key.id)) {
    await keepKey(siteId, (await openShare(mine, s.box, siteId, s.lock_key)).key);
    opened++;
  }
  return opened;
}

/** The site's code, from a passkey that holds it. */
export async function codeFromPasskey(
  siteId: string,
  keys: PasskeyKey[],
  shares: Share[],
  lock: string,
): Promise<string> {
  const current = shares.filter((s) => s.lock_key === lock);
  const { key, mine } = await secretOf(keys.filter((k) => current.some((s) => s.key_id === k.id)));
  return (await openShare(mine, current.find((s) => s.key_id === key.id)!.box, siteId, lock)).code;
}

/** Lock the site's code to these people's keys and send the locked boxes. Never the code itself. */
export async function giveKey(
  base: string,
  siteId: string,
  code: string,
  lock: string,
  to: Array<{ id: string; public_key: string }>,
): Promise<void> {
  for (const k of to)
    await send('POST', `${base}/keys/shares`, {
      key_id: k.id,
      lock_key: lock,
      box: await shareCode(code, siteId, lock, k.public_key),
    });
}
