import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { db } from '../db/sql';
import { claim, defineJob, enqueue, finish, handBack, renew, resetQueueForTests, sweepLeases, type Job } from './queue';

/**
 * Three servers share the job queue (ops/queue.ts) on the real Postgres schema, with a clock fast-check moves
 * as it likes: servers that stall past their lease, come back, renew, finish or hand back, and the sweep that
 * hands out jobs whose server went quiet. However it goes, a job is never held by two servers at once, and a
 * server that lost a job can no longer change it.
 */
const KIND = 'lease-check';
const LEASE = 60_000;
const NOW = Date.UTC(2026, 11, 22, 12);
const WORKERS = ['w1', 'w2', 'w3'];
// One job most of the time: two servers fighting over the same job is the case that matters.
const JOBS = ['lease:a', 'lease:b'];

type Cmd =
  | { do: 'enqueue'; job: number }
  | { do: 'claim'; w: number }
  | { do: 'renew'; w: number; job: number }
  | { do: 'finish'; w: number; job: number; ok: boolean }
  | { do: 'handBack'; w: number; job: number }
  | { do: 'sweep' }
  | { do: 'wait'; ms: number };

const w = fc.integer({ min: 0, max: WORKERS.length - 1 });
const j = fc.oneof(
  { arbitrary: fc.constant(0), weight: 4 },
  { arbitrary: fc.integer({ min: 0, max: JOBS.length - 1 }), weight: 1 },
);
const cmd: fc.Arbitrary<Cmd> = fc.oneof(
  { arbitrary: j.map((job) => ({ do: 'enqueue' as const, job })), weight: 1 },
  { arbitrary: w.map((w) => ({ do: 'claim' as const, w })), weight: 3 },
  { arbitrary: fc.record({ w, job: j }).map((x) => ({ do: 'renew' as const, ...x })), weight: 3 },
  { arbitrary: fc.record({ w, job: j, ok: fc.boolean() }).map((x) => ({ do: 'finish' as const, ...x })), weight: 2 },
  { arbitrary: fc.record({ w, job: j }).map((x) => ({ do: 'handBack' as const, ...x })), weight: 1 },
  { arbitrary: fc.constant({ do: 'sweep' as const }), weight: 2 },
  // a stall: past the lease about half the time
  { arbitrary: fc.integer({ min: 0, max: 2 * LEASE }).map((ms) => ({ do: 'wait' as const, ms })), weight: 3 },
);

const row = (id: string) =>
  db.get<{ state: string; worker: string | null }>('SELECT state, worker FROM jobs WHERE id = ?', id);

beforeAll(() => defineJob(KIND, { run: async () => {}, leaseMs: LEASE, maxTries: 4 }));
afterAll(() => resetQueueForTests({ forget: [KIND] }));

describe('properties of the job queue (fast-check)', () => {
  test('a job is never held by two servers at once, and a server that lost it cannot change it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cmd, { minLength: 1, maxLength: 40, size: 'max' }), async (cmds) => {
        await db.run('DELETE FROM jobs WHERE kind = ?', KIND);
        let now = NOW;
        /** what each server believes it holds: the job as it took it, and until when its lease lasts */
        const holds = WORKERS.map(() => new Map<string, { job: Job; until: number }>());
        const valid = (id: string) => WORKERS.filter((_, i) => (holds[i]!.get(id)?.until ?? -1) >= now);
        for (const c of cmds) {
          if (c.do === 'wait') now += c.ms;
          else if (c.do === 'enqueue') await enqueue(KIND, { id: JOBS[c.job]! }, now);
          else if (c.do === 'sweep') await sweepLeases(now);
          else if (c.do === 'claim') {
            for (const job of await claim(KIND, 2, now, WORKERS[c.w])) {
              // Handed a job: nobody else may still hold a lease on it.
              expect(valid(job.id)).toEqual([]);
              holds[c.w]!.set(job.id, { job, until: now + LEASE });
            }
          } else {
            const id = JOBS[c.job]!;
            const mine = holds[c.w]!.get(id);
            if (!mine) continue;
            const before = await row(id);
            const owner = before?.state === 'running' ? before.worker : null;
            if (c.do === 'renew') {
              if (await renew(id, LEASE, null, now, WORKERS[c.w])) holds[c.w]!.set(id, { ...mine, until: now + LEASE });
              else holds[c.w]!.delete(id);
            } else {
              if (c.do === 'finish') await finish(mine.job, c.ok ? null : 'boom', now, WORKERS[c.w]);
              else await handBack(id, now, WORKERS[c.w]);
              holds[c.w]!.delete(id);
            }
            // A server that isn't the job's owner changed nothing.
            if (owner !== WORKERS[c.w]) expect(await row(id)).toEqual(before);
          }
          for (const id of JOBS) {
            const held = valid(id);
            expect(held.length).toBeLessThanOrEqual(1);
            // The one server with a lease is the one the database names.
            if (held.length) expect((await row(id))?.worker).toBe(held[0]!);
          }
        }
      }),
      { numRuns: 400 },
    );
  }, 120_000);
});
