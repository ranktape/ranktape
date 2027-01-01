import { freeHostOf } from '@ranktape/engine';
import { randomId } from '../lib/crypto';
import { sitesAre } from './near';
import { db } from './sql';
import { tell } from '../lib/fellback';

export { db } from './sql';

export type EarthRange = '30m' | '1d' | '2d' | '3d' | '30d' | '60d';

export interface EarthSettings {
  enabled: boolean;
  style: 'card' | 'globe';
  spot: 'tag' | 'corner';
  theme: 'auto' | 'light' | 'dark';
  minVisitors: number;
  range: EarthRange;
}

export interface WidgetSettings {
  enabled: boolean;
  scope: 'site' | 'page';
  minOnline: number;
  position: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  theme: 'auto' | 'light' | 'dark';
  accent: string;
  showRecent: boolean;
  recentEvents: Record<string, string>;
  place: 'city' | 'country' | 'none';
  showOnMobile: boolean;
  textSite: string;
  textPage: string;
  earth: EarthSettings;
  hidePaths: string[];
  dp?: boolean;
}

export interface SiteSettings {
  allowedHosts?: string[];
  movedFrom?: string[];
  trackLocalhost?: boolean;
  excludePaths?: string[];
  excludeIps?: string[];
  privatePaths?: string[];
  keyPages?: string;
  revenueSource?: 'client' | 'server';
  posthog?: boolean;
  public?: boolean;
  share?: { live?: boolean; money?: boolean };
  widget?: Partial<WidgetSettings>;
  market?: { country: string; language: string };
  look?: { country: string; language: string };
  rec?: RecSettings;
  watch?: WatchSettings;
}

export interface WatchArea {
  where: string;
  role: string;
  count: boolean;
  rec: boolean;
}

export interface WatchSettings {
  areas: WatchArea[];
  roles: Array<{ name: string; count: boolean }>;
  at: number;
}

export interface RecSettings {
  on: boolean;
  key: string;
  keySince: number;
  rate: number;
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
  public_key: string;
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
    tell("[sites] reading a site's settings", row.id, e);
  }
  return { ...row, settings };
}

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

export async function releaseDomain(id: string, domain: string): Promise<void> {
  const site = byId.get(id);
  if (!site) return;
  if (site.domain !== domain) {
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

export const isNamed = (s: Site, name: string): boolean =>
  s.domain === name || (s.settings.movedFrom ?? []).includes(name);

export function ownHosts(site: Site): string[] {
  const bare = site.domain.replace(/:\d+$/, '');
  const since = freeHostOf(bare)
    ? (site.settings.allowedHosts ?? []).filter((h) => !h.includes('*') && !freeHostOf(h))
    : [];
  return [
    ...new Set([bare, ...(site.settings.movedFrom ?? []), ...since].map((h) => h.toLowerCase().replace(/^www\./, ''))),
  ];
}
export const ownHostnames = (site: Site): string[] => ownHosts(site).flatMap((h) => [h, `www.${h}`]);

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

export async function kvGet<T>(k: string): Promise<T | null> {
  const row = await db.get<{ v: string }>('SELECT v FROM kv WHERE k = ?', k);
  if (!row) return null;
  try {
    return JSON.parse(row.v) as T;
  } catch (e) {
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
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  await db.run('DELETE FROM salts WHERE day <> ? AND day <> ?', day, yesterday);
  saltCache = { day, salt: row.salt };
  return row.salt;
}

export async function yesterdaySalt(now = new Date()): Promise<string | null> {
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  return (await db.get<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day))?.salt ?? null;
}
