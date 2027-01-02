import { freeHostOf } from '@ranktape/engine';
import { randomId } from '../lib/crypto';
import { sitesAre } from './near';
import { db } from './sql';
import { tell } from '../lib/fellback';

/**
 * App data in Postgres: accounts, sites, settings, links, goals… Everything except the high-volume analytics
 * events, which live in ClickHouse. The schema is in db/schema.ts; db/sql.ts opens the connection. Sites are
 * kept in memory too, because every visit we collect looks its site up.
 */
export { db } from './sql';

// sites

/** The live-visitors trust widget, shown on the customer's own website. Real data only. */
/** RankTape Earth on the customer's own website: a landscape card, or a small globe in the corner. */
/** How far back the Earth on a website counts: the last 30 minutes, or 1 to 60 days. */
export type EarthRange = '30m' | '1d' | '2d' | '3d' | '30d' | '60d';

export interface EarthSettings {
  enabled: boolean;
  style: 'card' | 'globe';
  /** where it shows: only where the owner puts the tag, or also floating in a corner of pages without one */
  spot: 'tag' | 'corner';
  theme: 'auto' | 'light' | 'dark';
  /** stay hidden while fewer people than this came in the chosen time (never inflates numbers) */
  minVisitors: number;
  range: EarthRange;
}

export interface WidgetSettings {
  enabled: boolean;
  /** what to count: everyone on the site, or people on the same page */
  scope: 'site' | 'page';
  /** hide the widget when fewer people than this are online (never inflates numbers) */
  minOnline: number;
  position: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  theme: 'auto' | 'light' | 'dark';
  accent: string;
  /** show anonymized recent actions */
  showRecent: boolean;
  /** which event names count as recent actions, and how to describe them */
  recentEvents: Record<string, string>;
  /** how precisely to describe places in recent actions */
  place: 'city' | 'country' | 'none';
  showOnMobile: boolean;
  /** custom texts; {n} becomes the number */
  textSite: string;
  textPage: string;
  earth: EarthSettings;
  /** paths where the widget stays hidden (globs) */
  hidePaths: string[];
  /** the owner shows their Domain Performance to everybody, as a badge */
  dp?: boolean;
}

export interface SiteSettings {
  /** extra hostnames allowed to send data (the site domain and its subdomains always are) */
  allowedHosts?: string[];
  /**
   * the addresses this site had before (moveSite): a tag still naming one of them is this site's, and visits
   * there count
   */
  movedFrom?: string[];
  /** count visits from localhost (off by default, like most analytics tools) */
  trackLocalhost?: boolean;
  /** paths to ignore completely (globs) */
  excludePaths?: string[];
  /** visitor IPs to ignore (e.g. your own office) */
  excludeIps?: string[];
  /**
   * addresses only the owner should open (an admin panel): kept out of every public number and watched on
   * their own (private/private.ts). Only a signed-in person changes this list.
   */
  privatePaths?: string[];
  /** regex for "buying intent" pages; default covers pricing/checkout/signup… */
  keyPages?: string;
  /** where revenue comes from: the browser (ranktape('Purchase', {revenue})) or payment webhooks */
  revenueSource?: 'client' | 'server';
  /**
   * PostHog is connected (connect/posthog.ts): page views keep PostHog's browser id so its events find their
   * visit
   */
  posthog?: boolean;
  /** public dashboard (read-only) */
  public?: boolean;
  /** what a share link or the public dashboard shows beyond totals; both off until the owner turns them on */
  share?: { live?: boolean; money?: boolean };
  widget?: Partial<WidgetSettings>;
  /** which Google the site stands on, when the owner chose (grow/market.ts) */
  market?: { country: string; language: string };
  /** which Google "See it live" opens, when the owner chose another (grow/market.ts) */
  look?: { country: string; language: string };
  /** sealed recordings (rec/rec.ts); off until the owner turns them on and makes their key */
  rec?: RecSettings;
  /** what the owner chose to watch: their app's areas and the roles their app names (areas/areas.ts) */
  watch?: WatchSettings;
}

/**
 * One part of the website: a path ("/dashboard"), a host ("app.example.com"), or both
 * ("app.example.com/admin").
 */
export interface WatchArea {
  where: string;
  /** who uses it, in the owner's words: "Admins", "Sellers", "Signed-in users" */
  role: string;
  /** page views, time and clicks there are counted */
  count: boolean;
  /** visits there can be recorded (only when counted, and only when recordings are on) */
  rec: boolean;
}

export interface WatchSettings {
  areas: WatchArea[];
  /** roles the site's own app names (ranktape.identify(id, { role })): whose page views count */
  roles: Array<{ name: string; count: boolean }>;
  /** when the owner last chose */
  at: number;
}

export interface RecSettings {
  on: boolean;
  /**
   * the public half of the owner's key (packages/shared/src/seal.ts): visitors' browsers lock recordings with
   * it
   */
  key: string;
  /** when this key was made: boxes from before were locked with an older key, which this one can't open */
  keySince: number;
  /** share of visits recorded, 0.01 to 1 */
  rate: number;
  /** 'hide': every word on the page shows as ***, not only what people type */
  text: 'show' | 'hide';
}

export interface Site {
  id: string;
  domain: string;
  name: string;
  timezone: string;
  currency: string;
  created_at: number;
  team_id: string | null;
  settings: SiteSettings;
  /** public id used by the widget and badges (safe to show) */
  public_key: string;
  /** secret token for a private read-only share link */
  share_token: string | null;
  deleted_at: number | null;
}

type SiteRow = Omit<Site, 'settings'> & { settings: string };

const byDomain = new Map<string, Site>();
const byId = new Map<string, Site>();
const byPublicKey = new Map<string, Site>();
sitesAre((id) => byId.has(id));

function parse(row: SiteRow): Site {
  let settings: SiteSettings = {};
  try {
    settings = JSON.parse(row.settings || '{}');
  } catch (e) {
    // We wrote it ourselves, so unreadable means something broke: the defaults stand in.
    tell("[sites] reading a site's settings", row.id, e);
  }
  return { ...row, settings };
}

/**
 * Reads every active site into memory. The maps are swapped only once the rows are in, so lookups never see a
 * half-empty list.
 */
export async function loadSites(): Promise<void> {
  const rows = await db.all<SiteRow>('SELECT * FROM sites WHERE deleted_at IS NULL ORDER BY created_at');
  byDomain.clear();
  byId.clear();
  byPublicKey.clear();
  for (const row of rows) {
    const s = parse(row);
    byDomain.set(s.domain, s);
    byId.set(s.id, s);
    byPublicKey.set(s.public_key, s);
  }
  for (const s of byId.values()) rememberOldNames(s);
}

/** A site is also found by the names it had, unless another site carries that name today. */
function rememberOldNames(s: Site): void {
  for (const old of s.settings.movedFrom ?? []) if (!byDomain.has(old)) byDomain.set(old, s);
}

export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
}

/** Every active site (background jobs). */
export function listSites(): Site[] {
  return [...byId.values()];
}

export function sitesForTeams(teamIds: string[]): Site[] {
  const set = new Set(teamIds);
  return listSites().filter((s) => s.team_id && set.has(s.team_id));
}

let lastReload = 0;
export function getSite(idOrDomain: string): Site | undefined {
  const hit = byId.get(idOrDomain) ?? byDomain.get(normalizeDomain(idOrDomain));
  if (hit) return hit;
  // Another server (or the demo seeder) may have added a site: look again in the background, at most every 5
  // s.
  if (Date.now() - lastReload > 5000) {
    lastReload = Date.now();
    void loadSites().catch((e) => console.error('[sites] reload failed', (e as Error).message));
  }
  return undefined;
}

export function getSiteByPublicKey(key: string): Site | undefined {
  return byPublicKey.get(key);
}

export async function reloadSites(): Promise<void> {
  await loadSites();
}

/**
 * getSite by id, and when this copy of the server doesn't know the site yet, one look in the database for
 * that site alone. For answers that must not guess: a payment for a site that another copy added a moment ago
 * would otherwise be told the site is gone, and a payment company may stop sending after that.
 */
export async function findSite(id: string): Promise<Site | undefined> {
  const known = byId.get(id);
  if (known) return known;
  const row = await db.get<SiteRow>('SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL', id);
  if (!row) return undefined;
  const s = parse(row);
  byDomain.set(s.domain, s);
  byId.set(s.id, s);
  byPublicKey.set(s.public_key, s);
  rememberOldNames(s);
  return s;
}

function domainOf(typed: string): string {
  const domain = normalizeDomain(typed);
  if (
    !domain ||
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d+)?$/.test(domain) ||
    domain.length > 253
  ) {
    throw new Error('That does not look like a domain. Use something like example.com');
  }
  return domain;
}
const taken = (domain: string) =>
  new Error(`${domain} is already added to another workspace. Ask its owner to invite you.`);

export async function createSite(input: {
  domain: string;
  name?: string;
  timezone?: string;
  currency?: string;
  teamId?: string | null;
}): Promise<Site> {
  const domain = domainOf(input.domain);
  const existing = await db.get<SiteRow>('SELECT * FROM sites WHERE domain = ?', domain);
  if (existing && !existing.deleted_at) {
    if (input.teamId === undefined || existing.team_id === (input.teamId ?? null)) return parse(existing);
    throw taken(domain);
  }
  // A name another site moved away from is still on that site's pages, in its tag.
  const before = byDomain.get(domain);
  if (before && before.domain !== domain) {
    if (input.teamId === undefined || before.team_id === (input.teamId ?? null)) return before;
    throw taken(domain);
  }
  if (existing?.deleted_at) await db.run('DELETE FROM sites WHERE id = ?', existing.id);
  const timezone = input.timezone && isValidTimeZone(input.timezone) ? input.timezone : 'UTC';
  const currency = (input.currency || 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be a 3-letter code like USD or INR');
  const site = {
    id: randomId(12, 'abcdefghijklmnopqrstuvwxyz0123456789'),
    domain,
    name: input.name?.trim().slice(0, 80) || domain,
    timezone,
    currency,
    created_at: Date.now(),
    team_id: input.teamId ?? null,
    public_key: 'pk_' + randomId(20, 'abcdef0123456789'),
  };
  await db.run(
    'INSERT INTO sites (id, domain, name, timezone, currency, created_at, team_id, public_key, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    site.id,
    site.domain,
    site.name,
    site.timezone,
    site.currency,
    site.created_at,
    site.team_id,
    site.public_key,
    '{}',
  );
  await loadSites();
  return byId.get(site.id)!;
}

export async function updateSite(
  id: string,
  patch: Partial<Pick<Site, 'name' | 'timezone' | 'currency' | 'team_id' | 'share_token'>> & {
    settings?: SiteSettings;
  },
): Promise<Site> {
  const site = byId.get(id);
  if (!site) throw new Error('Site not found');
  if (patch.timezone !== undefined && !isValidTimeZone(patch.timezone)) throw new Error('Unknown time zone');
  if (patch.currency !== undefined && !/^[A-Z]{3}$/.test(patch.currency.toUpperCase()))
    throw new Error('Currency must be a 3-letter code');
  const next = {
    name: patch.name !== undefined ? patch.name.trim().slice(0, 80) || site.domain : site.name,
    timezone: patch.timezone ?? site.timezone,
    currency: patch.currency?.toUpperCase() ?? site.currency,
    team_id: patch.team_id !== undefined ? patch.team_id : site.team_id,
    share_token: patch.share_token !== undefined ? patch.share_token : site.share_token,
    settings: JSON.stringify(patch.settings ?? site.settings),
  };
  await db.run(
    'UPDATE sites SET name = ?, timezone = ?, currency = ?, team_id = ?, share_token = ?, settings = ? WHERE id = ?',
    next.name,
    next.timezone,
    next.currency,
    next.team_id,
    next.share_token,
    next.settings,
    id,
  );
  await loadSites();
  return byId.get(id)!;
}

/**
 * The site has a new main address (an app that got a domain of its own). Its numbers stay, and so do the
 * names it had: the tag on its pages still says the old one, and visits there still count.
 */
export async function moveSite(id: string, to: string): Promise<Site> {
  const site = byId.get(id);
  if (!site) throw new Error('Site not found');
  const domain = domainOf(to);
  if (domain === site.domain) return site;
  const there = byDomain.get(domain);
  if (there && there.id !== id)
    throw there.team_id === site.team_id
      ? new Error(`${domain} is already added as a website of its own.`)
      : taken(domain);
  const row = await db.get<SiteRow>('SELECT * FROM sites WHERE domain = ?', domain);
  if (row && !row.deleted_at) throw taken(domain);
  if (row) await db.run('DELETE FROM sites WHERE id = ?', row.id);
  const movedFrom = [...new Set([site.domain, ...(site.settings.movedFrom ?? [])])]
    .filter((d) => d !== domain)
    .slice(0, 10);
  await db.run(
    'UPDATE sites SET domain = ?, name = ?, settings = ? WHERE id = ?',
    domain,
    site.name === site.domain ? domain : site.name,
    JSON.stringify({ ...site.settings, movedFrom }),
    id,
  );
  await loadSites();
  return byId.get(id)!;
}

/**
 * Someone proved they control this domain, so the name goes to them. The old record keeps its data but gives
 * up the name (the new owner starts clean: neither side ever sees the other's numbers or payments).
 */
export async function releaseDomain(id: string, domain: string): Promise<void> {
  const site = byId.get(id);
  if (!site) return;
  if (site.domain !== domain) {
    // Only a name it had before: the site itself keeps its address.
    await updateSite(id, {
      settings: { ...site.settings, movedFrom: (site.settings.movedFrom ?? []).filter((d) => d !== domain) },
    });
    return;
  }
  await db.run(
    'UPDATE sites SET domain = ?, name = ? WHERE id = ?',
    `released-${id}.${site.domain}`,
    `${site.name} (released)`,
    id,
  );
  await loadSites();
}

/** Soft-delete: the site disappears now; its analytics rows are purged by a background job. */
export async function deleteSite(id: string): Promise<void> {
  await db.run('UPDATE sites SET deleted_at = ? WHERE id = ?', Date.now(), id);
  await loadSites();
}

export async function rotatePublicKey(id: string): Promise<Site> {
  await db.run('UPDATE sites SET public_key = ? WHERE id = ?', 'pk_' + randomId(20, 'abcdef0123456789'), id);
  await loadSites();
  return byId.get(id)!;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Is this what somebody calls the site: its address, or one it had before? */
export const isNamed = (s: Site, name: string): boolean =>
  s.domain === name || (s.settings.movedFrom ?? []).includes(name);

/**
 * The names the site itself has been open at, for reports about its own pages: its address, the ones before,
 * and for a site still at its host's free address, the domain its owner connected since. Not every allowed
 * host: a shop's checkout has pages of its own.
 */
export function ownHosts(site: Site): string[] {
  const bare = site.domain.replace(/:\d+$/, '');
  const since = freeHostOf(bare)
    ? (site.settings.allowedHosts ?? []).filter((h) => !h.includes('*') && !freeHostOf(h))
    : [];
  return [
    ...new Set([bare, ...(site.settings.movedFrom ?? []), ...since].map((h) => h.toLowerCase().replace(/^www\./, ''))),
  ];
}
/** The same, as a page's hostname may be written in a visit. */
export const ownHostnames = (site: Site): string[] => ownHosts(site).flatMap((h) => [h, `www.${h}`]);

/** Is this hostname allowed to send data for the site? */
export function hostAllowed(site: Site, hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  const bare = site.domain.replace(/:\d+$/, '');
  if (host === bare || host.endsWith('.' + bare)) return true;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(host) || host.endsWith('.localhost'))
    return Boolean(site.settings.trackLocalhost);
  for (const extra of site.settings.allowedHosts ?? []) {
    const e = extra.toLowerCase().replace(/^www\./, '');
    if (host === e || (e.startsWith('*.') && host.endsWith(e.slice(1)))) return true;
  }
  return (site.settings.movedFrom ?? []).includes(host);
}

// small key/value store (snapshots, caches)

export async function kvGet<T>(k: string): Promise<T | null> {
  const row = await db.get<{ v: string }>('SELECT v FROM kv WHERE k = ?', k);
  if (!row) return null;
  try {
    return JSON.parse(row.v) as T;
  } catch (e) {
    // We wrote it: text that doesn't read back is damage, not an answer.
    tell('[kv] reading a saved value', k, e);
    return null;
  }
}

export async function kvSet(k: string, v: unknown): Promise<void> {
  await db.run(
    'INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at',
    k,
    JSON.stringify(v),
    Date.now(),
  );
}

// cookieless visitor salt

/**
 * Daily salt for cookieless visitor hashing. Old salts are deleted, so yesterday's hashes can never be linked
 * to today's: that is the privacy guarantee.
 */
let saltCache: { day: string; salt: string } | null = null;
export async function dailySalt(now = new Date()): Promise<string> {
  const day = now.toISOString().slice(0, 10);
  if (saltCache?.day === day) return saltCache.salt;
  let row = await db.get<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day);
  if (!row) {
    const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
    await db.run('INSERT INTO salts (day, salt) VALUES (?, ?) ON CONFLICT (day) DO NOTHING', day, salt);
    row = (await db.get<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day))!;
  }
  // Yesterday's salt is kept for one more day only so a visit that crosses midnight (UTC) stays one visit.
  // Anything older is deleted.
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  await db.run('DELETE FROM salts WHERE day <> ? AND day <> ?', day, yesterday);
  saltCache = { day, salt: row.salt };
  return row.salt;
}

/** Yesterday's salt, if we still have it (used only to continue visits across midnight). */
export async function yesterdaySalt(now = new Date()): Promise<string | null> {
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  return (await db.get<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day))?.salt ?? null;
}
