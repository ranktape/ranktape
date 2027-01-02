import { config } from '../config';
import { CODE_MINUTES } from '../auth/code';
import type { Email } from '../lib/email';

/**
 * The letters about getting in. Each says one thing, and says it to someone who is busy, or worried:
 *
 *  - a code is read from a phone's lock screen, so the numbers come first in the subject;
 *  - someone who didn't ask must see at once that nothing happened and nothing is needed, so it says who asked and
 *    from where, and never frightens;
 *  - when something did change, the way to undo it is the button.
 */

export interface From {
  device: string;
  city?: string;
  country?: string;
}

const countryName = (code: string | undefined): string => {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === 'XX') return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? '';
  } catch {
    return '';
  }
};
/** "Surat, India", or what is known of it. */
export const placeWords = (city: string | null | undefined, country: string | null | undefined): string =>
  [city, countryName(country ?? undefined)].filter(Boolean).join(', ');

function fromWords(f: From): string {
  const place = placeWords(f.city, f.country);
  return [f.device || 'a browser', place && `near ${place}`].filter(Boolean).join(', ');
}

const page = (q: string) => `${config.appUrl}/?${q}`;
const LIVES = `Good for ${CODE_MINUTES} minutes.`;
const SECRET = 'Never share it, not even with us.';

export function codeLetter(o: {
  to: string;
  code: string;
  link: string;
  from: From;
  kind: 'known' | 'new' | 'reset';
  free?: string;
}): Email {
  const action = (label: string) => ({ label, url: page(`in=${o.link}`) });
  const asked = `Asked from ${fromWords(o.from)}.`;
  if (o.kind === 'new')
    return {
      to: o.to,
      subject: `${o.code} is your RankTape code`,
      title: 'Type this, and you are in',
      code: o.code,
      text: `Next, type your website and watch it being read the way Google and ChatGPT do.${o.free ? ` ${o.free}` : ''}`,
      action: action('Or open RankTape here'),
      note: `${LIVES} ${SECRET}`,
      preview: 'Next, type your website and see what Google sees.',
      why: 'You get this because this address was typed on RankTape. Not you? Ignore it, and no account is made.',
    };
  if (o.kind === 'reset')
    return {
      to: o.to,
      subject: `${o.code} is your code for a new password`,
      title: 'Let’s get you back in',
      code: o.code,
      text: 'Your numbers kept counting all along.',
      action: action('Or choose it here'),
      note: `${LIVES} ${asked} Not you? Ignore it, nothing changes.`,
      preview: `${LIVES} Not you? Ignore it, and nothing changes.`,
    };
  return {
    to: o.to,
    subject: `${o.code} is your RankTape code`,
    title: 'Your code to sign in',
    code: o.code,
    text: '',
    action: action('Or sign in here'),
    note: `${LIVES} ${asked} ${SECRET}`,
    preview: `${LIVES} Not you? Ignore it, and nothing changes.`,
  };
}

const notMe = (token: string) => ({ label: 'It wasn’t me', url: page(`notme=${token}`) });
const UNDO = 'The button signs everyone out and takes the password off, so only your inbox gets in.';

export const newBrowserLetter = (o: { to: string; from: From; token: string }): Email => ({
  to: o.to,
  subject: `New sign-in: ${o.from.device || 'a new browser'}`,
  title: 'Was this you?',
  text: `Someone just signed in to your account from ${fromWords(o.from)}, a browser we hadn’t seen before.\n\nIf it was you, there is nothing to do.`,
  action: notMe(o.token),
  note: UNDO,
  preview: 'If it was you, there is nothing to do.',
});

export const passwordLetter = (o: { to: string; from: From; token: string; first: boolean }): Email => ({
  to: o.to,
  subject: o.first ? 'You have a password now' : 'Your password was changed',
  text: `It was ${o.first ? 'set' : 'changed'} from ${fromWords(o.from)}. Every other browser was signed out.\n\nIf it was you, there is nothing to do.`,
  action: notMe(o.token),
  note: UNDO,
  preview: 'If it was you, there is nothing to do.',
});

export const passkeyLetter = (o: { to: string; from: From; token: string; name: string }): Email => ({
  to: o.to,
  subject: 'You can sign in without a password now',
  title: 'No more passwords here',
  text: `${o.name} can now open your account with your face, your finger or its screen lock. Nobody can guess it, copy it or trick you out of it.\n\nAdded from ${fromWords(o.from)}.`,
  action: notMe(o.token),
  note: 'If it was you, there is nothing to do.',
  preview: `${o.name} opens your account from now on.`,
});

/** After "It wasn't me": what was done, so nobody has to wonder. */
export const safeLetter = (o: { to: string }): Email => ({
  to: o.to,
  subject: 'Your account is locked to you again',
  title: 'Everyone is signed out',
  text: 'The password is gone, and so are the keys and connections made since. The only way in now is a code sent to this inbox.\n\nIf you use the old password somewhere else, change it there too.',
  action: { label: 'Sign in with a code', url: `${config.appUrl}/` },
  note: 'Something still looks wrong? Reply to this email. A person reads it.',
});

/** To someone without an account, where only invited people may join: what to do about it. */
export const notYetLetter = (o: { to: string }): Email => ({
  to: o.to,
  subject: 'No account for this address here',
  title: 'You need an invitation',
  text: 'There is no account behind this address on this RankTape server, so there is no code to send. Whoever runs it can invite you from Settings, Team.',
  action: { label: 'Open RankTape', url: `${config.appUrl}/` },
  note: 'Have an account under another address? Sign in with that one.',
  why: 'You get this because this address was typed there. Not you? Ignore it.',
});
