import type { Site } from '../db/app';
import { db } from '../db/sql';
import { theBook } from '../linkmap/book';
import { enqueue } from '../ops/queue';

const DAY = 86_400_000;
export const AWAY_DAYS = 21;
const dayAfter = (day: string) => new Date(Date.parse(day) + DAY).toISOString().slice(0, 10);

async function around(site: Site, now: number): Promise<boolean> {
  if (!site.team_id) return false;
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

export async function sendWeek(site: Site, day: string, now = Date.now()): Promise<boolean> {
  if (new Date(`${day}T12:00:00Z`).getUTCDay() !== 0 || site.domain.endsWith('.local')) return false;
  return (await enqueue('week', { id: `week:${site.id}:${dayAfter(day)}`, siteId: site.id }, now)).added;
}

export async function sendNight(site: Site, day: string, now = Date.now()): Promise<boolean> {
  if (site.domain.endsWith('.local') || !(await around(site, now))) return false;
  return (
    await enqueue(
      'night',
      { id: `night:${site.id}:${dayAfter(day)}`, siteId: site.id, payload: { day: dayAfter(day) } },
      now,
    )
  ).added;
}

export async function sendDomain(site: Site, day: string, now = Date.now()): Promise<boolean> {
  if (site.domain.endsWith('.local') || !theBook(now)) return false;
  return (await enqueue('domain', { id: `domain:${site.id}:${day}`, siteId: site.id, payload: { day } }, now)).added;
}
