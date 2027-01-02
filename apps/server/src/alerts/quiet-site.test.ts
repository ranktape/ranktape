import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { createTeam, createUser, type User } from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { createSite, type Site } from '../db/app';
import { ch } from '../db/clickhouse';
import { db } from '../db/sql';
import { createAlert, quietWords, runAlerts } from './alerts';

/**
 * A site that went quiet: its owner reads when somebody last came on their own clock, never as the database
 * writes it.
 */

const LAST = Date.UTC(2026, 11, 25, 12, 10, 19, 301);
const stamp = Date.now().toString(36);
let user: User;
let site: Site;

beforeAll(async () => {
  user = await createUser({
    email: `quiet-site-${stamp}@example.com`,
    password: 'a long test password',
    verified: true,
  });
  const team = await createTeam('Test', user.id);
  site = await createSite({ domain: `quiet-site-${stamp}.example.com`, teamId: team.id, timezone: 'Asia/Kolkata' });
});
afterAll(() => deleteAccount(user));

describe('a site that went quiet', () => {
  test('the day and the hour of the last visit, on the clock of the site', () => {
    expect(quietWords(LAST, 276.6, 'Asia/Kolkata')).toBe(
      'Last visit: 25 Dec at 17:40. Usually about 277 pages are opened in that time. Is your site up, with our script still on it?',
    );
    expect(quietWords(LAST, 5, 'America/New_York')).toStartWith('Last visit: 25 Dec at 07:10. Usually about 5 pages');
  });

  test('the alert itself says it, whether the database sends the time as a number or as text', async () => {
    for (const last_ms of [LAST, String(LAST)]) {
      const { alert } = await createAlert(
        site,
        { kind: 'tracking_down', config: { hours: 12 }, channels: [{ type: 'email', to: [user.email] }] },
        user.id,
      );
      const visits = spyOn(ch, 'query').mockImplementation((async () => ({
        json: async () => [{ recent: 0, week: 3873, last_ms }],
      })) as never);
      try {
        expect(await runAlerts(Date.now(), (a) => a.id === alert.id)).toBe(1);
      } finally {
        visits.mockRestore();
      }
      const sent = await db.get<{ title: string; body: string }>(
        'SELECT title, body FROM alert_events WHERE alert_id = ?',
        alert.id,
      );
      expect(sent!.title).toBe('No visits for 12 hours');
      expect(sent!.body).toStartWith('Last visit: 25 Dec at 17:40. Usually about 277 pages');
    }
  });
});
