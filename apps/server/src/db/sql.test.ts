import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { db, isWaitedFor, personWaits } from './sql';

/** db.together: several writes as one statement, so deleting a website or an account is one trip, not dozens. */

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE together_runs (id TEXT PRIMARY KEY, site TEXT NOT NULL, n BIGINT NOT NULL DEFAULT 0);
    CREATE TABLE together_steps (id TEXT PRIMARY KEY, run_id TEXT NOT NULL);
  `);
});

afterAll(async () => {
  await db.exec('DROP TABLE together_runs; DROP TABLE together_steps;');
});

beforeEach(async () => {
  await db.exec(`
    DELETE FROM together_runs; DELETE FROM together_steps;
    INSERT INTO together_runs (id, site) VALUES ('r1', 'a'), ('r2', 'a'), ('r3', 'b');
    INSERT INTO together_steps (id, run_id) VALUES ('s1', 'r1'), ('s2', 'r2'), ('s3', 'r3');
  `);
});

const ids = async (table: string) =>
  (await db.all<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id);

describe('db.together', () => {
  test('every write happens, in one statement', async () => {
    const run = spyOn(db, 'run');
    try {
      await db.together([
        ['DELETE FROM together_steps WHERE run_id IN (SELECT id FROM together_runs WHERE site = ?)', 'a'],
        ['DELETE FROM together_runs WHERE site = ?', 'a'],
        ['UPDATE together_runs SET n = ? WHERE site = ?', 7, 'b'],
      ]);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
    // The steps were found through runs deleted by the same statement: every write sees the rows as they were
    // before.
    expect(await ids('together_steps')).toEqual(['s3']);
    expect(await db.all('SELECT id, n FROM together_runs')).toEqual([{ id: 'r3', n: 7 }]);
  });

  test('each write gets its own values, in order', async () => {
    await db.together([
      ['UPDATE together_runs SET n = ? WHERE id = ?', 1, 'r1'],
      ['UPDATE together_steps SET run_id = ? WHERE id = ?', 'r9', 's2'],
      ['UPDATE together_runs SET n = ? WHERE id IN (?, ?)', 3, 'r2', 'r3'],
    ]);
    expect(await db.all('SELECT id, n FROM together_runs ORDER BY id')).toEqual([
      { id: 'r1', n: 1 },
      { id: 'r2', n: 3 },
      { id: 'r3', n: 3 },
    ]);
    expect(await db.get('SELECT run_id FROM together_steps WHERE id = ?', 's2')).toEqual({ run_id: 'r9' });
  });

  test('all or nothing: one failing write undoes the others', async () => {
    await expect(
      db.together([
        ['DELETE FROM together_runs WHERE site = ?', 'a'],
        // s1 is already there.
        ['INSERT INTO together_steps (id, run_id) VALUES (?, ?)', 's1', 'r1'],
      ]),
    ).rejects.toThrow();
    expect(await ids('together_runs')).toEqual(['r1', 'r2', 'r3']);
  });

  test('one write alone, and none at all', async () => {
    await db.together([['DELETE FROM together_runs WHERE id = ?', 'r2']]);
    expect(await ids('together_runs')).toEqual(['r1', 'r3']);
    await db.together([]);
    expect(await ids('together_runs')).toEqual(['r1', 'r3']);
  });

  test('only plain writes', async () => {
    for (const text of [
      'SELECT id FROM together_runs WHERE id = ?',
      'DELETE FROM together_runs WHERE id = ? RETURNING id',
      'DELETE FROM together_runs WHERE id = ?; DELETE FROM together_steps',
      'UPDATE together_runs SET n = ?2 WHERE id = ?1',
    ]) {
      await expect(
        db.together([
          ['DELETE FROM together_steps WHERE id = ?', 's1'],
          [text, 'r1'],
        ]),
      ).rejects.toThrow('plain writes only');
    }
    // Nothing ran, not even the good write sent with them.
    expect(await ids('together_steps')).toEqual(['s1', 's2', 's3']);
  });
});

/**
 * A transaction is carried along by everything started inside it. What goes on after its end may not use its
 * line any more: by then that is in somebody else's transaction, or closed.
 */
describe('after a transaction has ended', () => {
  test('what was started inside and goes on asks on a line of its own', async () => {
    let go = () => {};
    const ended = new Promise<void>((done) => (go = done));
    let late: Promise<unknown> = Promise.resolve();
    await db.tx(async () => {
      await db.get('SELECT 1 AS one');
      late = ended.then(async () => [
        await db.get('SELECT 2 AS two'),
        // And a transaction it opens is a real one: undone when it fails.
        await db
          .tx(async () => {
            await db.run("INSERT INTO server_state (key, value, at) VALUES ('after-the-end', '1', 1)");
            throw new Error('undone');
          })
          .catch((e: Error) => e.message),
        await db.get("SELECT value FROM server_state WHERE key = 'after-the-end'"),
      ]);
    });
    go();
    expect(await late).toEqual([{ two: 2 }, 'undone', null]);
  });

  test('whenSaved starts after the end, in nobody’s transaction, with nobody waiting for it', async () => {
    const seen: string[] = [];
    await personWaits(() =>
      db.tx(async () => {
        db.whenSaved(() => void seen.push(`saved, waited for: ${isWaitedFor()}`));
        // One inside another joins it, and so waits for the outer one.
        await db.tx(async () => db.whenSaved(() => void seen.push('and the one inside')));
        await Bun.sleep(5);
        seen.push('still inside');
      }),
    );
    expect(seen).toEqual(['still inside', 'saved, waited for: false', 'and the one inside']);
  });

  test('whenSaved never starts after one that was undone, and at once where there is none', async () => {
    const seen: string[] = [];
    await db
      .tx(async () => {
        db.whenSaved(() => void seen.push('undone'));
        throw new Error('no');
      })
      .catch(() => {});
    db.whenSaved(() => void seen.push('at once'));
    expect(seen).toEqual(['at once']);
  });
});
