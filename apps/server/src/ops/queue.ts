import { randomUUID } from 'node:crypto';
import { db } from '../db/sql';
import { working } from '../lib/load';

type JobState = 'waiting' | 'running' | 'done' | 'failed';
type Payload = Record<string, unknown>;

export interface Job<P extends Payload = Payload> {
  id: string;
  kind: string;
  siteId: string | null;
  payload: P;
  state: JobState;
  tries: number;
  maxTries: number;
  runAt: number;
  error: string;
  progress: Payload | null;
  createdAt: number;
  updatedAt: number;
}

export interface JobContext {
  /** What the job is doing now, for the screens that wait on it. Saved with the next lease renewal. */
  progress(p: Payload): void;
  /** Aborted when the job runs past its time, its lease is lost, or the server is stopping. */
  signal: AbortSignal;
}

interface Kind<P extends Payload> {
  run: (job: Job<P>, ctx: JobContext) => Promise<void>;
  /** How many of this kind one server runs at once. */
  concurrency: number;
  /** How long a lease lasts without a renewal. */
  leaseMs: number;
  maxTries: number;
  /** A job still running after this is stopped and counts as a failed try. */
  timeoutMs: number;
}

const kinds = new Map<string, Kind<Payload>>();

export function defineJob<P extends Payload>(
  kind: string,
  k: Pick<Kind<P>, 'run'> & Partial<Omit<Kind<P>, 'run'>>,
): void {
  kinds.set(kind, {
    concurrency: 1,
    leaseMs: 60_000,
    maxTries: 3,
    timeoutMs: 10 * 60_000,
    ...k,
  } as unknown as Kind<Payload>);
}

/** Wait before try n+1: 30 s, 2 min, 8 min, … at most an hour. */
export const backoffMs = (tries: number) => Math.min(3_600_000, 30_000 * 4 ** Math.max(0, tries - 1));

interface Row {
  id: string;
  kind: string;
  site_id: string | null;
  payload: string;
  state: JobState;
  tries: number;
  max_tries: number;
  run_at: number;
  error: string;
  progress: string | null;
  created_at: number;
  updated_at: number;
}

function parse(text: string | null): Payload | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Payload) : null;
  } catch {
    return null;
  }
}

const toJob = (r: Row): Job => ({
  id: r.id,
  kind: r.kind,
  siteId: r.site_id,
  payload: parse(r.payload) ?? {},
  state: r.state,
  tries: Number(r.tries),
  maxTries: Number(r.max_tries),
  runAt: Number(r.run_at),
  error: r.error,
  progress: parse(r.progress),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

// sending

let wake: (() => void) | null = null;

/**
 * Add a job. With an id, a job of that name already waiting or running is left as it is (`added: false`); one
 * that is done or failed starts again from a clean slate.
 */
export async function enqueue(
  kind: string,
  opts: { id?: string; siteId?: string | null; payload?: Payload; runAt?: number; maxTries?: number } = {},
  now = Date.now(),
): Promise<{ id: string; added: boolean }> {
  const id = opts.id ?? `${kind}:${randomUUID()}`;
  const maxTries = opts.maxTries ?? kinds.get(kind)?.maxTries ?? 3;
  const payload = JSON.stringify(opts.payload ?? {});
  if (payload.length > 64_000) throw new Error('A job carries at most 64 KB. Keep the rest in its own table.');
  const r = await db.get<{ id: string }>(
    `INSERT INTO jobs (id, kind, site_id, payload, state, run_at, tries, max_tries, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'waiting', ?, 0, ?, '', ?, ?)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, site_id = excluded.site_id, payload = excluded.payload,
       state = 'waiting', run_at = excluded.run_at, tries = 0, max_tries = excluded.max_tries, error = '',
       progress = NULL, lease_until = NULL, worker = NULL, created_at = excluded.created_at, updated_at = excluded.updated_at
     WHERE jobs.state IN ('done', 'failed')
     RETURNING id`,
    id,
    kind,
    opts.siteId ?? null,
    payload,
    opts.runAt ?? now,
    maxTries,
    now,
    now,
  );
  // Sent from inside a transaction, nobody can see it before that is saved. And the queue never runs inside
  // one: it goes on for as long as the server lives.
  if (r) db.whenSaved(() => wake?.());
  return { id, added: !!r };
}

export async function jobOf(id: string): Promise<Job | null> {
  const r = await db.get<Row>(
    'SELECT id, kind, site_id, payload, state, tries, max_tries, run_at, error, progress, created_at, updated_at FROM jobs WHERE id = ?',
    id,
  );
  return r ? toJob(r) : null;
}

/**
 * A job of this name that is waiting or running, freshest progress first (from this server when it runs
 * here).
 */
export async function activeJob(id: string): Promise<Job | null> {
  const here = running.get(id);
  if (here) return { ...here.job, state: 'running', progress: here.progress ?? here.job.progress };
  const j = await jobOf(id);
  return j && (j.state === 'waiting' || j.state === 'running') ? j : null;
}

// working

interface Running {
  job: Job;
  progress: Payload | null;
  saved: Payload | null;
  stop: AbortController;
}

const running = new Map<string, Running>();
const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;

const busy = (kind: string) => [...running.values()].filter((r) => r.job.kind === kind).length;

/** Take up to `limit` due jobs of one kind. */
export async function claim(kind: string, limit: number, now = Date.now(), worker = workerId): Promise<Job[]> {
  const k = kinds.get(kind);
  if (!k || limit < 1) return [];
  const rows = await db.all<Row>(
    `UPDATE jobs SET state = 'running', tries = tries + 1, lease_until = ?, worker = ?, updated_at = ?
     WHERE id IN (SELECT id FROM jobs WHERE state = 'waiting' AND kind = ? AND run_at <= ? ORDER BY run_at LIMIT ? FOR UPDATE SKIP LOCKED)
     RETURNING id, kind, site_id, payload, state, tries, max_tries, run_at, error, progress, created_at, updated_at`,
    now + k.leaseMs,
    worker,
    now,
    kind,
    now,
    limit,
  );
  // UPDATE … RETURNING keeps no order: oldest first again.
  return rows.map(toJob).sort((a, b) => a.runAt - b.runAt);
}

/**
 * Keep the lease, and save progress. False when the job is no longer ours (its lease ran out and it was
 * handed on).
 */
export async function renew(
  id: string,
  leaseMs: number,
  progress: Payload | null,
  now = Date.now(),
  worker = workerId,
): Promise<boolean> {
  const r = await db.run(
    "UPDATE jobs SET lease_until = ?, progress = COALESCE(?, progress), updated_at = ? WHERE id = ? AND worker = ? AND state = 'running'",
    now + leaseMs,
    progress ? JSON.stringify(progress) : null,
    now,
    id,
    worker,
  );
  return r.changes > 0;
}

export async function finish(job: Job, error: string | null, now = Date.now(), worker = workerId): Promise<JobState> {
  if (error === null) {
    await db.run(
      "UPDATE jobs SET state = 'done', error = '', progress = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND worker = ? AND state = 'running'",
      now,
      job.id,
      worker,
    );
    return 'done';
  }
  const again = job.tries < job.maxTries;
  await db.run(
    "UPDATE jobs SET state = ?, run_at = ?, error = ?, progress = NULL, lease_until = NULL, worker = NULL, updated_at = ? WHERE id = ? AND worker = ? AND state = 'running'",
    again ? 'waiting' : 'failed',
    again ? now + backoffMs(job.tries) : job.runAt,
    error.slice(0, 500),
    now,
    job.id,
    worker,
  );
  if (!again) console.error(`[queue] ${job.kind} ${job.id} set aside after ${job.tries} tries: ${error.slice(0, 300)}`);
  return again ? 'waiting' : 'failed';
}

/** Hand back a job without spending a try: this server is stopping. */
export async function handBack(id: string, now = Date.now(), worker = workerId): Promise<void> {
  await db.run(
    "UPDATE jobs SET state = 'waiting', tries = GREATEST(tries - 1, 0), run_at = ?, progress = NULL, lease_until = NULL, worker = NULL, updated_at = ? WHERE id = ? AND worker = ? AND state = 'running'",
    now,
    now,
    id,
    worker,
  );
}

/** Jobs whose server stopped renewing: hand them out again, or set them aside when they are out of tries. */
export async function sweepLeases(now = Date.now()): Promise<number> {
  const rows = await db.all<{ id: string; kind: string; state: JobState }>(
    `UPDATE jobs SET state = CASE WHEN tries < max_tries THEN 'waiting' ELSE 'failed' END,
       run_at = CASE WHEN tries < max_tries THEN ? ELSE run_at END,
       error = 'The server stopped while it ran', progress = NULL, lease_until = NULL, worker = NULL, updated_at = ?
     WHERE state = 'running' AND lease_until < ?
     RETURNING id, kind, state`,
    now,
    now,
    now,
  );
  for (const r of rows)
    if (r.state === 'failed') console.error(`[queue] ${r.kind} ${r.id} set aside: its server stopped each time it ran`);
  return rows.length;
}

async function runOne(job: Job): Promise<void> {
  const k = kinds.get(job.kind)!;
  const stop = new AbortController();
  const me: Running = { job, progress: null, saved: null, stop };
  const done = working(`job: ${job.kind}`);
  running.set(job.id, me);
  let lost = false;
  // Renew often enough that progress reaches the screens within two seconds; the lease itself needs far less.
  const every = Math.min(2_000, Math.max(250, Math.floor(k.leaseMs / 3)));
  let lastRenew = Date.now();
  const timer = setInterval(() => {
    const changed = me.progress !== me.saved;
    if (!changed && Date.now() - lastRenew < k.leaseMs / 3) return;
    const p = me.progress;
    lastRenew = Date.now();
    void renew(job.id, k.leaseMs, changed ? p : null)
      .then((ours) => {
        me.saved = p;
        if (!ours && !stop.signal.aborted) {
          lost = true;
          stop.abort(new Error('lost its lease'));
        }
      })
      .catch((e) => console.error('[queue] renew', job.id, (e as Error).message));
  }, every);
  const timeout = setTimeout(
    () =>
      stop.abort(
        new Error(
          `still running after ${k.timeoutMs < 1000 ? `${k.timeoutMs} ms` : `${Math.round(k.timeoutMs / 1000)} s`}`,
        ),
      ),
    k.timeoutMs,
  );
  try {
    const aborted = new Promise<never>((_, reject) =>
      stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true }),
    );
    await Promise.race([k.run(job, { progress: (p) => void (me.progress = p), signal: stop.signal }), aborted]);
    await finish(job, null);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (stopping)
      await handBack(job.id).catch((err) => console.error('[queue] hand back', job.id, (err as Error).message));
    else if (lost) console.warn(`[queue] ${job.kind} ${job.id} was handed to another server mid-way`);
    else {
      // An error that says it is quiet (an answer not ready yet) is an expected wait, not a failure to log.
      if (!(e as { quiet?: boolean }).quiet)
        console.error(`[queue] ${job.kind} ${job.id} try ${job.tries} failed: ${msg}`);
      await finish(job, msg).catch((err) => console.error('[queue] finish', job.id, (err as Error).message));
    }
  } finally {
    clearInterval(timer);
    clearTimeout(timeout);
    running.delete(job.id);
    done();
    // A place opened: take the next due job of this kind now, not at the next look.
    wake?.();
  }
}

let stopping = false;

/** One pass: hand out what is due to every kind with room. Returns how many jobs started. */
export async function tick(now = Date.now()): Promise<number> {
  if (stopping || !kinds.size) return 0;
  const due = await db.all<{ kind: string }>(
    "SELECT DISTINCT kind FROM jobs WHERE state = 'waiting' AND run_at <= ?",
    now,
  );
  let started = 0;
  for (const { kind } of due) {
    const k = kinds.get(kind);
    if (!k) continue;
    const room = k.concurrency - busy(kind);
    if (room < 1) continue;
    for (const job of await claim(kind, room, now)) {
      started++;
      void runOne(job);
    }
  }
  return started;
}

/** Wait until every job this server runs has ended (tests, and a clean stop). */
export async function idle(maxMs = 30_000): Promise<void> {
  const until = Date.now() + maxMs;
  while (running.size && Date.now() < until) await Bun.sleep(20);
}

/**
 * Start working. Looks for due jobs every 5 seconds, and at once when this server adds one; hands out jobs
 * whose server died every 30 seconds. The returned stop hands this server's running jobs back.
 */
export function startQueue(opts: { everyMs?: number } = {}): () => Promise<void> {
  stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSweep = 0;
  let looping = false;
  let again = false;
  const loop = async (): Promise<void> => {
    if (stopping) return;
    if (looping) {
      again = true;
      return;
    }
    looping = true;
    clearTimeout(timer);
    try {
      do {
        again = false;
        try {
          if (Date.now() - lastSweep > 30_000) {
            lastSweep = Date.now();
            await sweepLeases();
          }
          await tick();
        } catch (e) {
          console.error('[queue]', (e as Error).message);
        }
      } while (again && !stopping);
    } finally {
      looping = false;
    }
    if (!stopping) timer = setTimeout(() => void loop(), opts.everyMs ?? 5_000);
  };
  wake = () => void loop();
  wake();
  return async () => {
    stopping = true;
    wake = null;
    clearTimeout(timer);
    for (const r of running.values()) r.stop.abort(new Error('the server is stopping'));
    await idle(5_000);
  };
}

// health and tidying

interface QueueStats {
  waiting: number;
  running: number;
  /** set aside in the last 24 hours */
  failed24h: number;
  /** how long the oldest due job has waited */
  oldestWaitS: number;
}

let statsCache: { at: number; value: Promise<QueueStats> } | null = null;

export function queueStats(now = Date.now()): Promise<QueueStats> {
  if (statsCache && now - statsCache.at < 10_000) return statsCache.value;
  const value = db
    .all<{ state: JobState; n: number; oldest: number | null }>(
      "SELECT state, count(*)::int AS n, min(CASE WHEN state = 'waiting' AND run_at <= ? THEN run_at END) AS oldest FROM jobs WHERE state IN ('waiting', 'running') OR (state = 'failed' AND updated_at > ?) GROUP BY state",
      now,
      now - 86_400_000,
    )
    .then((rows) => {
      const of = (s: JobState) => rows.find((r) => r.state === s);
      const oldest = of('waiting')?.oldest;
      return {
        waiting: Number(of('waiting')?.n ?? 0),
        running: Number(of('running')?.n ?? 0),
        failed24h: Number(of('failed')?.n ?? 0),
        oldestWaitS: oldest ? Math.max(0, Math.round((now - Number(oldest)) / 1000)) : 0,
      };
    })
    .catch((e) => {
      statsCache = null;
      throw e;
    });
  statsCache = { at: now, value };
  return value;
}

/** Done jobs are kept a week, failed ones a month, for the runbook's questions. */
export async function purgeJobs(now = Date.now()): Promise<void> {
  await db.run(
    "DELETE FROM jobs WHERE (state = 'done' AND updated_at < ?) OR (state = 'failed' AND updated_at < ?)",
    now - 7 * 86_400_000,
    now - 30 * 86_400_000,
  );
}

/**
 * Tests only: forget the jobs this server runs, and the kinds named in `forget`. Every test file shares one
 * process on `bun test`, so kinds other modules defined when they loaded (the site test, the AI shelf) are
 * kept: wiping them once left those modules' jobs with nobody to run them, in whichever file ran next.
 */
export function resetQueueForTests(opts: { forget?: string[] } = {}): void {
  for (const kind of opts.forget ?? []) kinds.delete(kind);
  running.clear();
  stopping = false;
  statsCache = null;
}
