import { beforeEach, describe, expect, test } from 'bun:test';
import { CONTINUED, FOUND_EVENTS } from '@ranktape/shared/src/found';
import { createSite } from '../db/app';
import { forgetFound, foundOn, momentCondition, noteFound, sentByItself } from './found';
import { cleanSteps } from './funnels';
import { createGoal, deleteGoal, FOUND_BY, listGoals } from './goals';

let n = 0;
const site = () => createSite({ domain: `found-${++n}-${Date.now()}.com`, teamId: null });
beforeEach(() => forgetFound());

describe('goals that make themselves', () => {
  test('the first sign-up form that goes through becomes a goal, once', async () => {
    const s = await site();
    const one = await noteFound(s, FOUND_EVENTS.signup, '/signup');
    expect(one?.goal).toBeString();
    await noteFound(s, FOUND_EVENTS.signup, '/signup');
    forgetFound();
    await noteFound(s, FOUND_EVENTS.signup, '/start');
    const goals = await listGoals(s.id);
    expect(goals.map((g) => [g.name, g.kind, g.match, g.created_by])).toEqual([
      ['Sign-ups', 'event', 'Sign-up form sent', FOUND_BY],
    ]);
    expect(await foundOn(s.id)).toMatchObject([{ name: 'Sign-up form sent', path: '/signup' }]);
  });

  test('a goal the owner deleted stays deleted', async () => {
    const s = await site();
    const one = await noteFound(s, FOUND_EVENTS.checkout, '/pricing');
    await deleteGoal(s.id, one!.goal!);
    forgetFound();
    expect(await noteFound(s, FOUND_EVENTS.checkout, '/pricing')).toBeNull();
    expect(await listGoals(s.id)).toEqual([]);
  });

  test('no second goal for a moment the owner already counts', async () => {
    const s = await site();
    await createGoal(s, { name: 'Signed up', kind: 'page', match: '/welcome' }, 'someone');
    const one = await noteFound(s, FOUND_EVENTS.signup, '/signup');
    expect(one).toMatchObject({ name: 'Sign-up form sent' });
    expect(one!.goal).toBeUndefined();
    expect((await listGoals(s.id)).length).toBe(1);
  });

  test('many people signing up in the same second make one goal', async () => {
    const s = await site();
    await Promise.all(Array.from({ length: 20 }, () => noteFound(s, FOUND_EVENTS.signup, '/signup')));
    expect((await listGoals(s.id)).length).toBe(1);
  });

  test('logging in is never a goal, and neither is an event the owner sends', async () => {
    const s = await site();
    expect(await noteFound(s, FOUND_EVENTS.login, '/login')).toBeNull();
    expect(await noteFound(s, 'Purchase', '/')).toBeNull();
    expect(await noteFound(s, `${CONTINUED}${'x'.repeat(60)}`, '/')).toBeNull();
    expect(await listGoals(s.id)).toEqual([]);
  });

  test('"Continued with Google" becomes one of its own', async () => {
    const s = await site();
    await noteFound(s, `${CONTINUED}Google`, '/login');
    expect((await listGoals(s.id)).map((g) => g.name)).toEqual(['Continued with Google']);
  });
});

describe('what the tag sends by itself is free', () => {
  test.each([
    [FOUND_EVENTS.signup, true],
    [FOUND_EVENTS.login, true],
    [FOUND_EVENTS.checkout, true],
    ['Continued with GitHub', true],
    ['Outbound Link: Click', true],
    ['Purchase', false],
    ['Signup', false],
    [`${CONTINUED}${'x'.repeat(60)}`, false],
  ])('%s: %p', (name, free) => expect(sentByItself(name)).toBe(free));
});

describe('moments in a funnel', () => {
  test('a step can be a moment, and only one we know', () => {
    expect(
      cleanSteps([
        { kind: 'moment', match: 'came' },
        { kind: 'moment', match: 'paid' },
      ]),
    ).toHaveLength(2);
    expect(() =>
      cleanSteps([
        { kind: 'moment', match: 'came' },
        { kind: 'moment', match: 'DROP' },
      ]),
    ).toThrow('a moment is');
  });

  test("the owner's own sign-up goal is a way to do it too", async () => {
    const s = await site();
    await createGoal(s, { name: 'Registered', kind: 'page', match: '/welcome' });
    await createGoal(s, { name: 'Watched the film', kind: 'event', match: 'film' });
    const params: Record<string, unknown> = {};
    const sql = momentCondition('signup', await listGoals(s.id), 'x', params);
    expect(sql).toContain('match(path, {xg0:String})');
    expect(params).toEqual({ x: 'Sign-up form sent', xw: 'Continued with ', xg0: '^/welcome$' });
  });
});
