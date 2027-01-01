export interface Where {
  host: string;
  path: string;
}

const bareHost = (h: string): string =>
  h
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');

export function splitWhere(where: string): Where {
  const w = where.trim().toLowerCase();
  if (w.startsWith('/')) return { host: '', path: w };
  const cut = w.indexOf('/');
  return cut < 0 ? { host: bareHost(w), path: '' } : { host: bareHost(w.slice(0, cut)), path: w.slice(cut) };
}

const inside = (path: string, area: string): boolean => path === area || path.startsWith(area + '/');

const exactness = (w: Where): number => (w.path ? 10_000 + w.path.length : 0) + (w.host ? 5_000 : 0);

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
