import type { Site } from '../db/app';
import { db } from '../db/sql';
import { theBook } from '../linkmap/book';
import { enqueue } from '../ops/queue';

/**
 * Who gets a night, and when. In a file of its own because the brain sends it (notice/notice.ts), and the
 * brain must not load all of Grow to do so: that closes a circle and the server doesn't start.
 */

const DAY = 86_400_000;
/** Owners who haven't come for this long get no nights: nobody would read them. */
export const AWAY_DAYS = 21;
const dayAfter = (day: string) => new Date(Date.parse(day) + DAY).toISOString().slice(0, 10);

/** Is anybody on this team still coming? */
async function around(site: Site, now: number): Promise<boolean> {
  if (!site.team_id) return false;
  // In a browser, or through their own AI: some owners never open the dashboard.
  const r = await db.get<{ at: number | null }>(
    `SELECT max(at) AS at FROM (
       SELECT max(s.last_seen_at) AS at FROM auth_sessions s JOIN memberships m ON m.user_id = s.user_id WHERE m.team_id = ?
       UNION ALL SELECT max(last_used_at) AS at FROM api_keys WHERE team_id = ?
     ) seen`,
    site.team_id,
    site.team_id,
  );
  return Boolean(r?.at && now - Number(r.at) < AWAY_DAYS * DAY);
}

/**
 * The night after a Sunday: the week that begins is worked out before the owner and the weekly mail are up
 * (brain/mine.ts). For an owner who hasn't come for weeks as well: the mail with one job in it is the best
 * reason to come back.
 */
export async function sendWeek(site: Site, day: string, now = Date.now()): Promise<boolean> {
  if (new Date(`${day}T12:00:00Z`).getUTCDay() !== 0 || site.domain.endsWith('.local')) return false;
  return (await enqueue('week', { id: `week:${site.id}:${dayAfter(day)}`, siteId: site.id }, now)).added;
}

/** Sent by the brain when it has judged `day` (notice/notice.ts), so the analyst has yesterday in hand. */
export async function sendNight(site: Site, day: string, now = Date.now()): Promise<boolean> {
  // A .local site is on somebody's own computer (the demo is one): nobody on the web can name it.
  if (site.domain.endsWith('.local') || !(await around(site, now))) return false;
  return (
    await enqueue(
      'night',
      { id: `night:${site.id}:${dayAfter(day)}`, siteId: site.id, payload: { day: dayAfter(day) } },
      now,
    )
  ).added;
}

/** The domain's strength, every day (linkmap/watch.ts): links that came yesterday are looked for and counted. */
export async function sendDomain(site: Site, day: string, now = Date.now()): Promise<boolean> {
  if (site.domain.endsWith('.local') || !theBook(now)) return false;
  return (await enqueue('domain', { id: `domain:${site.id}:${day}`, siteId: site.id, payload: { day } }, now)).added;
}
