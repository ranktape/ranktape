import { afterEach, beforeEach, expect, test } from 'bun:test';
import { forgetMine, mine, mineIn, noteMine } from './mine';

const real = { window: globalThis.window, localStorage: globalThis.localStorage };
let shown = '';
beforeEach(() => {
  const kept = new Map<string, string>();
  shown = '';
  Object.assign(globalThis, {
    window: { history: { replaceState: (_: unknown, __: string, to: string) => void (shown = to) } },
    localStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    },
  });
});
afterEach(() => void Object.assign(globalThis, real));

test('only a website is taken from the address, and nothing somebody could play a trick with', () => {
  expect(mineIn('#mine=lovable.dev')).toBe('lovable.dev');
  expect(mineIn('#mine=My-Shop.co.uk')).toBe('my-shop.co.uk');
  for (const bad of [
    '',
    '#mine=',
    '#mine=hello',
    '#other=lovable.dev',
    '#mine=%',
    '#mine=a.com/x',
    '#mine=javascript:alert(1)',
    `#mine=${encodeURIComponent('<b>a.com')}`,
  ])
    expect([bad, mineIn(bad)]).toEqual([bad, null]);
});

test('it leaves the address at once, waits through the sign-up for a week, and is gone once used', () => {
  noteMine({ hash: '#mine=lovable.dev', pathname: '/', search: '?signup=1' }, 1000);
  expect(shown).toBe('/?signup=1');
  expect(mine(2000)).toBe('lovable.dev');
  expect(mine(1000 + 8 * 86_400_000)).toBe('');
  forgetMine();
  expect(mine(2000)).toBe('');
});
