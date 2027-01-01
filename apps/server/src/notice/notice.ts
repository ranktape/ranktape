import { db, getSite, listSites, type Site } from '../db/app';
import { savesStuckMs } from '../db/clickhouse';
import { localDateKey, localNow } from '../api/period';
import { defineJob, enqueue, type Job } from '../ops/queue';
import type { Insight } from '../api/insights';
import { orElse } from '../lib/fellback';
import { sendDomain, sendNight, sendWeek } from '../night/send';
import { addDays, nightData } from './data';
import { think, type Finding, type Night, type Receipt } from './think';
import { fourWeeks } from './weeks';

const DAY = 86_400_000;
const AFTER_HOUR = 3;
const PER_PASS = 5_000;
const KEEP_DAYS = 400;

export async function saveFinding(siteId: string, f: Finding, now = Date.now()): Promise<void> {
  await db.run(
    `INSERT INTO notice_findings (site_id, id, day, metric, level, insight, receipt, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, id) DO UPDATE SET day = excluded.day, metric = excluded.metric, level = excluded.level,
       insight = excluded.insight, receipt = excluded.receipt, at = excluded.at`,
    siteId,
    f.id,
    f.day,
    f.metric,
    f.level,
    JSON.stringify(f.insight),
    JSON.stringify(f.receipt),
    now,
  );
}

export async function saveNight(siteId: string, day: string, night: Night, now = Date.now()): Promise<void> {
  for (const f of night.findings) await saveFinding(siteId, f, now);
  await db.run(
    `INSERT INTO notice_days (site_id, day, ran_at, fired, shown, rejected, bar, per_month, skipped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, day) DO UPDATE SET ran_at = excluded.ran_at, fired = excluded.fired, shown = excluded.shown,
       rejected = excluded.rejected, bar = excluded.bar, per_month = excluded.per_month, skipped = excluded.skipped`,
    siteId,
    day,
    now,
    night.fired,
    night.findings.length,
    night.rejected,
    night.bar,
    night.perMonth,
    JSON.stringify(night.skipped),
  );
}

export async function noticedIn(siteId: string, from: string, to: string, limit = 3): Promise<Insight[]> {
  const rows = await db.all<{ insight: string }>(
    'SELECT insight FROM notice_findings WHERE site_id = ? AND day >= ? AND day <= ? ORDER BY day DESC, at DESC LIMIT ?',
    siteId,
    from,
    to,
    limit,
  );
  const out: Insight[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.insight) as Insight);
    } catch (e) {
      console.error('[notice] a saved finding could not be read', siteId, (e as Error).message);
    }
  }
  return out;
}

export async function receiptFor(siteId: string, id: string): Promise<Receipt | null> {
  const r = await db.get<{ receipt: string }>(
    'SELECT receipt FROM notice_findings WHERE site_id = ? AND id = ?',
    siteId,
    id,
  );
  return r ? (JSON.parse(r.receipt) as Receipt) : null;
}

export async function purgeNotice(now = Date.now()): Promise<void> {
  const before = new Date(now - KEEP_DAYS * DAY).toISOString().slice(0, 10);
  await db.run('DELETE FROM notice_findings WHERE day < ?', before);
  await db.run('DELETE FROM notice_days WHERE day < ?', before);
}

async function noticeSite(site: Site, day: string, now = Date.now()): Promise<Night> {
  const night = await think(await nightData(site, day, now));
  const slow = await fourWeeks(site, day).catch(orElse(null, '[notice] four weeks of Google clicks', site.domain));
  if (slow) {
    night.fired++;
    night.findings.push(slow);
  }
  await saveNight(site.id, day, night, now);
  return night;
}

async function run(job: Job<{ day?: unknown }>): Promise<void> {
  const site = job.siteId ? getSite(job.siteId) : null;
  const day = String(job.payload.day ?? '');
  if (!site || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const skip = (why: string) =>
    saveNight(site.id, day, { findings: [], fired: 0, rejected: 0, skipped: [why], bar: 0, perMonth: 0 });
  try {
    if (savesStuckMs() > 0) throw new Error('visits are waiting to be saved; the day may be short');
    await noticeSite(site, day);
    await sendDomain(site, day).catch(orElse(false, '[domain] could not be sent', site.domain));
    await sendNight(site, day).catch(orElse(false, '[night] could not be sent', site.domain));
    await sendWeek(site, day).catch(orElse(false, '[week] could not be sent', site.domain));
  } catch (e) {
    if (job.tries >= job.maxTries) await skip(`error: ${(e as Error).message.slice(0, 200)}`);
    throw e;
  }
}

defineJob('notice', { run, concurrency: 2, leaseMs: 60_000, maxTries: 3, timeoutMs: 5 * 60_000 });

export function dayToJudge(site: Pick<Site, 'timezone'>, now: number): string | null {
  const tz = site.timezone || 'UTC';
  if (localNow(new Date(now), tz).h < AFTER_HOUR) return null;
  return addDays(localDateKey(new Date(now), tz), -1);
}

export async function planNotice(now = Date.now(), sites: Site[] = listSites()): Promise<number> {
  const due = new Map<string, Site[]>();
  for (const s of sites) {
    const day = dayToJudge(s, now);
    if (!day) continue;
    const list = due.get(day) ?? [];
    list.push(s);
    due.set(day, list);
  }
  let sent = 0;
  const inLine = new Set(
    (await db.all<{ id: string }>("SELECT id FROM jobs WHERE kind = 'notice' AND state IN ('waiting', 'running')")).map(
      (r) => r.id,
    ),
  );
  for (const [day, list] of due) {
    const done = new Set(
      (await db.all<{ site_id: string }>('SELECT site_id FROM notice_days WHERE day = ?', day)).map((r) => r.site_id),
    );
    for (const s of list) {
      if (sent >= PER_PASS) break;
      if (done.has(s.id) || inLine.has(`notice:${s.id}:${day}`)) continue;
      const spread = (parseInt(s.id.replace(/[^0-9a-f]/gi, '').slice(-6) || '0', 16) % 1200) * 1000;
      if (
        (
          await enqueue(
            'notice',
            { id: `notice:${s.id}:${day}`, siteId: s.id, payload: { day }, runAt: now + spread },
            now,
          )
        ).added
      )
        sent++;
    }
  }
  return sent;
}

export function startNotice(): () => void {
  const tick = () => void planNotice().catch((e) => console.error('[notice] plan', (e as Error).message));
  const first = setTimeout(tick, 2 * 60_000);
  const timer = setInterval(tick, 15 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
