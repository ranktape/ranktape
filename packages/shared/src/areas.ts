/**
 * The parts of a website its owner chose to watch, or not: "/dashboard", "app.example.com",
 * "app.example.com/admin". The server and the recorder both decide with this one matcher, so what is counted
 * and what is recorded never disagree.
 *
 * The most exact area wins: a host with a path beats a path, a path beats a whole host, a longer path beats a
 * shorter one. Upper and lower case are the same address, as most servers treat them.
 */

export interface Where {
  /** '' when the area is on every host of the site */
  host: string;
  /** '' when the area is a whole host */
  path: string;
}

const bareHost = (h: string): string =>
  h
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');

/**
 * "app.example.com/admin" → { host: 'app.example.com', path: '/admin' }; "/admin" → { host: '', path:
 * '/admin' }.
 */
export function splitWhere(where: string): Where {
  const w = where.trim().toLowerCase();
  if (w.startsWith('/')) return { host: '', path: w };
  const cut = w.indexOf('/');
  return cut < 0 ? { host: bareHost(w), path: '' } : { host: bareHost(w.slice(0, cut)), path: w.slice(cut) };
}

const inside = (path: string, area: string): boolean => path === area || path.startsWith(area + '/');

/** How exact an area is, for the one that matches best. */
const exactness = (w: Where): number => (w.path ? 10_000 + w.path.length : 0) + (w.host ? 5_000 : 0);

/** The area a page belongs to, or null when it is in none (then it is the public website). */
export function areaFor<T extends { where: string }>(areas: readonly T[], host: string, path: string): T | null {
  if (!areas.length) return null;
  const h = bareHost(host);
  const p = path.toLowerCase().replace(/\/{2,}/g, '/');
  let best: T | null = null;
  let bestScore = -1;
  for (const a of areas) {
    const w = splitWhere(a.where);
    if (w.host && w.host !== h) continue;
    if (w.path && !inside(p, w.path)) continue;
    const score = exactness(w);
    if (score > bestScore) {
      best = a;
      bestScore = score;
    }
  }
  return best;
}
