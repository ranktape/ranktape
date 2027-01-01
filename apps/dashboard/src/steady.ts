export function retryAfterSeconds(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const n = Number(header);
  if (Number.isFinite(n)) return n >= 0 ? n : undefined;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, (at - now) / 1000) : undefined;
}

const FRESH_ANY_MS = 2_000;
const FRESH_QUIET_MS = 15_000;

export function stillFresh(age: number, since: number, now: number): boolean {
  return age < FRESH_ANY_MS || (age < FRESH_QUIET_MS && since === now);
}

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
