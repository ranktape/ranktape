import { BOTS, parseRobots, probeBots, type BotProbe, type Fetcher } from '@ranktape/engine';
import type { Door, DoorCheck } from '@ranktape/shared/src/doors';
import { db, type Site } from '../db/app';
import { siteBase } from '../links/routes';
import { engineFetcher } from './fetcher';

/**
 * Names for training that also decide whether an app may answer from the pages: on the screen they are that
 * app's door.
 */
const APPS = new Map(BOTS.flatMap((b) => (b.alsoAnswers ? [[b.token, b.alsoAnswers] as const] : [])));
const asDoor = <D extends DoorCheck['doors'][number]>(d: D): D =>
  APPS.has(d.token) ? { ...d, purpose: 'answers', label: APPS.get(d.token)! } : d;

export async function doorStatus(siteId: string): Promise<DoorCheck | null> {
  const row = await db.get<{ result: string }>('SELECT result FROM grow_doors WHERE site_id = ?', siteId);
  if (!row) return null;
  const check = JSON.parse(row.result) as DoorCheck;
  return { ...check, doors: check.doors.map(asDoor) };
}

/** `opened`: a normal browser got the page. When it didn't, only what robots.txt says is known. */
function doorOf(b: BotProbe, opened: boolean): Door {
  if (!b.allowed) return 'robots';
  if (!opened) return 'unknown';
  if (b.refused) return 'firewall';
  if (b.thin) return 'thin';
  // A name that only stands in robots.txt (Google-Extended) never knocks: being allowed is all there is to
  // it.
  return b.status === 200 || !b.bot.ua ? 'open' : 'unknown';
}

export async function checkDoors(site: Site, fetcher: Fetcher = engineFetcher, now = Date.now()): Promise<DoorCheck> {
  const origin = new URL(siteBase(site)).origin;
  const robotsRes = await fetcher(`${origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 500_000 });
  const robotsFound = robotsRes.status === 200 && !/<html/i.test(robotsRes.text.slice(0, 500));
  const robots = robotsFound ? parseRobots(robotsRes.text) : null;
  const { browserStatus, bots } = await probeBots(origin, robots, fetcher, { realRequests: true });
  const check: DoorCheck = {
    at: now,
    robotsFound,
    browserStatus,
    doors: bots.map((b) =>
      asDoor({
        token: b.bot.token,
        company: b.bot.company,
        purpose: b.bot.purpose,
        label: b.bot.label,
        status: b.status,
        door: doorOf(b, browserStatus === 200),
      }),
    ),
  };
  // A site that is down for a minute keeps the doors tried before: whoever asked is told what happened just
  // now.
  if (browserStatus !== 200 && (await doorStatus(site.id))?.browserStatus === 200) return check;
  await db.run(
    'INSERT INTO grow_doors (site_id, result, at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET result = excluded.result, at = excluded.at',
    site.id,
    JSON.stringify(check),
    now,
  );
  return check;
}
