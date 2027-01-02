import { db } from '../db/app';

/**
 * What was bought for a workspace this month, held against the limits in .env (limits.ts): keywords whose numbers were asked for,
 * and looks at Google and ChatGPT. Counted in memory the moment it happens and saved every minute, so nobody waits for the
 * database while something is bought for them.
 */
export type Meter = 'keywords' | 'looks';

const pending = new Map<string, number>();
const monthOf = (at: Date): string => at.toISOString().slice(0, 7);
const keyOf = (teamId: string, month: string, what: Meter): string => `${teamId}|${month}|${what}`;

/** Below zero gives one back: a look that came to nothing was not bought. */
export function count(teamId: string, what: Meter, n = 1, now = new Date()): void {
  const k = keyOf(teamId, monthOf(now), what);
  pending.set(k, (pending.get(k) ?? 0) + n);
}

let line: Promise<unknown> = Promise.resolve();
/** One after another: a save and a question never overlap, so a number is in the database or in memory, never in both. */
function inLine<T>(job: () => Promise<T>): Promise<T> {
  const mine = line.then(job);
  line = mine.catch(() => undefined);
  return mine;
}

export const flushUsage = (): Promise<void> =>
  inLine(async () => {
    for (const [k, n] of [...pending]) {
      const [team, month, what] = k.split('|');
      // A workspace that was deleted meanwhile has no row in teams, and nothing is kept for it.
      await db.run(
        `INSERT INTO meters (team_id, month, what, n) SELECT t.id, ?::text, ?::text, ?::bigint FROM teams t WHERE t.id = ?
         ON CONFLICT (team_id, month, what) DO UPDATE SET n = meters.n + excluded.n`,
        month,
        what,
        n,
        team,
      );
      // What was counted while this was saved waits for the next time.
      const left = (pending.get(k) ?? 0) - n;
      if (left) pending.set(k, left);
      else pending.delete(k);
    }
  });

/** How much of one meter a workspace has used in the month of `now`, up to this moment. */
export const used = (teamId: string, what: Meter, now = Date.now()): Promise<number> =>
  inLine(async () => {
    const month = monthOf(new Date(now));
    const row = await db.get<{ n: number }>(
      'SELECT n FROM meters WHERE team_id = ? AND month = ? AND what = ?',
      teamId,
      month,
      what,
    );
    return Number(row?.n ?? 0) + (pending.get(keyOf(teamId, month, what)) ?? 0);
  });

/** Saves every minute. Returns the stop, which saves once more. */
export function startUsageLoop(): () => Promise<void> {
  const save = () =>
    void flushUsage().catch((e) => console.error('[usage] not saved, tried again in a minute:', (e as Error).message));
  const timer = setInterval(save, 60_000);
  return async () => {
    clearInterval(timer);
    await flushUsage();
  };
}

/** For tests: nothing is waiting to be saved. */
export const forgetUsage = (): void => pending.clear();
