import { isIP } from 'node:net';
import { detectBot, readerPattern } from '@ranktape/shared';
import { config } from '../config';
import { db, getSite } from '../db/app';
import { cleanPath, isReader, noticeCheck, recordRead } from '../ingest/bots';
import { hmac } from '../lib/crypto';
import { RateLimiter } from '../lib/ratelimit';
import { integrationFor, saveIntegration } from '../revenue/integrations';
import { ask, linkOf, signatureOk, type VercelLink } from './client';

/**
 * AI reads straight from Vercel's own logs, with nothing added to the site. On Vercel Pro our connection
 * makes one log drain for the site's project that sends only robots' lines (a filter on the user agent, so
 * the owner's drain bill stays near nothing), and each one becomes a read like the ones a site's own server
 * reports, with its real status code.
 */

const DAY = 86_400_000;

export interface DrainState {
  state: 'on' | 'pro' | 'failed';
  id?: string;
  project?: string;
  at: number;
  why?: string;
}

/** Each connection's own drain secret, worked out from this server's secret: never stored, never shown. */
export const drainSecret = (integrationId: string): string => hmac(config.appSecret, `vercel-drain:${integrationId}`);
const drainUrl = (integrationId: string): string => `${config.appUrl}/api/vercel/drain/${integrationId}`;

/**
 * Only production requests from the AI and search readers RankTape knows, plus "Test it" (OData, as Vercel's
 * log drain reference writes it; the pattern is RE2, which has no lookarounds and none are used).
 */
const drainFilter = (): string =>
  `deployment/environment eq 'production' and matchesPattern(log/userAgent, '${`${readerPattern()}|RankTape-Check`.replace(/'/g, "''")}')`;

const making = new Map<string, Promise<DrainState | null>>();

/**
 * The site's drain, made once its project is linked. Already on for this project: nothing to do. A new
 * project: the old drain goes, a new one comes. One at a time per site, so two quick presses never make two
 * drains.
 */
export function ensureDrain(siteId: string, now = Date.now()): Promise<DrainState | null> {
  const busy = making.get(siteId);
  if (busy) return busy;
  const p = makeDrain(siteId, now).finally(() => making.delete(siteId));
  making.set(siteId, p);
  return p;
}

async function makeDrain(siteId: string, now: number): Promise<DrainState | null> {
  const i = await integrationFor(siteId, 'vercel');
  const project = i?.config.property as string | null | undefined;
  if (!i || i.config.via !== 'vercel' || !project) return null;
  const was = i.config.drain as DrainState | undefined;
  if (was?.state === 'on' && was.project === project) return was;
  const link = await linkOf(i);
  if (!link) return null;
  if (was?.id) await dropDrain(link, was.id, siteId);
  const r = await ask<{ id?: unknown; error?: { code?: unknown; message?: unknown } }>(
    link,
    '/v1/drains',
    {},
    {
      method: 'POST',
      body: {
        name: 'RankTape: AI reads',
        projects: 'some',
        projectIds: [project],
        schemas: { log: { version: 'v1' } },
        delivery: {
          type: 'http',
          endpoint: drainUrl(i.id),
          encoding: 'ndjson',
          compression: 'none',
          headers: {},
          secret: drainSecret(i.id),
        },
        filter: { version: 'v2', filter: { type: 'odata', text: drainFilter() } },
      },
    },
  );
  const why = [r.body.error?.code, r.body.error?.message]
    .filter((x) => typeof x === 'string' && x)
    .join(': ')
    .slice(0, 200);
  let next: DrainState;
  if (r.status < 300 && typeof r.body.id === 'string') next = { state: 'on', id: r.body.id, project, at: now };
  else if (r.status === 402 || r.status === 403) next = { state: 'pro', at: now, why };
  else next = { state: 'failed', at: now, why: `${r.status}${why ? ` ${why}` : ''}` };
  if (next.state !== 'on') console.error('[vercel] no drain for', siteId, r.status, why);
  await saveIntegration(siteId, 'vercel', { config: { drain: next } });
  return next;
}

async function dropDrain(link: VercelLink, id: string, siteId: string): Promise<void> {
  try {
    const r = await ask(link, `/v1/drains/${encodeURIComponent(id)}`, {}, { method: 'DELETE' });
    if (r.status >= 300 && r.status !== 404) console.error('[vercel] a drain was not removed', siteId, r.status);
  } catch (e) {
    console.error('[vercel] a drain was not removed', siteId, (e as Error).message);
  }
}

/** Disconnecting removes the drain at Vercel too, so nothing keeps sending (and billing) for a site that left. */
export async function removeDrain(siteId: string): Promise<void> {
  const i = await integrationFor(siteId, 'vercel');
  const was = i?.config.drain as DrainState | undefined;
  if (!i || !was?.id) return;
  const link = await linkOf(i);
  if (link) await dropDrain(link, was.id, siteId);
}

/** A drain that couldn't be made is asked for again after a week. */
export const drainDue = (d: DrainState | undefined, now = Date.now()): boolean =>
  !d || (d.state !== 'on' && now - d.at > 7 * DAY);

// what Vercel sends

/** One request's lines share its id: a read is counted once, however many lines (and deliveries) it comes in. */
const seen = new Map<string, number>();
const SEEN_MS = 30 * 60_000;
const SEEN_MOST = 300_000;

function firstTime(key: string, now: number): boolean {
  const at = seen.get(key);
  if (at !== undefined && now - at < SEEN_MS) return false;
  seen.set(key, now);
  if (seen.size > SEEN_MOST) {
    // Oldest first, in the order they were added.
    for (const [k, t] of seen) {
      if (seen.size <= SEEN_MOST * 0.9 && now - t < SEEN_MS) break;
      seen.delete(k);
    }
  }
  return true;
}

/**
 * Deliveries per connection: Vercel batches up to 1 MB, and only robots' lines come, so this only stops
 * floods.
 */
const gate = new RateLimiter(600, 20);
export const DRAIN_MAX_BYTES = 1_100_000;
const MAX_LINES = 5_000;

const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A delivery is a JSON array, or one object per line (NDJSON). Null when it is neither. */
function linesOf(raw: string): Array<Record<string, unknown>> | null {
  const t = raw.trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    try {
      const a = JSON.parse(t) as unknown;
      return Array.isArray(a)
        ? a.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        : null;
    } catch {
      return null;
    }
  }
  const out: Array<Record<string, unknown>> = [];
  for (const line of t.split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (o && typeof o === 'object' && !Array.isArray(o)) out.push(o as Record<string, unknown>);
    } catch {
      return null;
    }
  }
  return out;
}

type DrainResult = { status: 200 | 400 | 403 | 404 | 410 | 429; saved: number; note: string };

/**
 * One delivery from the site's drain. Its signature (HMAC-SHA1 with this connection's drain secret) is
 * checked before anything is read, the database included. Each production line from a known AI or search
 * reader, for the linked project, becomes a read: checked against the addresses its company publishes like
 * every other read, so a robot at an address that isn't on its company's list is never counted as that
 * company.
 */
export async function handleDrain(
  id: string,
  raw: string,
  signature: string | undefined | null,
  now = Date.now(),
): Promise<DrainResult> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return { status: 404, saved: 0, note: 'unknown drain' };
  if (!signatureOk(raw, signature, drainSecret(id))) return { status: 403, saved: 0, note: 'bad signature' };
  // Signed with this id's secret, so it was ours. Disconnected since, or the site is gone: Vercel pauses a
  // drain that keeps failing, which is what should happen.
  const row = await db.get<{ site_id: string; provider: string }>(
    'SELECT site_id, provider FROM integrations WHERE id = ?',
    id,
  );
  const link =
    row?.provider === 'vercel'
      ? await db.get<{ project_id: string }>('SELECT project_id FROM vercel_links WHERE site_id = ?', row.site_id)
      : undefined;
  const site = row && link ? getSite(row.site_id) : undefined;
  if (!row || !link || !site) return { status: 410, saved: 0, note: 'not connected' };
  if (!gate.take(id, 1, now)) return { status: 429, saved: 0, note: 'slow down' };
  const lines = linesOf(raw);
  if (!lines) return { status: 400, saved: 0, note: 'not JSON' };
  let saved = 0;
  for (const l of lines.slice(0, MAX_LINES)) {
    const p = (l.proxy && typeof l.proxy === 'object' ? l.proxy : null) as Record<string, unknown> | null;
    if (!p) continue;
    if (str(l.environment) && str(l.environment) !== 'production') continue;
    if (str(l.projectId) && str(l.projectId) !== link.project_id) continue;
    const ua = Array.isArray(p.userAgent) ? str(p.userAgent[0]) : str(p.userAgent);
    if (!ua) continue;
    if (await noticeCheck(site, ua, now)) continue;
    const bot = detectBot(ua);
    if (!isReader(bot)) continue;
    const code = Number(p.statusCode);
    // -1: Vercel refreshing a page in the background, not anyone reading it.
    if (code === -1) continue;
    const key = `${row.site_id}|${str(l.requestId, 120) || str(p.vercelId, 120) || str(l.id, 120)}`;
    if (key.endsWith('|') || !firstTime(key, now)) continue;
    let path: string;
    try {
      path = cleanPath(new URL(str(p.path, 2000) || '/', 'https://x'));
    } catch {
      continue;
    }
    const ip = str(p.clientIp, 64);
    const ts = Number(p.timestamp);
    const at = ts > now - DAY && ts <= now ? ts : now;
    const read = await recordRead(
      {
        site,
        path,
        ip: isIP(ip) ? ip : '',
        via: 'vercel',
        status: Number.isInteger(code) && code >= 100 && code < 600 ? code : undefined,
      },
      bot,
      at,
    );
    if (read) saved++;
  }
  return { status: 200, saved, note: `${lines.length} line(s)` };
}
