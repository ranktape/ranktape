import { afterAll, describe, expect, test } from 'bun:test';
import { db } from '../db/app';
import {
  createSession,
  createTeam,
  createUser,
  deleteSession,
  forgetRoles,
  forgetSessions,
  removeMember,
  renameTeam,
  roleIn,
  sessionUser,
  setRole,
  teamKept,
  teamsForUser,
  type Team,
} from './accounts';

/**
 * Who is asking and what they may do is kept in memory for half a minute, so a dashboard that opens with
 * thirty requests asks the app database once, not ninety times. These tests are the other half of that
 * bargain: nothing kept may outlive a change.
 */

/** Counts the questions that reach the app database while `fn` runs. */
async function asked<T>(fn: () => Promise<T>): Promise<{ value: T; reads: string[]; writes: string[] }> {
  const reads: string[] = [];
  const writes: string[] = [];
  const real = { get: db.get, all: db.all, run: db.run };
  db.get = ((text: string, ...params: unknown[]) => (reads.push(text), real.get(text, ...params))) as typeof db.get;
  db.all = ((text: string, ...params: unknown[]) => (reads.push(text), real.all(text, ...params))) as typeof db.all;
  db.run = ((text: string, ...params: unknown[]) => (writes.push(text), real.run(text, ...params))) as typeof db.run;
  try {
    return { value: await fn(), reads, writes };
  } finally {
    Object.assign(db, real);
  }
}

/**
 * Holds back the answer to the first question containing `match` until `release()`: the database has
 * answered, but the answer is still on its way to us. That is how a lookup ends up arriving after a change
 * made later.
 */
function holdFirst(method: 'get' | 'all', match: string): { release: () => void; restore: () => void } {
  const real = db[method] as (text: string, ...params: unknown[]) => Promise<unknown>;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  (db as unknown as Record<string, unknown>)[method] = async (text: string, ...params: unknown[]) => {
    const answer = await real(text, ...params);
    if (!held && text.includes(match)) {
      held = true;
      await gate;
    }
    return answer;
  };
  return { release, restore: () => void ((db as unknown as Record<string, unknown>)[method] = real) };
}

let n = 0;
const made = { users: [] as string[], teams: [] as string[] };
async function someone(tag: string) {
  const user = await createUser({
    email: `kept-${tag}-${++n}-${Date.now()}@example.com`,
    password: 'a long enough password',
  });
  made.users.push(user.id);
  return user;
}
async function person(): Promise<{ id: string; token: string; team: Team }> {
  const user = await someone('owner');
  const team = await createTeam('Kept', user.id);
  made.teams.push(team.id);
  const token = await createSession(user.id);
  // Start every test with nothing remembered, as after half a minute away.
  forgetSessions();
  forgetRoles();
  return { id: user.id, token, team };
}

// Every test file shares one database, and others count what is in it (paying workspaces, paused accounts).
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) {
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
    await db.run('DELETE FROM users WHERE id = ?', id);
  }
  forgetSessions();
  forgetRoles();
});

describe('a dashboard opening: thirty requests at the same moment', () => {
  test('ask the database who this is once, and what they may do not at all', async () => {
    const p = await person();
    const wave = await asked(() => Promise.all(Array.from({ length: 30 }, () => sessionUser(p.token))));
    expect(wave.value.every((u) => u?.id === p.id)).toBe(true);
    // The session, and beside it the person's workspaces: two questions, one trip.
    expect(wave.reads.length).toBe(2);
    expect(wave.writes.length).toBe(0);

    const after = await asked(async () => ({
      teams: await teamsForUser(p.id),
      role: await roleIn(p.team.id, p.id),
      team: await teamKept(p.team.id),
      again: await sessionUser(p.token),
    }));
    expect(after.value.teams.map((t) => [t.id, t.role])).toEqual([[p.team.id, 'owner']]);
    expect(after.value.role).toBe('owner');
    // The workspace itself came on the same trip, without the role.
    expect(after.value.team).toEqual(p.team);
    expect(after.value.again?.id).toBe(p.id);
    expect(after.reads.length + after.writes.length).toBe(0);
  });

  test('a session used again after an hour is extended once, and nobody waits for that', async () => {
    const p = await person();
    const old = Date.now() - 2 * 3_600_000;
    await db.run(
      'UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE user_id = ?',
      old,
      old + 86_400_000,
      p.id,
    );
    forgetSessions();
    const wave = await asked(() => Promise.all(Array.from({ length: 12 }, () => sessionUser(p.token))));
    expect(wave.value.every((u) => u?.id === p.id)).toBe(true);
    expect(wave.writes.length).toBe(1);
    // Written a moment later, and the next look at the database sees it.
    await Bun.sleep(20);
    const row = await db.get<{ last_seen_at: number; expires_at: number }>(
      'SELECT last_seen_at, expires_at FROM auth_sessions WHERE user_id = ?',
      p.id,
    );
    expect(Number(row!.last_seen_at)).toBeGreaterThan(old + 3_600_000);
    expect(Number(row!.expires_at)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  test('an unknown or ended session is nobody, and is never remembered as somebody', async () => {
    const p = await person();
    expect(await sessionUser('not-a-session')).toBeNull();
    await db.run('UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?', Date.now() - 1000, p.id);
    forgetSessions();
    expect(await sessionUser(p.token)).toBeNull();
    // An ended session's workspaces were not kept either: the next question goes to the database.
    const next = await asked(() => teamsForUser(p.id));
    expect(next.reads.length).toBe(1);
  });
});

describe('nothing kept outlives a change', () => {
  test('signing out wins over a lookup that was already on its way', async () => {
    const p = await person();
    const hold = holdFirst('get', 'FROM auth_sessions s JOIN users');
    try {
      const early = sessionUser(p.token);
      await deleteSession(p.token);
      // Someone else arrives with the same cookie while the old answer is still travelling: they ask afresh.
      const late = sessionUser(p.token);
      hold.release();
      // The request that asked before the sign-out is answered as things were then...
      expect((await early)?.id).toBe(p.id);
      // ...but nobody after it is.
      expect(await late).toBeNull();
      expect(await sessionUser(p.token)).toBeNull();
    } finally {
      hold.restore();
    }
  });

  test("a paused account's lookup on its way is not kept either", async () => {
    const p = await person();
    const hold = holdFirst('get', 'FROM auth_sessions s JOIN users');
    try {
      const early = sessionUser(p.token);
      await db.run('UPDATE users SET suspended_at = ? WHERE id = ?', Date.now(), p.id);
      forgetSessions(p.id);
      hold.release();
      await early;
      expect(await sessionUser(p.token)).toBeNull();
    } finally {
      hold.restore();
    }
  });

  test('a new role, a new name and a removal are seen by the very next request', async () => {
    const p = await person();
    const other = await someone('other');
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      p.team.id,
      other.id,
      'viewer',
      Date.now(),
    );
    forgetRoles(p.team.id, other.id);
    expect((await teamsForUser(other.id)).map((t) => t.role)).toEqual(['viewer']);
    expect(await roleIn(p.team.id, other.id)).toBe('viewer');

    await setRole(p.team.id, other.id, 'admin');
    expect(await roleIn(p.team.id, other.id)).toBe('admin');
    expect((await teamsForUser(other.id)).map((t) => t.role)).toEqual(['admin']);

    await renameTeam(p.team.id, 'Renamed');
    expect((await teamsForUser(other.id)).map((t) => t.name)).toEqual(['Renamed']);
    expect((await teamsForUser(p.id)).map((t) => t.name)).toEqual(['Renamed']);

    await removeMember(p.team.id, other.id);
    expect(await roleIn(p.team.id, other.id)).toBeNull();
    expect(await teamsForUser(other.id)).toEqual([]);
  });

  test('a role asked for before a change, answered after it, is not kept', async () => {
    const p = await person();
    const other = await someone('race');
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      p.team.id,
      other.id,
      'viewer',
      Date.now(),
    );
    forgetRoles();
    const role = holdFirst('get', 'SELECT role FROM memberships');
    const teams = holdFirst('all', 'FROM teams t JOIN memberships m');
    try {
      const early = Promise.all([roleIn(p.team.id, other.id), teamsForUser(other.id)]);
      await setRole(p.team.id, other.id, 'member');
      role.release();
      teams.release();
      // Whoever asked before the change is told how it was...
      const [was, list] = await early;
      expect(was).toBe('viewer');
      expect(list.map((t) => t.role)).toEqual(['viewer']);
      // ...and everyone after is told how it is.
      expect(await roleIn(p.team.id, other.id)).toBe('member');
      expect((await teamsForUser(other.id)).map((t) => t.role)).toEqual(['member']);
    } finally {
      role.restore();
      teams.restore();
    }
  });

  test('what one caller does to its list of workspaces does not reach the next caller', async () => {
    const p = await person();
    const mine = await teamsForUser(p.id);
    mine[0]!.name = 'scribbled on';
    mine.length = 0;
    expect((await teamsForUser(p.id)).map((t) => t.name)).toEqual(['Kept']);
  });
});
