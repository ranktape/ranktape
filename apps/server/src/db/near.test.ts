import { beforeEach, describe, expect, test } from 'bun:test';
import { createSite, kvGet, kvSet } from './app';
import { forgetNear, near, nearSummary, OF_A_SITE, reading, TABLES } from './near';
import { db, personWaits } from './sql';

const ROW = (site: string, id: string) =>
  db.run('INSERT INTO notes (id, site_id, ts, text, created_at) VALUES (?, ?, 1, ?, 1)', id, site, 'hello');
const notes = (site: string) =>
  personWaits(() =>
    db.all<{ id: string; text: string }>('SELECT id, text FROM notes WHERE site_id = ? ORDER BY id', site),
  );
/** How many questions crossed while this ran. */
const far = async (work: () => Promise<unknown>) => {
  const before = nearSummary().far;
  await work();
  return nearSummary().far - before;
};
let n = 0;

describe('what is kept near', () => {
  beforeEach(forgetNear);

  test('the same question crosses once, and again only after something it read has changed', async () => {
    const [a, b] = [await createSite({ domain: `near-a${++n}.com` }), await createSite({ domain: `near-b${n}.com` })];
    await ROW(a.id, `a${n}`);
    expect(await far(() => notes(a.id))).toBe(1);
    expect(await far(() => notes(a.id))).toBe(0);
    await ROW(b.id, `b${n}`);
    expect(await far(() => notes(a.id))).toBe(0);
    await db.run('UPDATE notes SET text = ? WHERE id = ?', 'changed', `a${n}`);
    expect((await notes(a.id))[0]!.text).toBe('changed');
    await db.together([
      ['DELETE FROM notes WHERE id = ?', `a${n}`],
      ['UPDATE goals SET name = ? WHERE site_id = ?', 'x', b.id],
    ]);
    expect(await notes(a.id)).toEqual([]);
  });

  test('who is connected, asked at every opening of Home, crosses once; an AI whose permission ended is not on the list', async () => {
    const { agentsFor } = await import('../setup/routes');
    const { createTeam, createUser } = await import('../auth/accounts');
    const owner = await createUser({ email: `near${++n}@example.com`, password: 'long enough password', name: 'N' });
    const site = await createSite({ domain: `near-ai${n}.com`, teamId: (await createTeam('T', owner.id)).id });
    const token = (name: string, made: number, ends: number) =>
      db.together([
        [
          'INSERT INTO oauth_clients (client_id, name, redirect_uris, kind, created_at, auth_method) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (client_id) DO NOTHING',
          `c-${name}${n}`,
          name,
          '[]',
          'dcr',
          made,
          'none',
        ],
        [
          'INSERT INTO oauth_tokens (token_hash, kind, family, client_id, user_id, team_id, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          `t-${name}${made}${n}`,
          'access',
          'f',
          `c-${name}${n}`,
          owner.id,
          site.team_id,
          'mcp',
          made,
          ends,
        ],
      ]);
    const now = Date.now();
    await token('Claude', now - 5000, now + 60_000);
    await token('Claude', now - 9000, now + 60_000);
    await token('Grok', now - 1000, now - 10);
    const home = () => personWaits(() => agentsFor(site));
    expect(await home()).toEqual([{ name: 'Claude', via: 'mcp', at: now - 5000 }]);
    await Bun.sleep(5);
    expect(await far(home)).toBe(0);
  });

  test('what a caller does to its rows stays with that caller', async () => {
    const s = await createSite({ domain: `near-c${++n}.com` });
    await ROW(s.id, `c${n}`);
    (await notes(s.id))[0]!.text = 'mine';
    const again = await notes(s.id);
    again[0]!.text = 'mine too';
    again.pop();
    expect(await notes(s.id)).toEqual([{ id: `c${n}`, text: 'hello' }]);
  });

  test('inside a transaction nothing old is given, and after it nobody gets how things were before', async () => {
    const s = await createSite({ domain: `near-d${++n}.com` });
    await notes(s.id);
    await personWaits(() =>
      db.tx(async () => {
        await ROW(s.id, `d${n}`);
        expect(await db.all('SELECT id FROM notes WHERE site_id = ?', s.id)).toHaveLength(1);
      }),
    );
    expect(await notes(s.id)).toHaveLength(1);
    await personWaits(() =>
      db.tx(async () => {
        await db.run('DELETE FROM notes WHERE site_id = ?', s.id);
        throw new Error('undone');
      }),
    ).catch(() => {});
    expect(await notes(s.id)).toHaveLength(1);
  });

  test('an answer that was on its way while something changed is given, and not kept', async () => {
    const s = await createSite({ domain: `near-e${++n}.com` });
    let arrive = (_: unknown[]) => {};
    const q = 'SELECT id FROM notes WHERE site_id = ? AND ts > 0';
    const first = near(
      q,
      [s.id],
      () => new Promise((ok) => (arrive = ok)),
      () => {},
    );
    await ROW(s.id, `e${n}`);
    arrive([{ id: 'before' }]);
    expect(await first).toEqual([{ id: 'before' }]);
    expect(
      await near(
        q,
        [s.id],
        async () => [{ id: 'after' }],
        () => {},
      ),
    ).toEqual([{ id: 'after' }]);
  });

  test('a minute later it is given at once and asked again behind, and after half an hour it is asked first', async () => {
    const q = 'SELECT id FROM goals WHERE site_id = ?';
    const at = Date.now();
    const behind: Array<() => Promise<unknown>> = [];
    await near(
      q,
      ['x'],
      async () => [{ id: 1 }],
      (w) => behind.push(w),
      at,
    );
    expect(
      await near(
        q,
        ['x'],
        async () => [{ id: 2 }],
        (w) => behind.push(w),
        at + 61_000,
      ),
    ).toEqual([{ id: 1 }]);
    expect(behind).toHaveLength(1);
    await behind[0]!();
    expect(
      await near(
        q,
        ['x'],
        async () => [{ id: 3 }],
        () => {},
        at + 62_000,
      ),
    ).toEqual([{ id: 2 }]);
    expect(
      await near(
        q,
        ['x'],
        async () => [{ id: 4 }],
        () => {},
        at + 31 * 60_000,
      ),
    ).toEqual([{ id: 4 }]);
  });

  test('"until now" is the same question a moment later, for five minutes, and never where a moment decides who comes in', async () => {
    const at = Math.floor(Date.now() / 1000) * 1000 - 1_000 + 917;
    const ask = (q: string, to: number, now: number, says: number) =>
      near(
        q,
        ['x', to],
        async () => [{ id: says }],
        () => {},
        now,
      );
    const q = 'SELECT id FROM notes WHERE site_id = ? AND ts < ?';
    await ask(q, at, at, 1);
    expect(await ask(q, at + 4_321, at + 4_321, 2)).toEqual([{ id: 1 }]);
    expect(await ask(q, at + 4_321 - 3_600_000, at + 4_321, 3)).toEqual([{ id: 3 }]);
    expect(await ask(q, at - 917, at, 4)).toEqual([{ id: 4 }]);
    expect(await ask(q, at + 6 * 60_000 + 1, at + 6 * 60_000 + 1, 5)).toEqual([{ id: 5 }]);
    const door = 'SELECT user_id FROM auth_sessions WHERE id_hash = ? AND expires_at > ?';
    await ask(door, at, at, 1);
    expect(await ask(door, at + 5, at + 5, 2)).toEqual([{ id: 2 }]);
  });

  test('one key of the settings changes, and the others stay near', async () => {
    await kvSet('near:a', 1);
    await kvSet('near:b', 1);
    const get = (k: string) => personWaits(() => kvGet(k));
    await get('near:a');
    await kvSet('near:b', 2);
    expect(await far(() => get('near:a'))).toBe(0);
    expect(await get('near:b')).toBe(2);
    await db.run("DELETE FROM kv WHERE k LIKE 'near:%'");
    expect(await get('near:a')).toBeNull();
  });

  test('NEAR_MB=0 switches it off, and no word about it means 128 MB', async () => {
    const asks = (mb?: string) => {
      const { NEAR_MB: _, ...env } = process.env;
      const code = `const { near } = await import('${import.meta.dir}/near.ts'); let n = 0;
        for (let i = 0; i < 3; i++) await near('SELECT * FROM goals WHERE site_id = ?', ['s'], async () => [{ n: ++n }], () => {}); console.log(n);`;
      return Bun.spawnSync([process.execPath, '-e', code], {
        env: { ...env, ...(mb === undefined ? {} : { NEAR_MB: mb }) },
      })
        .stdout.toString()
        .trim();
    };
    expect([asks('0'), asks(), asks('16')]).toEqual(['3', '1', '1']);
  });

  test('nothing is kept of what may be used once, locks something or is different each time', () => {
    for (const q of [
      'SELECT * FROM auth_tokens WHERE token_hash = ?',
      'SELECT * FROM jobs',
      'SELECT * FROM teams WHERE id = ? FOR UPDATE',
      'SELECT id FROM sites ORDER BY random()',
      'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))',
      'SELECT 1 AS ok',
      'INSERT INTO notes (id) VALUES (?) RETURNING id',
    ])
      expect([q, reading(q).keep]).toEqual([q, false]);
    expect(reading("SELECT id FROM notes WHERE text = 'delete from now() teams'")).toEqual({
      kind: 'read',
      tables: ['notes'],
      keep: true,
    });
  });

  test('every table there is is known, with whose it is: one that wasn’t would be trusted for ever', async () => {
    const there = (
      await db.all<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'")
    ).map((r) => r.t);
    expect(there.filter((t) => !TABLES.has(t))).toEqual([]);
    const ofSites = (
      await db.all<{ t: string }>(
        "SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'site_id'",
      )
    ).map((r) => r.t);
    expect(ofSites.sort()).toEqual([...OF_A_SITE].filter((t) => there.includes(t)).sort());
    const falls = await db.all<{ child: string; parent: string }>(
      "SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint WHERE contype = 'f' AND confdeltype <> 'a'",
    );
    expect(falls.filter((f) => !reading(`DELETE FROM ${f.parent} WHERE id = ?`).tables.includes(f.child))).toEqual([]);
  });

  test('deleting a person or a workspace counts for everything that goes with them', () => {
    expect(reading('DELETE FROM teams WHERE id = ?').tables).toContain('memberships');
    expect(reading('DELETE FROM users WHERE id = ?').tables).toContain('auth_sessions');
  });
});
