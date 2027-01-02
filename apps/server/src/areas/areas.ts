import { areaFor, splitWhere } from '@ranktape/shared/src/areas';
import { hostAllowed, type Site, type WatchArea, type WatchSettings } from '../db/app';
import { rolesOfVisitor } from '../ingest/identity';

/**
 * What the owner chose to watch. A website is its public pages plus, often, an app behind a sign-in, with
 * people in different roles (admins, sellers, members). The public pages are always watched: they are what
 * search engines and AI answers send people to. Each part of the app, and each role the app names, is the
 * owner's choice.
 *
 * Switched off means: page views, time on page and clicks there are not kept, and nothing there is recorded.
 * The site's own events (ranktape.track, purchases) and sign-ins (ranktape.identify) still count, so a
 * sign-up or a sale made inside the app is never lost.
 */

export const MOST_AREAS = 30;
const MOST_ROLES = 30;

/** The kinds of hit an unwatched area drops. Events and sign-ins are kept (see above). */
const DROPPED_THERE = new Set(['pageview', 'engagement', 'ping', 'clicks']);

/** An area as the owner typed it, made regular: "/dashboard", "app.example.com", "app.example.com/admin". */
function cleanWhere(input: unknown, site: Site): string | null {
  if (typeof input !== 'string') return null;
  let w = input.trim().toLowerCase();
  if (/^https?:\/\//.test(w)) {
    try {
      const u = new URL(w);
      w = u.hostname + (u.pathname === '/' ? '' : u.pathname);
    } catch {
      return null;
    }
  }
  w = w.split(/[?#]/)[0]!.replace(/\/{2,}/g, '/');
  if (w.length > 1 && w.endsWith('/')) w = w.slice(0, -1);
  if (!w || w.length > 200 || /[\s\u0000-\u001f*"'<>\\]/.test(w)) return null;
  const parts = splitWhere(w);
  if (parts.host && (!/^[a-z0-9.-]+$/.test(parts.host) || !hostAllowed(site, parts.host))) return null;
  // The site's own domain is every host's: "example.com/dashboard" is "/dashboard".
  const host = parts.host === site.domain.replace(/:\d+$/, '').replace(/^www\./, '') ? '' : parts.host;
  // "/" alone, or the domain alone, would be the whole public website, which is always watched.
  if (!host && parts.path.length < 2) return null;
  return host + parts.path;
}

const ROLE_RE = /^[\p{L}\p{N}][\p{L}\p{N} '&/_.-]{0,39}$/u;
const cleanRole = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return ROLE_RE.test(s) ? s : null;
};

/** The owner's choice, checked. Throws a plain sentence when something can't be kept. */
export function cleanWatch(body: unknown, site: Site, now = Date.now()): WatchSettings {
  const b = (body ?? {}) as { areas?: unknown; roles?: unknown };
  const areas: WatchArea[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(b.areas) ? b.areas : []) {
    const a = (raw ?? {}) as Record<string, unknown>;
    const where = cleanWhere(a.where, site);
    if (!where)
      throw new Error(
        `"${String(a.where ?? '').slice(0, 60)}" is not a part of ${site.domain}. Write it like /dashboard or app.${site.domain.replace(/:\d+$/, '')}.`,
      );
    if (seen.has(where)) continue;
    const role = cleanRole(a.role);
    if (!role) throw new Error(`Name who uses ${where}, in a few words (like "Admins").`);
    const count = a.count === true;
    seen.add(where);
    // Recording needs a counted visit: a part that isn't counted is never recorded.
    areas.push({ where, role, count, rec: count && a.rec === true });
  }
  if (areas.length > MOST_AREAS) throw new Error(`Up to ${MOST_AREAS} parts of a website.`);
  const roles: WatchSettings['roles'] = [];
  const names = new Set<string>();
  for (const raw of Array.isArray(b.roles) ? b.roles : []) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = cleanRole(r.name)?.toLowerCase();
    if (!name) throw new Error('A role is a short name, like "admin".');
    if (names.has(name)) continue;
    names.add(name);
    roles.push({ name, count: r.count === true });
  }
  if (roles.length > MOST_ROLES) throw new Error(`Up to ${MOST_ROLES} roles.`);
  return { areas, roles, at: now };
}

/** The area a page is in, or null for the public website. */
export function watchArea(site: Site, host: string, path: string): WatchArea | null {
  const areas = site.settings.watch?.areas;
  return areas?.length ? areaFor(areas, host, path) : null;
}

/** Roles whose page views the owner chose not to count. */
const offRoles = (site: Site): string[] => site.settings.watch?.roles?.filter((r) => !r.count).map((r) => r.name) ?? [];

/**
 * Is this person in a role the owner chose not to watch? One cached read per visitor, and only on sites that
 * chose.
 */
async function roleUnwatched(site: Site, visitorId: string): Promise<boolean> {
  const off = offRoles(site);
  if (!off.length) return false;
  const mine = await rolesOfVisitor(site.id, visitorId);
  return mine.some((r) => off.includes(r));
}

/** Whether a hit of this kind, on this page, by this person, is kept. */
export async function watched(
  site: Site,
  kind: string,
  host: string,
  path: string,
  visitorId: string,
): Promise<boolean> {
  if (!DROPPED_THERE.has(kind)) return true;
  const area = watchArea(site, host, path);
  if (area && !area.count) return false;
  return !(await roleUnwatched(site, visitorId));
}

/** Whether a piece of a recording made on this page, by this person, may be kept. */
export async function recordable(site: Site, host: string, path: string, visitorId: string): Promise<boolean> {
  const area = watchArea(site, host, path);
  if (area && !(area.count && area.rec)) return false;
  return !(await roleUnwatched(site, visitorId));
}

/**
 * What the recorder needs to know in the visitor's browser: each area, and whether it may be recorded (1) or
 * not (0).
 */
export function recAreas(site: Site): Array<[string, 0 | 1]> {
  return (site.settings.watch?.areas ?? []).map((a) => [a.where, a.count && a.rec ? 1 : 0]);
}
