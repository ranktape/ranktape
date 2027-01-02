import { afterAll, describe, expect, test } from 'bun:test';
import { createSite, type Site } from '../db/app';
import { createTeam, createUser, type User } from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { ensureDefaultAlerts, listAlerts } from './alerts';

/** A new website starts with five alerts to the person who added it, written in one go while they wait. */

const stamp = Date.now().toString(36);
const people: User[] = [];

async function newSite(tag: string): Promise<{ user: User; site: Site }> {
  const user = await createUser({ email: `defaults-${tag}-${stamp}@example.com`, password: 'a long test password' });
  people.push(user);
  const team = await createTeam('Test', user.id);
  const site = await createSite({ domain: `defaults-${tag}-${stamp}.example.com`, teamId: team.id });
  return { user, site };
}

afterAll(async () => {
  for (const u of people) await deleteAccount(u);
});

describe('alerts a new website starts with', () => {
  test('never to someone outside the workspace, and nothing without an address', async () => {
    const { site } = await newSite('outside');
    await ensureDefaultAlerts(site, `stranger-${stamp}@example.com`, null);
    await ensureDefaultAlerts(site, null, null);
    expect(await listAlerts(site.id)).toEqual([]);
  });
});
