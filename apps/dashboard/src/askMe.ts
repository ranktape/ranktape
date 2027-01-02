import type { Me } from './api';

/**
 * Who is signed in here. Anything but a plain answer (a server that just starts, a limit that is reached) is
 * a reason to ask again.
 */
export async function askMe(): Promise<Me> {
  const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as Me;
}
