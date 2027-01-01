export function why(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300);
}

const QUIET_MS = 10_000;
const lastSaid = new Map<string, { at: number; more: number }>();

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

export function orElse<T>(value: T, what: string, who: string): (e: unknown) => T {
  return (e) => {
    tell(what, who, e);
    return value;
  };
}
