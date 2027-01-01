import { describe, expect, test } from 'bun:test';
import { onlyWhatWeSee } from './ai';

const DAY = 86_400_000;
const now = Date.parse('2026-12-24T02:00:00Z');
const report = { reads: 0, unread: [{ path: '/pricing', views: 11 }] };

describe('what AI read, only as far as we can see', () => {
  test('without the site’s own server reporting, no page is called unread', () => {
    const got = onlyWhatWeSee(report, {}, now);
    expect(got.unread).toEqual([]);
    expect(got.sees_ai_readers).toBe(false);
  });
  test('a server that reported in the last 14 days: the unread pages are a fact', () => {
    const got = onlyWhatWeSee(report, { edgeAt: now - 13 * DAY }, now);
    expect(got.unread).toEqual(report.unread);
    expect(got.sees_ai_readers).toBe(true);
  });
  test('one that went silent is no longer proof of anything', () => {
    expect(onlyWhatWeSee(report, { edgeAt: now - 15 * DAY }, now).sees_ai_readers).toBe(false);
  });
});
