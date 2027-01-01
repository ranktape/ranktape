import { afterEach, expect, test } from 'bun:test';
import { config } from '../config';
import { createInvite, createTeam, createUser } from './accounts';
import { doorsOpen, mayJoin } from './doors';

const stamp = Date.now().toString(36);
const was = config.signupOpen;
afterEach(() => Object.assign(config, { signupOpen: was }));

test('the first account owns the server, and after that the door is shut', async () => {
  Object.assign(config, { signupOpen: false });
  const owner = await createUser({ email: `owner-${stamp}@example.com`, password: 'a long test password' });
  expect(await doorsOpen()).toBe(false);
  expect(await mayJoin({ email: `somebody-${stamp}@example.com`, proven: true })).toBe(false);

  const team = await createTeam('Home', owner.id);
  const { token } = await createInvite(team.id, `friend-${stamp}@example.com`, 'member', owner.id);
  expect(await mayJoin({ email: `Friend-${stamp}@example.com`, proven: true, invite: token })).toBe(true);
  expect(await mayJoin({ email: `other-${stamp}@example.com`, proven: true, invite: token })).toBe(false);
});

test('SIGNUP_OPEN lets everybody in', async () => {
  Object.assign(config, { signupOpen: true });
  expect(await mayJoin({ email: `anyone-${stamp}@example.com`, proven: false })).toBe(true);
});
