const KEY = 'rt-mine';
const WEEK = 7 * 86_400_000;

export function mineIn(hash: string): string | null {
  const said = /^#mine=([^&]{4,253})$/.exec(hash)?.[1];
  if (!said) return null;
  let host = '';
  try {
    host = decodeURIComponent(said).toLowerCase();
  } catch {
    return null;
  }
  return /^([a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) ? host : null;
}

export function noteMine(at: Pick<Location, 'hash' | 'pathname' | 'search'> = window.location, now = Date.now()): void {
  const host = mineIn(at.hash);
  if (!host) return;
  window.history.replaceState(null, '', at.pathname + at.search);
  try {
    localStorage.setItem(KEY, JSON.stringify({ host, at: now }));
  } catch {}
}

export function mine(now = Date.now()): string {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { host?: unknown; at?: unknown } | null;
    return kept && typeof kept.host === 'string' && typeof kept.at === 'number' && now - kept.at < WEEK
      ? kept.host
      : '';
  } catch {
    return '';
  }
}

export function forgetMine(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
