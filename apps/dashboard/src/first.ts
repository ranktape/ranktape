/**
 * The list of questions a screen asked the server when it was last opened (api.ts sends them all at once the
 * next time). Only the rules live here, with no browser in them, so they can be tested: what may be written
 * down, what may be asked again, and in which order.
 */

interface FirstList {
  /** newest first: the address bar when the dashboard was opened, and what that screen then asked for */
  routes: Array<{ at: string; urls: string[] }>;
}

/** Enough for a whole screen. A longer list would only add the reports far down the page. */
export const FIRST_MAX = 28;
/** The few addresses an owner really opens the dashboard at (the bare address, a bookmark, yesterday's tab). */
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

/**
 * The numbers an owner looks at first. They are asked first; lists and deep reports follow, so they can't
 * hold these up.
 */
const NUMBERS_FIRST = /^\/api\/sites(\?|\/[^/]+\/(overview|timeseries|realtime)(\?|$))/;

/** What was written down, read back. */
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

/** What to ask for when the dashboard opens at this address: the numbers now, the rest a moment later. */
export function addressesFor(list: FirstList | null, at: string): { now: string[]; later: string[] } {
  const urls =
    list?.routes
      .find((r) => r.at === at)
      ?.urls.filter(safeAddress)
      .slice(0, FIRST_MAX) ?? [];
  return { now: urls.filter((u) => NUMBERS_FIRST.test(u)), later: urls.filter((u) => !NUMBERS_FIRST.test(u)) };
}

/** The list with this opening written in: newest first, one entry per address, the oldest dropped. */
export function withRoute(list: FirstList | null, at: string, urls: string[]): FirstList {
  const mine = [...new Set(urls.filter(safeAddress))].slice(0, FIRST_MAX);
  return { routes: [{ at, urls: mine }, ...(list?.routes ?? []).filter((r) => r.at !== at)].slice(0, FIRST_ROUTES) };
}
