const PRIVATE =
  /^\/(checkout|cart|signup|sign-up|register|login|log-in|signin|sign-in|account|my-account|admin|dashboard|app|settings|api|auth|logout|reset|verify|thank|thanks|success|order|orders|billing|wp-admin|wp-login|preview|draft|search)(\/|$)/i;

export const keyOf = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path);
export function cleanPath(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 1000 || /[?#\s]/.test(path)) return null;
  if (PRIVATE.test(path)) return null;
  if (/\.[a-z0-9]{1,5}$/i.test(path) && !/\.html?$/i.test(path)) return null;
  return path;
}
