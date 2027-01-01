import { CONTINUED, FOUND_EVENTS } from './found';

const DID: Record<string, string> = {
  [FOUND_EVENTS.checkout]: 'opened the checkout',
  [FOUND_EVENTS.signup]: 'sent the sign-up form',
  [FOUND_EVENTS.login]: 'sent the log-in form',
  [FOUND_EVENTS.email]: 'left their email',
  [FOUND_EVENTS.contact]: 'sent the contact form',
};

export const didWords = (name: string): string =>
  DID[name] ?? (name.startsWith(CONTINUED) ? `continued with ${name.slice(CONTINUED.length)}` : `did “${name}”`);
