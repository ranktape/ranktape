import { describe, expect, test } from 'bun:test';
import { retryAfterSeconds, retryWait, stillFresh } from './steady';

// How the dashboard waits when the server is busy or asks it to slow down, and when coming back to a screen
// asks the server again. These decide how many requests a rush of tab presses sends.

describe('Retry-After', () => {
  test('reads seconds', () => {
    expect(retryAfterSeconds('5')).toBe(5);
    expect(retryAfterSeconds('0')).toBe(0);
  });

  test('reads a date, as seconds from now', () => {
    const now = Date.parse('2026-12-22T10:00:00Z');
    expect(retryAfterSeconds('Tue, 22 Dec 2026 10:00:30 GMT', now)).toBe(30);
    // A date already past means "now", never a negative wait.
    expect(retryAfterSeconds('Tue, 22 Dec 2026 09:59:00 GMT', now)).toBe(0);
  });

  test('ignores what it cannot read', () => {
    expect(retryAfterSeconds(null)).toBeUndefined();
    expect(retryAfterSeconds('')).toBeUndefined();
    expect(retryAfterSeconds('soon')).toBeUndefined();
    expect(retryAfterSeconds('-3')).toBeUndefined();
  });
});

describe('the wait before asking again', () => {
  test('never sooner than the server asked', () => {
    expect(retryWait({ retryAfter: 10 }, 503, 0, 0)).toBe(10_000);
    expect(retryWait({ retryAfter: 10 }, 429, 0, 1)).toBe(10_500);
  });

  test('grows each time, and stops growing', () => {
    expect(retryWait(null, 500, 0, 0)).toBe(2000);
    expect(retryWait(null, 500, 1, 0)).toBe(4000);
    expect(retryWait(null, 500, 9, 0)).toBe(30_000);
    expect(retryWait(null, 0, 0, 0)).toBe(500);
    expect(retryWait(null, 0, 9, 0)).toBe(8000);
  });

  test('a busy server is answered a little differently by each screen', () => {
    const a = retryWait({ code: 'busy' }, 503, 1, 0.1);
    const b = retryWait({ code: 'busy' }, 503, 1, 0.9);
    expect(a).toBe(2100);
    expect(b).toBe(2900);
    // A 429 without Retry-After is waited out like a busy server.
    expect(retryWait(null, 429, 1, 0.5)).toBe(2500);
  });
});

describe('coming back to a screen', () => {
  test('within 2 s, the answer stands, whatever happened', () => {
    expect(stillFresh(1_999, 3, 9)).toBe(true);
  });

  test('within 15 s, only if nothing changed since', () => {
    expect(stillFresh(10_000, 3, 3)).toBe(true);
    expect(stillFresh(10_000, 3, 4)).toBe(false);
  });

  test('after 15 s, always asks again', () => {
    expect(stillFresh(15_000, 3, 3)).toBe(false);
  });
});
