/** What the form tells the picture beside it. */
export interface Told {
  /** the website behind the address being typed, or nothing for gmail and the like */
  name?: string;
  /** they are in: the picture's last move before the page changes */
  won?: boolean;
  /** what Google is doing today (GET /api/auth/today) */
  google?: GoogleToday | null;
}
export interface GoogleUpdate {
  name: string;
  start: string;
  end: string | null;
  url: string;
}
export interface GoogleToday {
  state: 'moving' | 'quiet' | 'unknown';
  update: GoogleUpdate | null;
  coming: { name: string; said: string; about: string | null; url: string } | null;
  recent: GoogleUpdate[];
}

let now: Told = {};
const ears = new Set<(t: Told) => void>();
export function tell(t: Told): void {
  now = { ...now, ...t };
  for (const hear of ears) hear(now);
}
/** Hears what was said last at once, and everything after. */
export function listen(hear: (t: Told) => void): () => void {
  ears.add(hear);
  hear(now);
  return () => void ears.delete(hear);
}

/** Inboxes anyone can have say nothing about a website. */
const FREE =
  /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|proton|protonmail|pm|aol|gmx|zoho|zohomail|yandex|mail|rediffmail|fastmail|hey|tutanota|qq|163|126|duck)\./;
/** you@mysite.com is a fair guess at mysite.com; a half-typed address is no guess at all. */
export function siteOf(email: string): string {
  const host = /@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(email.trim())?.[1]?.toLowerCase() ?? '';
  return /\.[a-z]{2,}$/.test(host) && !FREE.test(host) && host.length <= 32 ? host : '';
}
