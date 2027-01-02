import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import { send, type Me } from './api';
import { waved } from './waved';

/** Signing in from this browser: a code from the inbox, a face or a finger (server: auth/sign-in-routes.ts). */

export type CameIn = Me & { isNew?: boolean; next?: string; passkeys?: number };
export type CodeAnswer = CameIn | { choose: string; email: string };
export const mustChoose = (r: CodeAnswer): r is { choose: string; email: string } => 'choose' in r;

type AuthOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type AddOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

/** This browser has opened an account with a passkey before, so it is worth a button. */
const USED = 'rt-passkey';
const NO_THANKS = 'rt-passkey-later';
const get = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const put = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};
export const usedPasskey = (): boolean => get(USED) === '1';
export const notNow = (): void => put(NO_THANKS, String(Date.now()));

/** Null: they closed it. `quiet`: offered in the email field's own list, asking nothing until it is picked. */
export async function withPasskey(quiet = false): Promise<CameIn | null> {
  if (!browserSupportsWebAuthn() || (quiet && !(await browserSupportsWebAuthnAutofill()))) return null;
  const optionsJSON = await send<AuthOptions>('POST', '/api/auth/passkey/start');
  let answer;
  try {
    answer = await startAuthentication({ optionsJSON, useBrowserAutofill: quiet });
  } catch (e) {
    if (waved(e)) return null;
    throw e;
  }
  const me = await send<CameIn>('POST', '/api/auth/passkey', answer);
  put(USED, '1');
  return me;
}
export const stopAsking = (): void => WebAuthnAbortService.cancelCeremony();

/**
 * Is it worth offering this device? Only one with its own lock, that hasn't been asked in the last 60 days
 * (`asked`: they are looking for it themselves).
 */
export async function canOffer(asked = false): Promise<boolean> {
  if (!asked && Date.now() - Number(get(NO_THANKS) ?? 0) < 60 * 86_400_000) return false;
  return browserSupportsWebAuthn() && (await platformAuthenticatorIsAvailable());
}

export async function addPasskey(): Promise<boolean> {
  const optionsJSON = await send<AddOptions>('POST', '/api/auth/passkeys/start');
  let answer;
  try {
    answer = await startRegistration({ optionsJSON });
  } catch (e) {
    if (waved(e)) return false;
    if ((e as { code?: string }).code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')
      throw new Error('This device can open your account already.');
    throw e;
  }
  await send('POST', '/api/auth/passkeys', { answer });
  put(USED, '1');
  return true;
}
