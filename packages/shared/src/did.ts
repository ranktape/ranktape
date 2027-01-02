import { CONTINUED, FOUND_EVENTS } from './found';

/**
 * Beside found.ts and not in it: that file goes into the tag on every customer's website, where these words
 * aren't needed.
 */
const DID: Record<string, string> = {
  [FOUND_EVENTS.checkout]: 'opened the checkout',
  [FOUND_EVENTS.signup]: 'sent the sign-up form',
  [FOUND_EVENTS.login]: 'sent the log-in form',
  [FOUND_EVENTS.email]: 'left their email',
  [FOUND_EVENTS.contact]: 'sent the contact form',
};

/**
 * An event as something somebody did, the way you'd tell a friend. One the owner named keeps the owner's
 * name.
 */
export const didWords = (name: string): string =>
  DID[name] ?? (name.startsWith(CONTINUED) ? `continued with ${name.slice(CONTINUED.length)}` : `did “${name}”`);
