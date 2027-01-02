/** Pages that don't belong in search: accounts, carts, admin screens. */
const PRIVATE =
  /^\/(checkout|cart|signup|sign-up|register|login|log-in|signin|sign-in|account|my-account|admin|dashboard|app|settings|api|auth|logout|reset|verify|thank|thanks|success|order|orders|billing|wp-admin|wp-login|preview|draft|search)(\/|$)/i;

/** One name for a page, with or without its last slash. */
export const keyOf = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path);
/**
 * A page's address on this site, or nothing: no query strings, no files that aren't pages, nothing on another
 * host.
 */
export function cleanPath(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 1000 || /[?#\s]/.test(path)) return null;
  if (PRIVATE.test(path)) return null;
  if (/\.[a-z0-9]{1,5}$/i.test(path) && !/\.html?$/i.test(path)) return null;
  return path;
}
