import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { db } from '../db/sql';
import {
  activeJob,
  backoffMs,
  claim,
  defineJob,
  enqueue,
  finish,
  handBack,
  idle,
  jobOf,
  purgeJobs,
  queueStats,
  renew,
  resetQueueForTests,
  startQueue,
  sweepLeases,
  tick,
} from './queue';

const NOW = Date.UTC(2026, 11, 22, 12);

/** The kinds this file defines; other modules' kinds stay, as they would in the server. */
const MINE = ['plain', 'fragile', 'work', 'boom', 'slow', 'long'];

beforeEach(async () => {
  resetQueueForTests({ forget: MINE });
  await db.run('DELETE FROM jobs');
});
afterEach(() => resetQueueForTests({ forget: MINE }));

const plain = () => defineJob('plain', { run: async () => {}, leaseMs: 60_000, maxTries: 3 });

describe('sending a job', () => {
  test('a named job sent twice while it waits is added once; once done, the same name runs again', async () => {
    plain();
    expect((await enqueue('plain', { id: 'test:s1', siteId: 's1' }, NOW)).added).toBe(true);
    expect((await enqueue('plain', { id: 'test:s1', siteId: 's1' }, NOW)).added).toBe(false);
    expect(Number((await db.get<{ n: number }>('SELECT count(*)::int AS n FROM jobs'))!.n)).toBe(1);

    const [job] = await claim('plain', 5, NOW, 'w1');
    // Still running: asking again adds nothing.
    expect((await enqueue('plain', { id: 'test:s1' }, NOW)).added).toBe(false);
    await finish(job!, null, NOW + 10, 'w1');
    expect((await jobOf('test:s1'))!.state).toBe('done');
    const again = await enqueue('plain', { id: 'test:s1', payload: { n: 2 } }, NOW + 20);
    expect(again.added).toBe(true);
    const j = (await jobOf('test:s1'))!;
    expect([j.state, j.tries, j.payload]).toEqual(['waiting', 0, { n: 2 }]);
  });

  test('a job set for later is not handed out before its time', async () => {
    plain();
    await enqueue('plain', { id: 'later', runAt: NOW + 60_000 }, NOW);
    expect(await claim('plain', 5, NOW, 'w1')).toEqual([]);
    expect((await claim('plain', 5, NOW + 60_000, 'w1')).map((j) => j.id)).toEqual(['later']);
  });

  test('a job carrying more than 64 KB is refused', async () => {
    plain();
    expect(enqueue('plain', { payload: { big: 'x'.repeat(70_000) } }, NOW)).rejects.toThrow('64 KB');
  });
});

describe('taking jobs', () => {
  test('one worker takes at most its limit, oldest first, and a second worker gets the rest, never the same job', async () => {
    plain();
    for (let i = 0; i < 5; i++) await enqueue('plain', { id: `j${i}` }, NOW + i);
    const a = await claim('plain', 3, NOW + 10, 'wa');
    const b = await claim('plain', 3, NOW + 10, 'wb');
    expect(a.map((j) => j.id)).toEqual(['j0', 'j1', 'j2']);
    expect(b.map((j) => j.id)).toEqual(['j3', 'j4']);
    expect(a.every((j) => j.tries === 1 && j.state === 'running')).toBe(true);
  });

  test('only kinds this server knows are taken', async () => {
    await db.run(
      "INSERT INTO jobs (id, kind, payload, state, run_at, tries, max_tries, error, created_at, updated_at) VALUES ('x', 'unknown', '{}', 'waiting', ?, 0, 3, '', ?, ?)",
      NOW,
      NOW,
      NOW,
    );
    expect(await claim('unknown', 5, NOW, 'w1')).toEqual([]);
  });
});

describe('failing and trying again', () => {
  test('a failed try waits longer each time, then the job is set aside and counted', async () => {
    plain();
    await enqueue('plain', { id: 'f' }, NOW);
    let t = NOW;
    for (let n = 1; n <= 3; n++) {
      const [job] = await claim('plain', 1, t, 'w1');
      expect(job!.tries).toBe(n);
      const state = await finish(job!, `broke ${n}`, t, 'w1');
      const j = (await jobOf('f'))!;
      if (n < 3) {
        expect([state, j.runAt - t, j.error]).toEqual(['waiting', backoffMs(n), `broke ${n}`]);
        // Not before its wait is over.
        expect(await claim('plain', 1, j.runAt - 1, 'w1')).toEqual([]);
        t = j.runAt;
      } else expect([state, j.state]).toEqual(['failed', 'failed']);
    }
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(9)).toBe(3_600_000);
    expect((await queueStats(t + 1)).failed24h).toBe(1);
  });

  test("a server that dies leaves a lease that runs out: the job is handed out again, and set aside when it's out of tries", async () => {
    defineJob('fragile', { run: async () => {}, leaseMs: 1_000, maxTries: 2 });
    await enqueue('fragile', { id: 'd' }, NOW);
    await claim('fragile', 1, NOW, 'dead-1');
    expect(await sweepLeases(NOW + 999)).toBe(0);
    expect(await sweepLeases(NOW + 1_001)).toBe(1);
    const j = (await jobOf('d'))!;
    expect([j.state, j.error]).toEqual(['waiting', 'The server stopped while it ran']);
    // The dead worker's renewal fails once the job has moved on.
    const [again] = await claim('fragile', 1, NOW + 1_002, 'alive');
    expect(await renew('d', 1_000, null, NOW + 1_003, 'dead-1')).toBe(false);
    expect(await renew('d', 1_000, { step: 'x' }, NOW + 1_003, 'alive')).toBe(true);
    expect(again!.tries).toBe(2);
    await sweepLeases(NOW + 5_000);
    expect((await jobOf('d'))!.state).toBe('failed');
  });

  test('a job handed back by a stopping server keeps its tries and runs at once', async () => {
    plain();
    await enqueue('plain', { id: 'h' }, NOW);
    await claim('plain', 1, NOW, 'w1');
    await handBack('h', NOW + 5, 'w1');
    const j = (await jobOf('h'))!;
    expect([j.state, j.tries, j.runAt]).toEqual(['waiting', 0, NOW + 5]);
  });

  test("one worker can't finish or hand back a job another worker holds", async () => {
    plain();
    await enqueue('plain', { id: 'o' }, NOW);
    const [job] = await claim('plain', 1, NOW, 'owner');
    await finish(job!, null, NOW, 'someone-else');
    await handBack('o', NOW, 'someone-else');
    expect((await jobOf('o'))!.state).toBe('running');
  });
});

describe('the worker', () => {
  test('runs due jobs, shows progress while they run, and marks them done', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    defineJob('work', {
      leaseMs: 300,
      run: async (job, ctx) => {
        seen.push(job.id);
        ctx.progress({ step: 'Reading pages', done: 3, of: 30 });
        await gate;
      },
    });
    await enqueue('work', { id: 'w', siteId: 's' });
    expect(await tick()).toBe(1);
    // A second look while it runs starts nothing new: one at a time for this kind.
    await enqueue('work', { id: 'w2' });
    expect(await tick()).toBe(0);
    await Bun.sleep(5);
    expect((await activeJob('w'))!.progress).toEqual({ step: 'Reading pages', done: 3, of: 30 });
    // The renewal saves the progress for other servers too.
    await Bun.sleep(350);
    expect((await jobOf('w'))!.progress).toEqual({ step: 'Reading pages', done: 3, of: 30 });
    release();
    await idle();
    expect((await jobOf('w'))!.state).toBe('done');
    expect((await jobOf('w'))!.progress).toBeNull();
    expect(await activeJob('w')).toBeNull();
    expect(seen).toEqual(['w']);
  });

  test('a job that throws is tried again later, with its error kept', async () => {
    defineJob('boom', { run: async () => Promise.reject(new Error('site is down')) });
    await enqueue('boom', { id: 'b' });
    await tick();
    await idle();
    const j = (await jobOf('b'))!;
    expect([j.state, j.error, j.tries]).toEqual(['waiting', 'site is down', 1]);
  });

  test('a job running past its time is stopped and counts as a failed try', async () => {
    let aborted = false;
    defineJob('slow', {
      timeoutMs: 50,
      run: (_job, ctx) =>
        new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        }),
    });
    await enqueue('slow', { id: 's' });
    await tick();
    await idle();
    const j = (await jobOf('s'))!;
    expect(aborted).toBe(true);
    expect([j.state, j.error]).toEqual(['waiting', 'still running after 50 ms']);
  });

  test('started, it takes a job the moment one is sent; stopped, it hands running jobs back without spending a try', async () => {
    const started: string[] = [];
    defineJob('long', {
      run: (job, ctx) =>
        new Promise<void>((_, reject) => {
          started.push(job.id);
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
        }),
    });
    const stop = startQueue({ everyMs: 60_000 });
    await Bun.sleep(20);
    await enqueue('long', { id: 'l' });
    for (let i = 0; i < 50 && !started.length; i++) await Bun.sleep(10);
    expect(started).toEqual(['l']);
    expect((await jobOf('l'))!.state).toBe('running');
    await stop();
    const j = (await jobOf('l'))!;
    expect([j.state, j.tries]).toEqual(['waiting', 0]);
  });

  test('sent from inside a transaction, a job starts once that is saved, and the queue goes on afterwards', async () => {
    plain();
    const said = spyOn(console, 'error').mockImplementation(() => {});
    const finished = async (id: string) => {
      for (let i = 0; i < 100 && (await jobOf(id))?.state !== 'done'; i++) await Bun.sleep(10);
      return (await jobOf(id))?.state;
    };
    const stop = startQueue({ everyMs: 15 });
    try {
      await Bun.sleep(30);
      await db.tx(async () => {
        await enqueue('plain', { id: 'inside' });
        await Bun.sleep(40);
        expect((await jobOf('inside'))!.state).toBe('waiting');
      });
      expect(await finished('inside')).toBe('done');
      // One that another server sends wakes nobody here: only the queue's own rounds find it.
      await db.run(
        "INSERT INTO jobs (id, kind, payload, state, run_at, tries, max_tries, error, created_at, updated_at) VALUES ('elsewhere', 'plain', '{}', 'waiting', 1, 0, 3, '', 1, 1)",
      );
      expect(await finished('elsewhere')).toBe('done');
      expect(said.mock.calls.map((c) => c.join(' '))).toEqual([]);
    } finally {
      said.mockRestore();
      await stop();
    }
  });

  test('sent from a transaction that is undone, it never was', async () => {
    plain();
    const stop = startQueue({ everyMs: 15 });
    await expect(
      db.tx(async () => {
        await enqueue('plain', { id: 'undone' });
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    await Bun.sleep(60);
    expect(await jobOf('undone')).toBeNull();
    await stop();
  });
});

describe('health and tidying', () => {
  test('counts waiting and running jobs and how long the oldest has waited', async () => {
    plain();
    await enqueue('plain', { id: 'a' }, NOW - 90_000);
    await enqueue('plain', { id: 'b' }, NOW);
    await enqueue('plain', { id: 'c', runAt: NOW + 600_000 }, NOW);
    await claim('plain', 1, NOW - 90_000, 'w1');
    const s = await queueStats(NOW);
    expect(s).toEqual({ waiting: 2, running: 1, failed24h: 0, oldestWaitS: 0 });
    resetQueueForTests({ forget: MINE });
    plain();
    await db.run("UPDATE jobs SET state = 'waiting', run_at = ? WHERE id = 'a'", NOW - 90_000);
    expect((await queueStats(NOW)).oldestWaitS).toBe(90);
  });

  test('done jobs are kept a week and failed ones a month', async () => {
    const day = 86_400_000;
    const add = (id: string, state: string, age: number) =>
      db.run(
        "INSERT INTO jobs (id, kind, payload, state, run_at, tries, max_tries, error, created_at, updated_at) VALUES (?, 'plain', '{}', ?, ?, 1, 3, '', ?, ?)",
        id,
        state,
        NOW,
        NOW - age,
        NOW - age,
      );
    await add('done-new', 'done', 6 * day);
    await add('done-old', 'done', 8 * day);
    await add('failed-new', 'failed', 29 * day);
    await add('failed-old', 'failed', 31 * day);
    await add('waiting-old', 'waiting', 90 * day);
    await purgeJobs(NOW);
    const left = (await db.all<{ id: string }>('SELECT id FROM jobs ORDER BY id')).map((r) => r.id);
    expect(left).toEqual(['done-new', 'failed-new', 'waiting-old']);
  });
});
