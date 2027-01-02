import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { config } from '../config';
import { db } from '../db/app';
import { sha256Hex } from '../lib/crypto';
import { orElse } from '../lib/fellback';
import { consumeToken, createToken, getUser, type User } from './accounts';

/**
 * Signing in with a face, a finger or a screen lock (a passkey, WebAuthn). The phone or computer keeps the
 * secret and signs a question from us; we keep only the public half, so there is nothing here worth stealing.
 *
 * The checking is done by SimpleWebAuthn (MIT), not by hand. This file decides what we ask for and what we
 * keep. The passkeys that lock recordings (rec/keys.ts) are a different thing: those keep a secret for the
 * browser itself.
 */

export const MOST_PASSKEYS = 10;
const rpID = (): string => new URL(config.appUrl).hostname;
const origins = (): string[] => [config.appOrigin, ...config.devOrigins];
const FIVE_MINUTES = 5 * 60_000;

export interface Passkey {
  id: string;
  name: string;
  created_at: number;
  used_at: number | null;
}
interface Row extends Passkey {
  user_id: string;
  public_key: string;
  counter: number;
  transports: string | null;
}

/** What a list shows, and what is taken off by: never the credential's own id. */
const shortId = (id: string): string => sha256Hex(id).slice(0, 16);

export async function listPasskeys(userId: string): Promise<Passkey[]> {
  const rows = await db.all<Passkey>(
    'SELECT id, name, created_at, used_at FROM passkeys WHERE user_id = ? ORDER BY created_at',
    userId,
  );
  return rows.map((r) => ({
    id: shortId(r.id),
    name: r.name,
    created_at: Number(r.created_at),
    used_at: r.used_at === null ? null : Number(r.used_at),
  }));
}

export async function countPasskeys(userId: string): Promise<number> {
  return Number((await db.get<{ n: number }>('SELECT count(*) AS n FROM passkeys WHERE user_id = ?', userId))?.n ?? 0);
}

const ways = (t: string | null): AuthenticatorTransport[] | undefined =>
  t ? (t.split(',') as AuthenticatorTransport[]) : undefined;

export async function startAdding(user: User) {
  const have = await db.all<{ id: string; transports: string | null }>(
    'SELECT id, transports FROM passkeys WHERE user_id = ?',
    user.id,
  );
  if (have.length >= MOST_PASSKEYS)
    throw new Error(`An account can have ${MOST_PASSKEYS} passkeys. Take one off first.`);
  const options = await generateRegistrationOptions({
    rpName: 'RankTape',
    rpID: rpID(),
    userID: new TextEncoder().encode(user.id),
    userName: user.email,
    userDisplayName: user.name || user.email,
    attestationType: 'none',
    // The device that already has one says so, instead of making a second.
    excludeCredentials: have.map((k) => ({ id: k.id, transports: ways(k.transports) })),
    // Found by the device without typing an email, and never without the person's own face, finger or code.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  return {
    options,
    ask: await createToken('passkey', FIVE_MINUTES, {
      userId: user.id,
      data: { challenge: options.challenge, for: 'add' },
    }),
  };
}

export async function finishAdding(
  user: User,
  ask: string,
  response: RegistrationResponseJSON,
  name: string,
): Promise<Passkey> {
  const t = await consumeToken<{ challenge: string; for: string }>('passkey', ask);
  if (!t?.data || t.data.for !== 'add' || t.userId !== user.id) throw new Error('That took too long. Try once more.');
  const seen = await verifyRegistrationResponse({
    response,
    expectedChallenge: t.data.challenge,
    expectedOrigin: origins(),
    expectedRPID: rpID(),
    requireUserVerification: true,
  }).catch(orElse(null, '[auth] checking a new passkey', user.id));
  if (!seen?.verified) throw new Error("Your device's answer didn't check out. Try once more.");
  const { credential, credentialBackedUp } = seen.registrationInfo;
  const now = Date.now();
  const kept = await db.run(
    'INSERT INTO passkeys (id, user_id, public_key, counter, transports, synced, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
    credential.id,
    user.id,
    Buffer.from(credential.publicKey).toString('base64url'),
    credential.counter,
    credential.transports?.join(',') || null,
    credentialBackedUp,
    name.slice(0, 60),
    now,
  );
  if (kept.changes !== 1) throw new Error('That passkey is already here.');
  return { id: shortId(credential.id), name: name.slice(0, 60), created_at: now, used_at: null };
}

export async function startSigningIn() {
  // No list of accounts or keys goes out: the device offers the ones it has for this address.
  const options = await generateAuthenticationOptions({ rpID: rpID(), userVerification: 'required' });
  return {
    options,
    ask: await createToken('passkey', FIVE_MINUTES, { data: { challenge: options.challenge, for: 'sign_in' } }),
  };
}

/** Whose passkey answered. Null for anything that isn't right; why is in the log, never in the answer. */
export async function finishSigningIn(
  ask: string | undefined,
  response: AuthenticationResponseJSON,
): Promise<User | null> {
  const t = ask ? await consumeToken<{ challenge: string; for: string }>('passkey', ask) : null;
  if (!t?.data || t.data.for !== 'sign_in' || typeof response?.id !== 'string') return null;
  const row = await db.get<Row>('SELECT * FROM passkeys WHERE id = ?', response.id);
  if (!row) return null;
  const seen = await verifyAuthenticationResponse({
    response,
    expectedChallenge: t.data.challenge,
    expectedOrigin: origins(),
    expectedRPID: rpID(),
    credential: {
      id: row.id,
      publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')),
      counter: Number(row.counter),
      transports: ways(row.transports),
    },
    requireUserVerification: true,
  }).catch(orElse(null, '[auth] checking a passkey', row.user_id));
  if (!seen?.verified) return null;
  await db.run(
    'UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?',
    seen.authenticationInfo.newCounter,
    Date.now(),
    row.id,
  );
  return getUser(row.user_id);
}

export async function removePasskey(userId: string, short: string): Promise<boolean> {
  const rows = await db.all<{ id: string }>('SELECT id FROM passkeys WHERE user_id = ?', userId);
  const hit = rows.find((r) => shortId(r.id) === short);
  return Boolean(hit && (await db.run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', hit.id, userId)).changes);
}
