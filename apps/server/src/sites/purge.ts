import { db } from '../db/app';
import {
  command,
  ARRIVALS,
  CLICKS,
  EVENTS,
  SIGNALS,
  BOT_HITS,
  LINK_CLICKS,
  GSC,
  GSC_AI,
  GSC_AI_PLACES,
  GSC_READS,
  HIT_NUMBERS,
  INGEST_LEDGER,
  OUTSIDE,
  PAGE_FACTS,
  RECORDINGS,
  SET_ASIDE,
  WAITING,
} from '../db/clickhouse';
import { clearKeyCache } from '../auth/accounts';
import { revokeGsc } from '../gsc/gsc';
import { removeSiteConnections } from '../connect/connect';
import { removeDomain } from '../proxy/proxy';
import { setupKeys } from '../setup/options';
import { forgetFound, foundKey } from '../analytics/found';
import { forgetLive } from '../live/live';
import { forgetCapture } from '../ingest/bots';
import { forgetReports } from '../grow/store';
import { forgetPrivate } from '../private/private';
import { forgetActivity } from '../grow/activity';
import { forgetName } from '../grow/name';
import { orElse } from '../lib/fellback';
import { takeBack } from '../getfound/map';

export const SITE_TABLES = [
  'blind_tests',
  'client_reports',
  'links',
  'goals',
  'funnels',
  'notes',
  'segments',
  'identities',
  'profiles',
  'indexnow',
  'site_urls',
  'site_maps',
  'page_moves',
  'activity',
  'grow_setup',
  'grow_tests',
  'agent_runs',
  'agent_events',
  'agent_notes',
  'deploys',
  'site_prints',
  'grow_sitemap',
  'grow_doors',
  'grow_library',
  'cli_devices',
  'social_posts',
  'social_lookups',
  'mentions',
  'mention_names',
  'site_copies',
  'site_domains',
  'site_handles',
  'payment_returns',
  'payment_unmatched',
  'page_watch',
  'site_looks',
  'private_people',
  'private_checks',
  'integrations',
  'payments',
  'customers',
  'alerts',
  'alert_events',
  'audits',
  'jobs',
  'ai_watch',
  'ai_readings',
  'predictions',
  'notice_days',
  'notice_findings',
  'bought_wants',
  'vercel_links',
  'github_links',
  'idea_answers',
  'campaigns',
  'key_shares',
  'robots',
  'robot_looks',
];

export async function purgeSiteData(siteId: string): Promise<void> {
  await purgeAppData(siteId);
  await purgeAnalytics(siteId);
}

export async function purgeAppData(siteId: string): Promise<void> {
  await Promise.all([
    takeBack(siteId)
      .catch(orElse(undefined, '[purge] taking our map out of their Search Console', siteId))
      .then(() => revokeGsc(siteId))
      .catch(orElse(undefined, '[purge] giving back the Search Console access', siteId)),
    removeSiteConnections(siteId).catch((e) => console.error('[purge] connections', (e as Error).message)),
    removeDomain(siteId).catch(orElse(undefined, '[purge] removing the tracking domain', siteId)),
  ]);
  const kept = [...Object.values(setupKeys(siteId)), `ai-capture:${siteId}`, foundKey(siteId), `brought:${siteId}`];
  await db.together([
    ...SITE_TABLES.map((t): [string, string] => [`DELETE FROM ${t} WHERE site_id = ?`, siteId]),
    ['DELETE FROM audit_pages WHERE audit_id IN (SELECT id FROM audits WHERE site_id = ?)', siteId],
    ['UPDATE api_keys SET revoked_at = ? WHERE site_id = ? AND revoked_at IS NULL', Date.now(), siteId],
    [`DELETE FROM kv WHERE k IN (${kept.map(() => '?').join(', ')})`, ...kept],
  ]);
  forgetLive(siteId);
  forgetCapture(siteId);
  forgetReports(siteId);
  forgetPrivate(siteId);
  forgetActivity(siteId);
  forgetName(siteId);
  forgetFound(siteId);
  clearKeyCache();
}

export async function endAiAccessIfNoSites(teamId: string): Promise<number> {
  const left = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sites WHERE team_id = ? AND deleted_at IS NULL',
    teamId,
  );
  if (Number(left?.n ?? 0) > 0) return 0;
  const now = Date.now();
  let ended = 0;
  await db.tx(async () => {
    const keys = await db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM api_keys WHERE team_id = ? AND revoked_at IS NULL',
      teamId,
    );
    const apps = await db.get<{ n: number }>(
      'SELECT COUNT(DISTINCT family) AS n FROM oauth_tokens WHERE team_id = ? AND revoked_at IS NULL',
      teamId,
    );
    ended = Number(keys?.n ?? 0) + Number(apps?.n ?? 0);
    await db.run('UPDATE api_keys SET revoked_at = ? WHERE team_id = ? AND revoked_at IS NULL', now, teamId);
    await db.run('UPDATE oauth_tokens SET revoked_at = ? WHERE team_id = ? AND revoked_at IS NULL', now, teamId);
    await db.run('DELETE FROM oauth_codes WHERE team_id = ?', teamId);
  });
  clearKeyCache();
  return ended;
}

export const HOUSE_TABLES = [
  EVENTS,
  SIGNALS,
  CLICKS,
  BOT_HITS,
  LINK_CLICKS,
  GSC,
  GSC_AI,
  GSC_AI_PLACES,
  GSC_READS,
  OUTSIDE,
  PAGE_FACTS,
  RECORDINGS,
  ARRIVALS,
  HIT_NUMBERS,
  INGEST_LEDGER,
  SET_ASIDE,
  WAITING,
];

export async function purgeAnalytics(siteId: string): Promise<void> {
  for (const table of HOUSE_TABLES) {
    await command(`ALTER TABLE ${table} DELETE WHERE site_id = {site:String}`, { site: siteId });
  }
  await db.run('DELETE FROM sites WHERE id = ? AND deleted_at IS NOT NULL', siteId);
}

export async function sweepDeletedSites(now = Date.now()): Promise<number> {
  const rows = await db.all<{ id: string }>(
    'SELECT id FROM sites WHERE deleted_at IS NOT NULL AND deleted_at < ?',
    now - 10 * 60_000,
  );
  let done = 0;
  for (const r of rows) {
    try {
      await purgeSiteData(r.id);
      done++;
    } catch (e) {
      console.error('[sites] purge', r.id, (e as Error).message);
    }
  }
  return done;
}
