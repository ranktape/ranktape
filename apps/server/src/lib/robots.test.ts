import { describe, expect, test } from 'bun:test';
import { ROBOTS, allowedBy } from './robots';

describe('robots.txt', () => {
  // Google's renderer runs the tag and follows these rules for every request: blocked, a site's Google reads
  // vanish.
  test('Google may send what the tag and the bot pixel report', () => {
    expect(allowedBy(ROBOTS, '/api/event')).toBe(true);
    expect(allowedBy(ROBOTS, '/api/bot')).toBe(true);
    expect(allowedBy(ROBOTS, '/api/bot.gif')).toBe(true);
    expect(allowedBy(ROBOTS, '/js/rt.js')).toBe(true);
  });
  test('the rest of the API, sign-in and the AI connection stay closed', () => {
    for (const p of ['/api/sites/abc/overview', '/api/auth/me', '/oauth/authorize', '/mcp', '/l/abc', '/w/abc'])
      expect(allowedBy(ROBOTS, p)).toBe(false);
  });
});
