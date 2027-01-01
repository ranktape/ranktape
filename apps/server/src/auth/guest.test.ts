import { describe, expect, test } from 'bun:test';
import { askedFor, guestMay, withoutMoney } from './guest';

const none = { live: false, money: false };
const q = (dim?: string) => (k: string) => (k === 'dim' ? dim : undefined);

describe('what a guest can read', () => {
  test('totals, yes', () => {
    for (const p of [
      '/api/sites/abc',
      '/api/sites/abc/overview',
      '/api/sites/abc/timeseries',
      '/api/sites/abc/breakdown',
      '/api/sites/abc/places',
      '/api/sites/abc/links/pages',
    ]) {
      expect(guestMay(p, none, q('country'))).toBe(true);
    }
  });

  test('one person, a payment, a note or a setting: never', () => {
    for (const p of [
      '/api/sites/abc/sessions',
      '/api/sites/abc/sessions/s1',
      '/api/sites/abc/visitors/v1',
      '/api/sites/abc/payments',
      '/api/sites/abc/integrations',
      '/api/sites/abc/notes',
      '/api/sites/abc/setup',
      '/api/sites/abc/export.csv',
      '/api/sites/abc/onboarded',
      '/api/sites/abc/widget',
      '/api/sites/abc/links',
      '/api/sites/abc/live/visit/p1',
    ]) {
      expect(guestMay(p, { live: true, money: true })).toBe(false);
    }
  });

  test('an event property can hold an email, so it stays private', () => {
    expect(guestMay('/api/sites/abc/breakdown', none, q('prop'))).toBe(false);
  });

  test('live and money only when the owner turned them on', () => {
    expect(guestMay('/api/sites/abc/live', none)).toBe(false);
    expect(guestMay('/api/sites/abc/live/stream', { live: true, money: false })).toBe(true);
    expect(guestMay('/api/sites/abc/revenue', none)).toBe(false);
    expect(guestMay('/api/sites/abc/revenue', { live: false, money: true })).toBe(true);
  });

  test('reading the address', () => {
    expect(askedFor('/api/sites/abc')).toBe('');
    expect(askedFor('/api/sites/abc/')).toBe('');
    expect(askedFor('/api/sites/abc/live/stream')).toBe('live/stream');
  });

  test('money is taken out of every answer a guest gets, deep down too', () => {
    const out = withoutMoney({
      current: {
        visitors: 10,
        revenue: 290,
        orders: 3,
        customers: 2,
        converted: 2,
        conversion_rate: 20,
        goal_converted: 4,
        revenue_per_visitor: 29,
      },
      rows: [{ name: 'google', visitors: 4, revenue: 100 }],
      paid: true,
      note: 'x',
    });
    expect(out).toEqual({
      current: {
        visitors: 10,
        revenue: 0,
        orders: 0,
        customers: 0,
        converted: 0,
        conversion_rate: 0,
        goal_converted: 4,
        revenue_per_visitor: 0,
      },
      rows: [{ name: 'google', visitors: 4, revenue: 0 }],
      paid: false,
      note: 'x',
    });
  });
});
