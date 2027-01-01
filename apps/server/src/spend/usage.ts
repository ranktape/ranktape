import { db } from '../db/app';

export type Meter = 'events' | 'ai' | 'keywords' | 'looks' | 'visitors' | 'waiting';
type Counter = Meter | `s:${string}` | `d:${string}`;

const pending = new Map<string, number>();
const going = new Map<string, number>();
let saving: Promise<void> | null = null;

interface Saved {
  at: number;
  n: Promise<number>;
  asked: { begun: boolean };
  got?: number;
}
const saved = new Map<string, Saved>();
const reading = new Set<Promise<number>>();
const AGAIN_MS = 3_600_000;

function monthKey(d = new Date()): string {
  return d.toISOString().slice(0, 7);
}
const keyOf = (teamId: string, month: string, what: Counter) => `${teamId}|${month}|${what}`;

export function count(teamId: string, what: Counter, n = 1, now = new Date()): void {
  const k = keyOf(teamId, monthKey(now), what);
  pending.set(k, (pending.get(k) ?? 0) + n);
}

async function save(batch: Array<[string, number]>): Promise<void> {
  const rows = batch.map(([k, n]) => [...(k.split('|') as [string, string, Counter]), n] as const);
  const put = async (events: boolean) => {
    const some = rows.filter((r) => (r[2] === 'events') === events);
    for (let i = 0; i < some.length; i += 500) {
      const chunk = some.slice(i, i + 500);
      const from = `FROM (VALUES ${chunk.map(() => '(?, ?, ?, ?::bigint)').join(', ')}) AS v(team_id, month, what, n) WHERE EXISTS (SELECT 1 FROM teams t WHERE t.id = v.team_id)`;
      await db.run(
        events
          ? `INSERT INTO usage (team_id, month, events) SELECT v.team_id, v.month, v.n ${from} ON CONFLICT (team_id, month) DO UPDATE SET events = usage.events + excluded.events`
          : `INSERT INTO meters (team_id, month, what, n) SELECT v.team_id, v.month, v.what, v.n ${from} ON CONFLICT (team_id, month, what) DO UPDATE SET n = meters.n + excluded.n`,
        ...chunk.flat(),
      );
      for (const [team, month, what, n] of chunk) {
        const k = keyOf(team, month, what);
        going.delete(k);
        const had = saved.get(k);
        if (had?.asked.begun)
          saved.set(
            k,
            kept({ ...had, n: had.n.then((x) => x + n), ...(had.got === undefined ? {} : { got: had.got + n }) }),
          );
      }
    }
  };
  await put(true);
  await put(false);
}

const ended = (): Promise<unknown> => Promise.allSettled([saving]);

export async function flushUsage(): Promise<void> {
  while (saving) await ended();
  if (!pending.size) return;
  const batch = [...pending];
  pending.clear();
  for (const [k, n] of batch) going.set(k, n);
  saving = (async () => {
    await Promise.allSettled([...reading]);
    await save(batch);
  })();
  try {
    await saving;
  } catch (e) {
    for (const [k, n] of batch) if (going.has(k)) pending.set(k, (pending.get(k) ?? 0) + n);
    throw e;
  } finally {
    saving = null;
    for (const [k] of batch) going.delete(k);
  }
}

function kept(one: Saved): Saved {
  if (one.got === undefined)
    one.n.then(
      (n) => (one.got = n),
      () => undefined,
    );
  return one;
}

async function read(k: string): Promise<number> {
  const [team, month, what] = k.split('|') as [string, string, Counter];
  const row =
    what === 'events'
      ? await db.get<{ n: number }>('SELECT events AS n FROM usage WHERE team_id = ? AND month = ?', team, month)
      : await db.get<{ n: number }>(
          'SELECT n FROM meters WHERE team_id = ? AND month = ? AND what = ?',
          team,
          month,
          what,
        );
  return Number(row?.n ?? 0);
}

function ask(keys: string[], question: () => Promise<Map<string, number>>, now: number): void {
  if (saved.size > 100_000) saved.clear();
  const asked = { begun: false };
  const all = (async () => {
    while (saving) await ended();
    asked.begun = true;
    const r = question();
    const over = r.then(
      () => 0,
      () => 0,
    );
    reading.add(over);
    return r.finally(() => reading.delete(over));
  })();
  for (const k of keys) {
    const one = kept({ at: now, asked, n: all.then((m) => m.get(k) ?? 0) });
    saved.set(k, one);
    one.n.catch(() => {
      if (saved.get(k) === one) saved.delete(k);
    });
  }
}
const known = (k: string, now: number): Promise<number> | null => {
  const had = saved.get(k);
  return had && now - had.at < AGAIN_MS ? had.n : null;
};
function savedSoFar(k: string, now: number): Promise<number> {
  const had = known(k, now);
  if (had) return had;
  ask([k], async () => new Map([[k, await read(k)]]), now);
  return saved.get(k)!.n;
}

export async function used(
  teamId: string,
  what: Meter,
  now = Date.now(),
  month = monthKey(new Date(now)),
): Promise<number> {
  const k = keyOf(teamId, month, what);
  for (;;) {
    const known = savedSoFar(k, now);
    const n = await known;
    if (saved.get(k)?.n === known) return n + (going.get(k) ?? 0) + (pending.get(k) ?? 0);
  }
}

export function startUsageLoop(): () => void {
  const t = setInterval(
    () => void flushUsage().catch((e) => console.error('[usage] flush failed, will retry:', (e as Error).message)),
    60_000,
  );
  return async () => {
    clearInterval(t);
    await flushUsage();
  };
}
