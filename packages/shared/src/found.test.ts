import { describe, expect, test } from 'bun:test';
import { didWords } from './did';
import { FOUND_EVENTS, formKind, leavingFor, type FormLook } from './found';

const form = (f: Partial<FormLook>): FormLook => ({
  passwords: 0,
  fresh: false,
  email: false,
  message: false,
  other: false,
  button: '',
  where: '/',
  ...f,
});

describe('which form is it', () => {
  test('a sign-up, by its fields, its button or where it stands', () => {
    expect(formKind(form({ passwords: 2, email: true, button: 'Continue' }))).toBe('signup');
    expect(formKind(form({ passwords: 1, fresh: true, email: true, button: 'Continue' }))).toBe('signup');
    expect(formKind(form({ passwords: 1, email: true, button: 'Create account' }))).toBe('signup');
    expect(formKind(form({ passwords: 1, email: true, button: 'Create an account' }))).toBe('signup');
    expect(formKind(form({ passwords: 1, email: true, button: 'Continue', where: '/signup' }))).toBe('signup');
    // An email and nothing else, as "magic links" do it.
    expect(formKind(form({ email: true, button: 'Sign up' }))).toBe('signup');
    expect(formKind(form({ email: true, button: 'Start free trial' }))).toBe('signup');
    expect(formKind(form({ email: true, button: 'Continue', where: '/register' }))).toBe('signup');
    // Lovable and Supabase starters keep both forms on /auth or /login: the button decides.
    expect(formKind(form({ passwords: 1, email: true, button: 'Sign Up', where: '/login' }))).toBe('signup');
  });
  test('a log-in is never called a sign-up', () => {
    expect(formKind(form({ passwords: 1, email: true, button: 'Log in' }))).toBe('login');
    expect(formKind(form({ passwords: 1, email: true, button: 'Sign in', where: '/signup' }))).toBe('login');
    expect(formKind(form({ passwords: 1, email: true, button: 'Continue', where: '/login' }))).toBe('login');
    expect(formKind(form({ passwords: 1, button: '' }))).toBe('login');
    expect(formKind(form({ email: true, button: 'Email me a link', where: '/login' }))).toBe('login');
  });
  test('a newsletter, a waitlist, a message', () => {
    expect(formKind(form({ email: true, button: 'Subscribe' }))).toBe('email');
    expect(formKind(form({ email: true, button: 'Join the waitlist', where: '/signup' }))).toBe('email');
    expect(formKind(form({ email: true, button: 'Notify me' }))).toBe('email');
    expect(formKind(form({ email: true, message: true, button: 'Send' }))).toBe('contact');
  });
  test('what we never look at', () => {
    expect(formKind(form({ other: true, email: true, button: 'Pay' }))).toBeNull();
    expect(formKind(form({ button: 'Search' }))).toBeNull();
    // The box people talk to an AI in: no email, nothing to count.
    expect(formKind(form({ message: true, button: 'Send' }))).toBeNull();
    expect(formKind(form({ passwords: 2, button: 'Reset password' }))).toBeNull();
    expect(formKind(form({ passwords: 2, fresh: true, button: 'Save', where: '/reset-password' }))).toBeNull();
    expect(formKind(form({ email: true, button: 'Send link', where: '/forgot' }))).toBeNull();
  });
});

describe('what somebody did, in words', () => {
  test('every event the tag finds by itself has them, and one the owner named keeps its name', () => {
    for (const name of Object.values(FOUND_EVENTS)) expect(didWords(name)).not.toContain(name);
    expect(didWords('Checkout opened')).toBe('opened the checkout');
    expect(didWords('Continued with Google')).toBe('continued with Google');
    expect(didWords('Plan Click')).toBe('did “Plan Click”');
  });
});

describe('where are they going', () => {
  test('a checkout, with its own number when the address has one', () => {
    expect(leavingFor('https://checkout.stripe.com/c/pay/cs_live_a1B2c3#fidkdWxOYHwn')).toEqual({
      kind: 'pay',
      who: 'Stripe',
      id: 'cs_live_a1B2c3',
    });
    expect(leavingFor('https://checkout.stripe.com/pay/cs_test_a1')).toEqual({
      kind: 'pay',
      who: 'Stripe',
      id: 'cs_test_a1',
    });
    expect(leavingFor('https://pay.example.com/c/pay/cs_live_z9#x')).toEqual({
      kind: 'pay',
      who: 'Stripe',
      id: 'cs_live_z9',
    });
    expect(leavingFor('https://buy.stripe.com/5kA3cu?client_reference_id=p_1')).toEqual({ kind: 'pay', who: 'Stripe' });
    expect(leavingFor('https://checkout.dodopayments.com/session/cks_12ab')).toEqual({
      kind: 'pay',
      who: 'Dodo Payments',
      id: 'cks_12ab',
    });
    expect(leavingFor('https://checkout.dodopayments.com/buy/pdt_1?quantity=1')).toEqual({
      kind: 'pay',
      who: 'Dodo Payments',
    });
    expect(leavingFor('https://buy.polar.sh/polar_cl_abc')).toEqual({ kind: 'pay', who: 'Polar' });
    expect(leavingFor('https://polar.sh/checkout/polar_c_abc')).toEqual({ kind: 'pay', who: 'Polar' });
    expect(leavingFor('https://shop.lemonsqueezy.com/buy/1234')).toEqual({ kind: 'pay', who: 'Lemon Squeezy' });
  });
  test('a company they sign in with, also through Supabase and Firebase', () => {
    expect(leavingFor('https://accounts.google.com/o/oauth2/v2/auth?client_id=1')).toEqual({
      kind: 'account',
      who: 'Google',
    });
    expect(leavingFor('https://abc.supabase.co/auth/v1/authorize?provider=google&redirect_to=x')).toEqual({
      kind: 'account',
      who: 'Google',
    });
    expect(leavingFor('https://abc.supabase.co/auth/v1/authorize?redirect_to=x&provider=github')).toEqual({
      kind: 'account',
      who: 'GitHub',
    });
    expect(leavingFor('https://my-app.firebaseapp.com/__/auth/handler?apiKey=1&providerId=google.com')).toEqual({
      kind: 'account',
      who: 'Google',
    });
    expect(leavingFor('https://github.com/login/oauth/authorize?client_id=1')).toEqual({
      kind: 'account',
      who: 'GitHub',
    });
    expect(leavingFor('https://x.com/i/oauth2/authorize?x=1')).toEqual({ kind: 'account', who: 'X' });
  });
  test('any other address is none of our business', () => {
    for (const u of [
      'https://example.com/pay',
      'https://stripe.com/docs/checkout',
      'https://github.com/you/repo',
      'https://x.com/someone',
      'https://www.google.com/search?q=pay',
      'https://polar.sh/pricing',
      'https://www.paypal.com/',
      '',
      'mailto:a@b.c',
      'https://blog.example.com/pay/cs_story',
    ])
      expect(leavingFor(u)).toBeNull();
  });
});
