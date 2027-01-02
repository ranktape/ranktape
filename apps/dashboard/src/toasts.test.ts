import { expect, test } from 'bun:test';
import { say, showThem } from './toasts';

test('what is said while the page still loads is shown when there is a place for it, in order and once', () => {
  say({ text: 'Payment received', tone: 'good' });
  say({ text: 'Email confirmed', tone: 'good' });
  const first: string[] = [];
  const stop = showThem((s) => first.push(s.text));
  expect(first).toEqual(['Payment received', 'Email confirmed']);
  say({ text: 'Saved', tone: 'good' });
  expect(first.at(-1)).toBe('Saved');

  // Another screen, another place: the old one's goodbye doesn't take the new one away.
  const second: string[] = [];
  const stopSecond = showThem((s) => second.push(s.text));
  stop();
  say({ text: 'Copied', tone: 'info' });
  expect([first.length, second]).toEqual([3, ['Copied']]);
  stopSecond();
});
