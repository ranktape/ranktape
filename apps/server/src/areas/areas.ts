import { areaFor, splitWhere } from '@ranktape/shared/src/areas';
import { hostAllowed, type Site, type WatchArea, type WatchSettings } from '../db/app';
import { rolesOfVisitor } from '../ingest/identity';

export const MOST_AREAS = 30;
const MOST_ROLES = 30;

const DROPPED_THERE = new Set(['pageview', 'engagement', 'ping', 'clicks']);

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
  const host = parts.host === site.domain.replace(/:\d+$/, '').replace(/^www\./, '') ? '' : parts.host;
  if (!host && parts.path.length < 2) return null;
  return host + parts.path;
}

const ROLE_RE = /^[\p{L}\p{N}][\p{L}\p{N} '&/_.-]{0,39}$/u;
const cleanRole = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return ROLE_RE.test(s) ? s : null;
};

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

export function watchArea(site: Site, host: string, path: string): WatchArea | null {
  const areas = site.settings.watch?.areas;
  return areas?.length ? areaFor(areas, host, path) : null;
}

const offRoles = (site: Site): string[] => site.settings.watch?.roles?.filter((r) => !r.count).map((r) => r.name) ?? [];

async function roleUnwatched(site: Site, visitorId: string): Promise<boolean> {
  const off = offRoles(site);
  if (!off.length) return false;
  const mine = await rolesOfVisitor(site.id, visitorId);
  return mine.some((r) => off.includes(r));
}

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

export async function recordable(site: Site, host: string, path: string, visitorId: string): Promise<boolean> {
  const area = watchArea(site, host, path);
  if (area && !(area.count && area.rec)) return false;
  return !(await roleUnwatched(site, visitorId));
}

export function recAreas(site: Site): Array<[string, 0 | 1]> {
  return (site.settings.watch?.areas ?? []).map((a) => [a.where, a.count && a.rec ? 1 : 0]);
}
