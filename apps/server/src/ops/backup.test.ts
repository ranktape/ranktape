import { describe, expect, test } from 'bun:test';

const { createSite, db, kvSet } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { addEvent, addNote, startRun } = await import('../grow/store');
const { copiesNow, copyIsDue, dumpAppDb, readCopies, restoreAppDb } = await import('./backup');
const { removeServerKey, setServerKey } = await import('./keys');

class Undo extends Error {}

/** Runs the checks inside a transaction that is thrown away, so other tests keep their data. */
async function thenUndo(fn: () => Promise<void>): Promise<void> {
  try {
    await db.tx(async () => {
      await fn();
      throw new Undo();
    });
  } catch (e) {
    if (!(e instanceof Undo)) throw e;
  }
}

async function counts(): Promise<Record<string, number>> {
  const tables = await db.all<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('schema_migrations', 'icons') ORDER BY 1",
  );
  const out: Record<string, number> = {};
  for (const { name } of tables)
    out[name] = (await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`))!.n;
  return out;
}

describe('app database backup', () => {
  test('a backup loads back row for row, and new rows keep numbering after the old ones', async () => {
    const user = await createUser({ email: 'backup-owner@example.com', name: 'Owner', verified: true });
    const team = await createTeam('Backups', user.id);
    const site = await createSite({ domain: 'backup.example', teamId: team.id });
    const run = await startRun(site.id, 'claude', 'grow');
    const first = await addEvent(site.id, run.id, 'note', 'started');
    await addNote(site.id, run.id, 'owner', 'hello');

    const before = await counts();
    const dump = await dumpAppDb();
    expect(dump.rows).toBe(Object.values(before).reduce((a, b) => a + b, 0));

    await thenUndo(async () => {
      // Refuses to mix a backup into a database that already has accounts.
      await expect(restoreAppDb(dump.data)).rejects.toThrow(/already has accounts/);
      const r = await restoreAppDb(dump.data, { replace: true });
      expect(r.rows).toBe(dump.rows);
      expect(await counts()).toEqual(before);
      expect((await db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', user.id))!.email).toBe(
        'backup-owner@example.com',
      );
      const next = await addEvent(site.id, run.id, 'note', 'after the restore');
      expect(next.id).toBeGreaterThan(first.id);
    });
    expect(await counts()).toEqual(before);
  });
});

describe('what health says about the copies', () => {
  const NOW = Date.parse('2026-12-24T16:00:00Z');
  const said = async (last: unknown) => {
    if (last === null) await db.run("DELETE FROM kv WHERE k = 'backup:last'");
    else await kvSet('backup:last', last);
    await readCopies();
    return copiesNow(NOW);
  };

  test('never made, kept only on this server, and sent away are three different answers', async () => {
    expect(await said(null)).toEqual({ on: false, hoursAgo: null, away: false, visits: null });
    const at = new Date(NOW - 26.5 * 3_600_000).toISOString();
    expect(
      await said({ at, uploaded: false, clickhouse: 'skipped: set BACKUP_S3_URL to back analytics up every day' }),
    ).toEqual({ on: false, hoursAgo: 26, away: false, visits: null });
    // A bucket that is set and wasn't reached is a fault; no bucket at all is a choice.
    await setServerKey('backup_url', 'https://bucket.example/copies');
    expect(await said({ at, uploaded: false, clickhouse: 'skipped' })).toEqual({
      on: true,
      hoursAgo: 26,
      away: false,
      visits: null,
    });
    expect(await said({ at, uploaded: true, clickhouse: 'skipped' })).toEqual({
      on: true,
      hoursAgo: 26,
      away: true,
      visits: null,
    });
    await removeServerKey('backup_url');
  });

  test("a bucket switched on after the day's copy gets its first copy now, not tomorrow", () => {
    const at = new Date(NOW - 3_600_000).toISOString();
    expect(copyIsDue({ at, uploaded: false }, true, NOW)).toBe(true);
    expect(copyIsDue({ at, uploaded: false }, false, NOW)).toBe(false);
    expect(copyIsDue({ at, uploaded: true }, true, NOW)).toBe(false);
    expect(copyIsDue({ at: new Date(NOW - 23.6 * 3_600_000).toISOString(), uploaded: true }, true, NOW)).toBe(true);
    expect(copyIsDue(null, false, NOW)).toBe(true);
  });

  test('a database that does not answer is never read as "no copy": the last answer stands', async () => {
    const before = await said({
      at: new Date(NOW - 3 * 3_600_000).toISOString(),
      uploaded: true,
      clickhouse: 'skipped',
    });
    const get = db.get;
    db.get = (async () => {
      throw new Error('gone');
    }) as typeof db.get;
    try {
      await expect(readCopies()).rejects.toThrow('gone');
    } finally {
      db.get = get;
    }
    expect(copiesNow(NOW)).toEqual(before);
  });
});
