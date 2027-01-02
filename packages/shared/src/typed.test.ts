import { describe, expect, test } from 'bun:test';
import { readCampaign } from './channels';
import { hideTyped, typedIn, typedKind } from './typed';

describe('what a person typed, in the address', () => {
  test('a password, under the names forms give it', () => {
    for (const k of [
      'password',
      'Password',
      'pwd',
      'passwd',
      'new_password',
      'newPassword',
      'confirmPassword',
      'password_confirmation',
      'password2',
      'user[password]',
      'user%5Bpassword%5D',
      'passphrase',
      'login-password',
    ])
      expect([k, typedKind(k, 'hunter2!')]).toEqual([k, 'password']);
  });

  test("a word to the page isn't a password", () => {
    for (const q of [
      'password=changed',
      'password=1',
      'password=wrong',
      'password_reset=success',
      'forgot_password=true',
      'resetPasswordToken=abc123',
      'password=',
      'compass=north',
      'boarding-pass=7',
    ])
      expect([q, typedKind(q.split('=')[0]!, q.split('=')[1]!)]).toEqual([q, null]);
  });

  test('an email under any name, a phone number under its own', () => {
    expect(typedKind('email', 'me%40mail.com')).toBe('email');
    expect(typedKind('u', 'me+shop@mail.co.uk')).toBe('email');
    expect(typedKind('phone', '%2B91+98765+43210')).toBe('phone');
    expect(typedKind('phone', 'iphone-16')).toBeNull();
    expect(typedKind('v', 'react@18.2.0')).toBeNull();
    expect(typedKind('url', 'https://me@site.com/x')).toBeNull();
    expect(typedKind('order', '9876543210')).toBeNull();
  });

  test('hidden before it leaves the browser, and everything else stays as it was', () => {
    expect(hideTyped('https://a.co/login?email=me%40mail.com&password=hunter2&next=%2Fhome#top')).toBe(
      'https://a.co/login?email=~email&password=~password&next=%2Fhome#top',
    );
    // An app that keeps its pages after a #.
    expect(hideTyped('https://a.co/#/login?password=hunter2')).toBe('https://a.co/#/login?password=~password');
    expect(hideTyped('https://a.co/cb#email=me@mail.com&x=1')).toBe('https://a.co/cb#email=~email&x=1');
    for (const same of [
      'https://a.co/',
      'https://a.co/p?utm_source=x&utm_campaign=may&gclid=Cj0',
      'https://a.co/p?q=a=b&c',
      'https://a.co/p?x=%E0%A4%A',
    ])
      expect(hideTyped(same)).toBe(same);
    // Hiding twice changes nothing.
    const once = hideTyped('https://a.co/?email=me@mail.com');
    expect(hideTyped(once)).toBe(once);
  });

  test('the server learns that it was there, from a tag that hides it and from an older one that does not', () => {
    const full = 'https://a.co/login?ref=x&email=me%40mail.com&password=hunter2';
    expect(typedIn(new URL(full))).toEqual({ what: 'password', key: 'password' });
    expect(typedIn(new URL(hideTyped(full)))).toEqual({ what: 'password', key: 'password' });
    expect(typedIn(new URL('https://a.co/verify?email=me@mail.com'))).toEqual({ what: 'email', key: 'email' });
    expect(typedIn(new URL('https://a.co/?utm_source=mail'))).toBeNull();
  });

  test('where a visit came from reads the same after hiding', () => {
    const u =
      'https://a.co/?utm_source=newsletter&utm_medium=email&utm_campaign=may&via=jane&email=me@mail.com&gclid=1';
    expect(readCampaign(new URL(hideTyped(u)))).toEqual(readCampaign(new URL(u)));
  });
});
