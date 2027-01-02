/** The words of an error, short enough for one log line. */
export function why(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300);
}

/** How often the same failure is written down. A database that is down fails on every visit at once. */
const QUIET_MS = 10_000;
const lastSaid = new Map<string, { at: number; more: number }>();

/** Says what failed: "[grow] the market map failed for example.com: <the error>". */
export function tell(what: string, who: string, e: unknown, now = Date.now()): void {
  const last = lastSaid.get(what);
  if (last && now - last.at < QUIET_MS) {
    last.more++;
    return;
  }
  const more = last?.more
    ? ` (and ${last.more} more like it in the ${Math.round((now - last.at) / 1000)}s before)`
    : '';
  if (lastSaid.size > 2000) lastSaid.clear();
  lastSaid.set(what, { at: now, more: 0 });
  console.error(`${what} failed for ${who}: ${why(e)}${more}`);
}

/**
 * A fallback that says what failed before it stands in: `.catch(orElse(null, '[grow] the market map',
 * site.domain))` logs "[grow] the market map failed for example.com: <the error>" and answers null.
 *
 * A fallback that would be shown as a number (a 0 nobody counted) is not a fallback at all: the screen says
 * "couldn't tell" instead.
 */
export function orElse<T>(value: T, what: string, who: string): (e: unknown) => T {
  return (e) => {
    tell(what, who, e);
    return value;
  };
}
