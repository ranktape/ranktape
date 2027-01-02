import { db } from '../db/app';
import {
  command,
  query,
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
} from '../db/clickhouse';
import { clearKeyCache } from '../auth/accounts';
import { revokeGsc } from '../gsc/gsc';
import { removeSiteConnections } from '../connect/connect';
import { removeDomain } from '../proxy/proxy';
import { setupKeys } from '../setup/options';
import { forgetFound, foundKey } from '../analytics/found';
import { forgetLive } from '../live/live';
import { forgetCapture } from '../ingest/bots';
import { forgetIdentity, userKeysOf } from '../ingest/identity';
import { forgetReports } from '../grow/store';
import { forgetPrivate } from '../private/private';
import { forgetActivity } from '../grow/activity';
import { forgetName } from '../grow/name';
import { orElse } from '../lib/fellback';
import { takeBack } from '../getfound/map';

/** Tables that hold data for one site only (each has a site_id column). */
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

/**
 * Remove everything stored for a deleted site: connections, payments, alerts, audits, links, goals,
 * identified users and all analytics. If ClickHouse is unreachable the hourly sweep tries again (the site row
 * stays until it succeeds).
 */
export async function purgeSiteData(siteId: string): Promise<void> {
  await purgeAppData(siteId);
  await purgeAnalytics(siteId);
}

/**
 * The quick part, done before the owner is told the site is gone: connections are cut and every row in the
 * app database that belongs to the site is removed.
 */
export async function purgeAppData(siteId: string): Promise<void> {
  // Each of these reads its own row and calls its own outside service, so they go at the same time.
  await Promise.all([
    // Our map's address leaves their Search Console, and Google revokes our access, while we still have the
    // token.
    takeBack(siteId)
      .catch(orElse(undefined, '[purge] taking our map out of their Search Console', siteId))
      .then(() => revokeGsc(siteId))
      .catch(orElse(undefined, '[purge] giving back the Search Console access', siteId)),
    // Logins made through Composio end with the site.
    removeSiteConnections(siteId).catch((e) => console.error('[purge] connections', (e as Error).message)),
    // Also stops Cloudflare billing us for the customer's tracking domain.
    removeDomain(siteId).catch(orElse(undefined, '[purge] removing the tracking domain', siteId)),
  ]);
  // The setup choices, and what AI apps read from the site's own server (kept between restarts).
  const kept = [...Object.values(setupKeys(siteId)), `ai-capture:${siteId}`, foundKey(siteId), `brought:${siteId}`];
  // Every row the site owns goes in one trip, which keeps deleting a website or an account quick.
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

/**
 * Deleting a workspace's last website ends every AI connection to it: the CLI on any computer and every AI
 * app connected through MCP. They were let in for that website, so adding it again means approving them
 * again, and nothing quietly carries on in the background. Returns how many were ended.
 */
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

/** The same in ClickHouse. purge.test.ts reads both databases' tables and fails on one that is missing here. */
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
];

/** The slow part: analytics rows (ClickHouse deletes take a while), then the site row itself. */
export async function purgeAnalytics(siteId: string): Promise<void> {
  for (const table of HOUSE_TABLES) {
    await command(`ALTER TABLE ${table} DELETE WHERE site_id = {site:String}`, { site: siteId });
  }
  await db.run('DELETE FROM sites WHERE id = ? AND deleted_at IS NOT NULL', siteId);
}

/** Tables whose rows name a visitor. purge.test.ts reads the schema and fails on one that is missing here. */
export const PERSON_TABLES = [EVENTS, SIGNALS, CLICKS, ARRIVALS, RECORDINGS, WAITING];

/**
 * A privacy request: everything about one person, and how many visitor ids they had. `who` is a visitor's id,
 * or "user:" and the fingerprint the dashboard links, or "user:" and the app's own id for them.
 */
export async function purgePerson(siteId: string, who: string): Promise<number> {
  const signedIn = who.startsWith('user:');
  const users = signedIn ? await userKeysOf(who.slice(5)) : [];
  const ids = signedIn ? await everyIdOf(siteId, users) : [who];
  const params = { site: siteId, ids, users };
  for (const table of PERSON_TABLES)
    await command(`DELETE FROM ${table} WHERE site_id = {site:String} AND visitor_id IN {ids:Array(String)}`, params);
  if (users.length)
    await command(`DELETE FROM ${EVENTS} WHERE site_id = {site:String} AND user_id IN {users:Array(String)}`, params);
  await command(
    `DELETE FROM ${SET_ASIDE} WHERE site_id = {site:String} AND JSONExtractString(was, 'visitor_id') IN {ids:Array(String)}`,
    params,
  );
  // Last: if a step above fails, the next try finds the same ids again through these.
  await forgetIdentity(siteId, ids, users);
  return ids.length;
}

/** Without cookies somebody has a new id every day, so one person can have hundreds. */
async function everyIdOf(siteId: string, users: string[]): Promise<string[]> {
  if (!users.length) return [];
  const [tied, seen] = await Promise.all([
    db.all<{ id: string }>(
      'SELECT visitor_id AS id FROM identities WHERE site_id = ? AND user_id = ANY(?::text[])',
      siteId,
      users,
    ),
    query<{ id: string }>(
      `SELECT DISTINCT visitor_id AS id FROM ${EVENTS} WHERE site_id = {site:String} AND user_id IN {users:Array(String)}`,
      { site: siteId, users },
    ),
  ]);
  return [...new Set([...tied, ...seen].map((r) => r.id))];
}

/** Finish purges that a restart or a database outage interrupted. */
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
