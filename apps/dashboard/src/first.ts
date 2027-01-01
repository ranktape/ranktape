interface FirstList {
  routes: Array<{ at: string; urls: string[] }>;
}

export const FIRST_MAX = 28;
export const FIRST_ROUTES = 4;

const OURS = /^\/api\/[\w\-./?=&%~+:,@*!]*$/;

export function safeAddress(u: unknown): u is string {
  return (
    typeof u === 'string' &&
    u.length <= 600 &&
    OURS.test(u) &&
    !u.includes('//') &&
    !u.includes('..') &&
    !/%2e|%2f|%5c/i.test(u.split('?')[0]!)
  );
}

const NUMBERS_FIRST = /^\/api\/sites(\?|\/[^/]+\/(overview|timeseries|realtime)(\?|$))/;

export function readFirst(text: string | null): FirstList | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as { routes?: unknown };
    if (!raw || !Array.isArray(raw.routes)) return null;
    const routes = raw.routes
      .filter(
        (r): r is { at: string; urls: unknown[] } =>
          Boolean(r) && typeof (r as { at?: unknown }).at === 'string' && Array.isArray((r as { urls?: unknown }).urls),
      )
      .map((r) => ({ at: r.at, urls: [...new Set(r.urls.filter(safeAddress))].slice(0, FIRST_MAX) }))
      .slice(0, FIRST_ROUTES);
    return { routes };
  } catch {
    return null;
  }
}

export function addressesFor(list: FirstList | null, at: string): { now: string[]; later: string[] } {
  const urls =
    list?.routes
      .find((r) => r.at === at)
      ?.urls.filter(safeAddress)
      .slice(0, FIRST_MAX) ?? [];
  return { now: urls.filter((u) => NUMBERS_FIRST.test(u)), later: urls.filter((u) => !NUMBERS_FIRST.test(u)) };
}

export function withRoute(list: FirstList | null, at: string, urls: string[]): FirstList {
  const mine = [...new Set(urls.filter(safeAddress))].slice(0, FIRST_MAX);
  return { routes: [{ at, urls: mine }, ...(list?.routes ?? []).filter((r) => r.at !== at)].slice(0, FIRST_ROUTES) };
}
