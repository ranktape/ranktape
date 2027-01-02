/**
 * The rules that keep the dashboard steady when the server is busy and light on it when people press around
 * quickly: how long to wait before asking again, and when an answer just had is still good enough. Pure, so
 * tests reach them.
 */

/** Retry-After in seconds, from either of its two forms (seconds, or a date). */
export function retryAfterSeconds(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const n = Number(header);
  if (Number.isFinite(n)) return n >= 0 ? n : undefined;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, (at - now) / 1000) : undefined;
}

/** Coming back to a screen this soon after its answer came, the answer is still the answer: no new trip. */
const FRESH_ANY_MS = 2_000;
/** This soon, as long as nothing has said the data changed since (no visit arrived, nothing saved). */
const FRESH_QUIET_MS = 15_000;

/**
 * Whether an answer that arrived `age` ms ago, with `since` changes heard then and `now` heard now, still
 * stands.
 */
export function stillFresh(age: number, since: number, now: number): boolean {
  return age < FRESH_ANY_MS || (age < FRESH_QUIET_MS && since === now);
}

/**
 * How long to wait before asking again after a failed answer: growing each time, a little different for every
 * screen (so they don't all come back at once), and never sooner than the server's Retry-After.
 */
export function retryWait(
  e: { code?: string; retryAfter?: number } | null,
  status: number,
  tries: number,
  jitter = Math.random(),
): number {
  const busy = e?.code === 'busy' || status === 429;
  const grown = busy
    ? 1000 * 2 ** tries + jitter * 1000
    : status === 0
      ? Math.min(8000, 500 * 2 ** tries)
      : Math.min(30_000, 2000 * 2 ** tries);
  const asked = e?.retryAfter !== undefined ? e.retryAfter * 1000 + jitter * 500 : 0;
  return Math.max(grown, asked);
}
