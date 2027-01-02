import { describe, expect, spyOn, test } from 'bun:test';
import { createApp } from '../app';
import { db, isWaitedFor, personWaits } from './sql';

/**
 * A person's questions and the background's take different lines (sql.ts), so a slow write of a job holds
 * nobody up.
 */
describe('who waits for a question to the app database', () => {
  test('nobody, unless a request asked', async () => {
    expect(isWaitedFor()).toBe(false);
    await personWaits(async () => {
      await Promise.resolve();
      expect(isWaitedFor()).toBe(true);
    });
    expect(isWaitedFor()).toBe(false);
  });

  test('every request through the door is somebody waiting, down to its last question', async () => {
    const seen: boolean[] = [];
    const get = spyOn(db, 'get').mockImplementation((async () => (seen.push(isWaitedFor()), null)) as typeof db.get);
    try {
      const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '', idJs: '' });
      const r = await app.request('/api/auth/me', { headers: { cookie: 'rt_s=nobody-has-this-one' } });
      expect(r.status).toBe(200);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(Boolean)).toBe(true);
    } finally {
      get.mockRestore();
    }
  });
});
