import { FILE_ADDRESS } from '@ranktape/engine';
import { db, getSite, ownHostnames, type Site } from '../db/app';
import { busy } from '../lib/load';
import { EVENTS, query } from '../db/clickhouse';
import { safeFetch } from './safe-fetch';

const ENDPOINT = process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow';
/** Pages that are private or useless in search. */
const PRIVATE =
  /^\/(admin|dashboard|account|my-account|login|logout|signin|sign-in|signup|sign-up|register|cart|checkout|wp-admin|wp-login|api|app|settings|billing|search|preview|draft)(\/|$)/i;

interface Row {
  site_id: string;
  key: string;
  verified_at: number | null;
  last_submit_at: number | null;
  last_status: string | null;
}

/**
 * The pages already written down for each site, so a page view doesn't write its page again. A fixed table of
 * fingerprints (53 bits of the site and path), not the paths: 16 MB however many sites there are.
 */
const SLOTS = 1 << 21;
const prints = new Float64Array(SLOTS);
let held = 0;

/** Whether this site's page was written down already; remembers it if not. */
export function rememberPage(siteId: string, path: string): boolean {
  const print = Number(BigInt.asUintN(53, BigInt(Bun.hash(siteId + '\u0001' + path)))) || 1;
  let i = (print >>> 0) & (SLOTS - 1);
  for (let at = prints[i]; at !== 0; at = prints[i]) {
    if (at === print) return true;
    i = (i + 1) & (SLOTS - 1);
  }
  if (held >= SLOTS * 0.7) {
    prints.fill(0);
    held = 0;
    i = (print >>> 0) & (SLOTS - 1);
  }
  prints[i] = print;
  held++;
  return false;
}

/** Who wants to know about a page nobody had opened before. */
export const onNewPage: Array<(siteId: string) => void> = [];

/** How full the table is, and its size (for tests and the health of memory). */
export const pageMemory = { held: () => held, slots: SLOTS };

/** Called for every real pageview: remember new public URLs on the site's own domain. */
export async function discover(site: Site, url: URL, status = 0): Promise<void> {
  // What the page's own server answered, when the browser says: a "not found" with our tag on it is no page.
  if (status >= 400) return;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== site.domain) return;
  let path = decodeURIComponent(url.pathname);
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (PRIVATE.test(path) || path.length > 300 || FILE_ADDRESS.test(path)) return;
  if (rememberPage(site.id, path)) return;
  const { changes } = await db.run(
    'INSERT INTO site_urls (site_id, path, first_seen) VALUES (?, ?, ?) ON CONFLICT (site_id, path) DO NOTHING',
    site.id,
    path,
    Date.now(),
  );
  // Nobody had opened it before: the site's map looks again soon (getfound/map.ts).
  if (changes) for (const fn of onNewPage) fn(site.id);
}

async function row(site: Site): Promise<Row | null> {
  return await db.get<Row>('SELECT * FROM indexnow WHERE site_id = ?', site.id);
}

export async function status(site: Site) {
  // Three questions that don't wait for each other: asked together, they cost one trip to the app database,
  // not three.
  const [r, counted, recent] = await Promise.all([
    row(site),
    db.get<{ total: number; pending: number }>(
      'SELECT count(*) AS total, sum(CASE WHEN submitted_at IS NULL THEN 1 ELSE 0 END) AS pending FROM site_urls WHERE site_id = ?',
      site.id,
    ),
    db.all<{ path: string; submitted_at: number | null; first_seen: number }>(
      'SELECT path, submitted_at, first_seen FROM site_urls WHERE site_id = ? ORDER BY first_seen DESC LIMIT 8',
      site.id,
    ),
  ]);
  const counts = counted ?? { total: 0, pending: 0 };
  return {
    key: r?.key ?? null,
    keyFileUrl: r ? `https://${site.domain}/${r.key}.txt` : null,
    verified: Boolean(r?.verified_at),
    verifiedAt: r?.verified_at ?? null,
    lastSubmitAt: r?.last_submit_at ?? null,
    lastStatus: r?.last_status ?? null,
    knownPages: counts.total,
    pending: counts.pending ?? 0,
    recent,
  };
}

/** Create the site's IndexNow key and import the pages we already know about. */
export async function ensureKey(site: Site) {
  // Nearly always the key is there already, so everything is read at once and that is the answer.
  const now = await status(site);
  if (now.key) return now;
  const key = crypto.randomUUID().replace(/-/g, '');
  await db.run('INSERT INTO indexnow (site_id, key) VALUES (?, ?)', site.id, key);
  // Backfill: every public page real visitors opened in the last 90 days.
  const paths = await query<{ path: string }>(
    `SELECT DISTINCT path FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' AND status < 400 AND hostname IN {hosts:Array(String)} AND ts > now() - INTERVAL 90 DAY LIMIT 50000`,
    { site: site.id, hosts: ownHostnames(site) },
  );
  for (const p of paths) await discover(site, new URL(`https://${site.domain}${p.path}`));
  return status(site);
}

/** Check that the key file is live on the customer's site (proves they own it). */
export async function verify(
  site: Site,
  get: (url: string, o: { maxBytes: number }) => Promise<{ status: number; text: string }> = safeFetch,
) {
  const r = await row(site);
  if (!r) throw new Error('Create a key first');
  try {
    const res = await get(`https://${site.domain}/${r.key}.txt`, { maxBytes: 10_000 });
    if (res.status === 200 && res.text.trim() === r.key) {
      await db.run(
        'UPDATE indexnow SET verified_at = ?, last_status = ? WHERE site_id = ?',
        Date.now(),
        'Verified',
        site.id,
      );
      return { ok: true, ...(await status(site)) };
    }
    const msg =
      res.status === 200
        ? 'The file exists but its content does not match the key.'
        : `The file returned status ${res.status}.`;
    return { ok: false, message: msg, ...(await status(site)) };
  } catch (e) {
    return { ok: false, message: `Could not reach ${site.domain}: ${(e as Error).message}`, ...(await status(site)) };
  }
}

/** "I updated my site": submit every known page again. */
export async function resubmitAll(site: Site) {
  await db.run('UPDATE site_urls SET submitted_at = NULL WHERE site_id = ?', site.id);
  return status(site);
}

/** Send pending URLs for one site. Returns how many were accepted. */
export async function submitPending(site: Site, fetcher: typeof fetch = fetch): Promise<number> {
  const r = await row(site);
  if (!r?.verified_at) return 0;
  const pending = await db.all<{ path: string }>(
    'SELECT path FROM site_urls WHERE site_id = ? AND submitted_at IS NULL ORDER BY first_seen LIMIT 10000',
    site.id,
  );
  if (!pending.length) return 0;
  const res = await fetcher(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: site.domain,
      key: r.key,
      keyLocation: `https://${site.domain}/${r.key}.txt`,
      urlList: pending.map((p) => `https://${site.domain}${p.path}`),
    }),
  });
  const now = Date.now();
  const messages: Record<number, string> = {
    200: 'Submitted',
    202: 'Submitted (key being checked)',
    400: 'Rejected: bad request',
    403: 'Rejected: key file not found or wrong',
    422: 'Rejected: URLs do not belong to this site',
    429: 'Too many requests, will retry later',
  };
  await db.run(
    'UPDATE indexnow SET last_submit_at = ?, last_status = ? WHERE site_id = ?',
    now,
    messages[res.status] ?? `Error ${res.status}`,
    site.id,
  );
  if (res.status === 200 || res.status === 202) {
    await db.run(
      'UPDATE site_urls SET submitted_at = ? WHERE site_id = ? AND path = ANY(?::text[])',
      now,
      site.id,
      pending.map((p) => p.path),
    );
    return pending.length;
  }
  if (res.status === 403) await db.run('UPDATE indexnow SET verified_at = NULL WHERE site_id = ?', site.id);
  return 0;
}

/** The verified sites with new pages waiting: one question, not one per site every minute. */
export async function sitesWithPending(): Promise<string[]> {
  const rows = await db.all<{ site_id: string }>(
    'SELECT i.site_id FROM indexnow i WHERE i.verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM site_urls u WHERE u.site_id = i.site_id AND u.submitted_at IS NULL)',
  );
  return rows.map((r) => r.site_id);
}

/**
 * Background loop: every minute, submit new pages for the verified sites that have some. Never two passes at
 * once.
 */
export function startIndexNowLoop(): () => void {
  let going = false;
  const timer = setInterval(async () => {
    if (going || busy()) return;
    going = true;
    try {
      for (const id of await sitesWithPending()) {
        const site = getSite(id);
        if (!site) continue;
        try {
          const n = await submitPending(site);
          if (n) console.log(`[indexnow] ${site.domain}: submitted ${n} URL(s)`);
        } catch (e) {
          console.error(`[indexnow] ${site.domain}:`, (e as Error).message);
        }
      }
    } catch (e) {
      console.error('[indexnow] loop:', (e as Error).message);
    } finally {
      going = false;
    }
  }, 60_000);
  return () => clearInterval(timer);
}
