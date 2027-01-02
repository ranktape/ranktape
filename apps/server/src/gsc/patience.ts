import { totalmem } from 'node:os';
import type { Ask } from '../connect/composio';
import { setIntegrationStatus, type Integration } from '../revenue/integrations';

const DAY = 86_400_000;

/** How many websites are read at the same time. */
export const AT_ONCE = totalmem() > 3e9 ? 6 : 2;

/** How long to wait before asking again, each time. */
export const WAITS = [2_000, 10_000];
/** The same while somebody is on their way back from Google and looks at an empty page. */
export const SOON = [500, 2_000];

/** Only the owner can change these: the access was taken away, or the property is gone. */
const NO =
  /invalid_grant|is not connected|cannot read that property|Google Analytics refused|\b(?:returned|answered) 40[04]\b/i;
export const isNo = (e: unknown): boolean => NO.test(e instanceof Error ? e.message : String(e));

/** One piece of work, done again after a moment when it failed in a way that passes. */
export async function again<T>(
  work: () => Promise<T>,
  waits: number[] = WAITS,
  busy: (r: T) => boolean = () => false,
): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      const r = await work();
      if (n >= waits.length || !busy(r)) return r;
    } catch (e) {
      if (n >= waits.length || isNo(e)) throw e;
    }
    await Bun.sleep(waits[n]!);
  }
}

/** The same questions, asked again when Google is busy or doesn't answer. */
export const patient =
  (ask: Ask, waits?: number[]): Ask =>
  (url, init) =>
    again(
      () => ask(url, init),
      waits,
      (r) => r.status === 429 || r.status >= 500,
    );

export async function onlyBusy(res: Response): Promise<boolean> {
  const said = (await res.json().catch(() => null)) as {
    error?: { errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> };
  } | null;
  const reasons = [...(said?.error?.errors ?? []), ...(said?.error?.details ?? [])]
    .map((x) => x.reason ?? '')
    .join(' ');
  return /(quota|limit)_?exceeded|accessNotConfigured|SERVICE_DISABLED/i.test(reasons);
}

/** The owner picked another property in the middle of a read: that read stops, and its days don't count. */
export const OTHER = 'another property was picked';

/**
 * A failed read. `no`: the words for a real no, said at once. Anything else passes, and the screens
 * themselves say which day the numbers stop at (Connect.tsx, Search.tsx). Only a connection that never
 * brought any, and hasn't moved for three days, is told so: "Reading" would no longer be true.
 */
export async function afterFailure(i: Integration, no: string | null, now: number): Promise<void> {
  if (no) return setIntegrationStatus(i.id, 'error', no, now);
  if (Number(i.config.lastSyncAt) || i.status === 'error' || now - Number(i.updated_at) < 3 * DAY) return;
  await setIntegrationStatus(i.id, 'error', "We couldn't read it yet. We keep trying; connecting again can help.", now);
}

/**
 * A connection that was told no is asked again once a day, so it heals by itself when the access is given
 * back.
 */
export const restingAfterNo = (i: Integration, now: number): boolean =>
  i.status === 'error' && now - Number(i.last_error_at ?? 0) < 20 * 3_600_000;
