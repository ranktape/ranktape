import { describe, expect, test } from 'bun:test';
import { closestName } from './names';

const events = [
  { name: 'signup', count: 42 },
  { name: 'Demo Request', count: 7 },
  { name: 'Outbound Link: Click', count: 300 },
  { name: 'checkout_started', count: 12 },
];

describe('the name someone probably meant', () => {
  test('a slip of the finger', () => {
    expect(closestName('sinnup', events)?.name).toBe('signup');
    expect(closestName('singup', events)?.name).toBe('signup');
    expect(closestName('demo requst', events)?.name).toBe('Demo Request');
  });
  test('case, spaces and underscores', () => {
    expect(closestName('Sign Up', events)?.name).toBe('signup');
    expect(closestName('SIGN_UP', events)?.name).toBe('signup');
    expect(closestName('Checkout Started', events)?.name).toBe('checkout_started');
  });
  test('pages too', () => {
    expect(
      closestName('/thank-yuo', [
        { name: '/thank-you', count: 5 },
        { name: '/pricing', count: 90 },
      ])?.name,
    ).toBe('/thank-you');
  });
  test('a part of a longer name, only when nothing is closer', () => {
    expect(closestName('checkout', events)?.name).toBe('checkout_started');
  });
  test('typos only, when asked', () => {
    expect(closestName('demo_booked', [{ name: 'demo', count: 1 }], { parts: false })).toBeNull();
    expect(closestName('dmeo', [{ name: 'demo', count: 1 }], { parts: false })?.name).toBe('demo');
  });
  test('nothing close, nothing made up', () => {
    expect(closestName('sam taylor', events)).toBeNull();
    expect(closestName('purchase', events)).toBeNull();
    expect(closestName('signin', events)).toBeNull();
    expect(closestName('signup', events)).toBeNull();
    expect(closestName('', events)).toBeNull();
  });
});
