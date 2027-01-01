import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import { send, type Me } from './api';

export type CameIn = Me & { isNew?: boolean; next?: string; passkeys?: number };
export type CodeAnswer = CameIn | { choose: string; email: string };
export const mustChoose = (r: CodeAnswer): r is { choose: string; email: string } => 'choose' in r;

type AuthOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type AddOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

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

const waved = (e: unknown): boolean =>
  ['NotAllowedError', 'AbortError', 'ERROR_CEREMONY_ABORTED'].includes(
    (e as { name?: string; code?: string }).name ?? '',
  ) || (e as { code?: string }).code === 'ERROR_CEREMONY_ABORTED';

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

export function inboxOf(email: string): { words: string; to: string } | null {
  const host = email.split('@')[1]?.toLowerCase() ?? '';
  if (/^(gmail|googlemail)\.com$/.test(host))
    return {
      words: 'Open Gmail',
      to: `https://mail.google.com/mail/u/${encodeURIComponent(email)}/#search/${encodeURIComponent('from:ranktape.com in:anywhere newer_than:1d')}`,
    };
  if (/^(outlook|hotmail|live|msn)\./.test(host))
    return { words: 'Open Outlook', to: 'https://outlook.live.com/mail/0/' };
  if (/^(yahoo|ymail)\./.test(host)) return { words: 'Open Yahoo Mail', to: 'https://mail.yahoo.com/' };
  if (/^(icloud|me|mac)\.com$/.test(host)) return { words: 'Open iCloud Mail', to: 'https://www.icloud.com/mail' };
  if (/^(proton|protonmail|pm)\./.test(host)) return { words: 'Open Proton Mail', to: 'https://mail.proton.me/' };
  return null;
}
