import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { db } from '../db/sql';
import {
  createSession,
  createTeam,
  createUser,
  findUserByEmail,
  getUser,
  roleIn,
  teamsForUser,
  type User,
} from './accounts';
import { deleteAccount } from './erase';

/**
 * Signing up, making a workspace and signing in each write in one trip to the app database (it is an ocean
 * away), and still behave as they did when each step was its own question.
 */

const stamp = Date.now().toString(36);
const people: User[] = [];
const keep = (u: User) => (people.push(u), u);

afterAll(async () => {
  for (const u of people) await deleteAccount(u);
});

describe('one trip each', () => {
  test('a new account is written and read back in one question', async () => {
    const get = spyOn(db, 'get');
    const run = spyOn(db, 'run');
    try {
      const u = keep(
        await createUser({
          email: `One-Trip-${stamp}@Example.com`,
          password: 'a long test password',
          name: '  Asha  ',
        }),
      );
      // Only questions about accounts: an earlier test's activity log may save itself while the password is
      // hashed.
      const about = (calls: unknown[][]) => calls.filter((c) => /\busers\b/.test(String(c[0])));
      expect(about(get.mock.calls)).toHaveLength(1);
      expect(about(run.mock.calls)).toEqual([]);
      expect(u.email).toBe(`one-trip-${stamp}@example.com`);
      expect(u.name).toBe('Asha');
      expect(u.has_password).toBe(true);
      expect(u.email_verified_at).toBeNull();
      expect(await getUser(u.id)).toEqual(u);
    } finally {
      get.mockRestore();
      run.mockRestore();
    }
  });

  test('an address already taken, in any letter case, is refused and nothing changes', async () => {
    const email = `taken-${stamp}@example.com`;
    const first = keep(await createUser({ email, password: 'a long test password' }));
    await expect(createUser({ email: email.toUpperCase(), password: 'another long password' })).rejects.toThrow(
      'already exists',
    );
    // Even with a password that would be refused, the person hears that they already have an account.
    await expect(createUser({ email, password: 'x' })).rejects.toThrow('already exists');
    expect((await findUserByEmail(email))!.id).toBe(first.id);
  });

  test('a password that would be refused still says why, for a new address', async () => {
    await expect(createUser({ email: `weak-${stamp}@example.com`, password: 'x' })).rejects.toThrow();
    expect(await findUserByEmail(`weak-${stamp}@example.com`)).toBeNull();
  });

  test('a workspace comes with its owner, in one question', async () => {
    const u = keep(await createUser({ email: `team-${stamp}@example.com`, password: 'a long test password' }));
    const get = spyOn(db, 'get');
    let team;
    try {
      team = await createTeam('  Shop  ', u.id, 1_700_000_000_000);
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
    }
    expect(team).toMatchObject({ name: 'Shop', created_at: 1_700_000_000_000 });
    expect(await roleIn(team.id, u.id)).toBe('owner');
    expect((await teamsForUser(u.id)).map((t) => t.id)).toContain(team.id);
  });

  test('a workspace for someone who does not exist is refused whole', async () => {
    await expect(createTeam('Nobody', `missing-${stamp}`)).rejects.toThrow();
    expect(await db.get('SELECT id FROM teams WHERE name = ?', 'Nobody')).toBeNull();
  });

  test('signing in writes the session and the time of it together', async () => {
    const u = keep(await createUser({ email: `session-${stamp}@example.com`, password: 'a long test password' }));
    expect(u.last_login_at).toBeNull();
    const run = spyOn(db, 'run');
    try {
      await createSession(u.id, '203.0.113.9', 'test browser', { country: 'IN', city: 'Pune' });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      run.mockRestore();
    }
    expect((await getUser(u.id))!.last_login_at).toBeGreaterThan(0);
    expect(await db.get('SELECT ip, ua, country, city FROM auth_sessions WHERE user_id = ?', u.id)).toEqual({
      ip: '203.0.113.9',
      ua: 'test browser',
      country: 'IN',
      city: 'Pune',
    });
  });
});
