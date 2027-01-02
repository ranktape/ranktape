import { db, type Site } from '../db/app';
import { randomId } from '../lib/crypto';
import { publish } from '../live/live';
import { noteDeploy } from './store';
import { watchSoon } from './guard';

const DEDUPE_MS = 30 * 60_000;
const NEEDED = 2;
const MAX_PATHS = 300;

export interface Deploy {
  id: string;
  site_id: string;
  source: 'tracker' | 'cli' | 'agent' | 'vercel' | 'github';
  sha: string;
  message: string;
  url: string;
  page: string;
  /**
   * the pages the release changed, as their paths (said when it was recorded; the tracker's own find is
   * `page`). Always there when read from the table; optional so a release made by hand elsewhere needs none.
   */
  pages?: string[];
  at: number;
}

const MAX_RELEASE_PAGES = 20;

/**
 * A page as the tracker and the bot log keep it: the path only, decoded, without a trailing slash ('' if not
 * a page).
 */
export function pagePath(raw: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  let p: string;
  try {
    const u = new URL(text, 'https://page.invalid');
    try {
      p = decodeURIComponent(u.pathname);
    } catch {
      p = u.pathname;
    }
  } catch {
    return '';
  }
  p = p.slice(0, 500);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

const readPages = (raw: unknown): string[] => {
  try {
    const v = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch (e) {
    console.error('[deploys] pages that are not a list', (e as Error).message);
    return [];
  }
};

/** Others who want to know that a site went live (they can't be imported here: they read deploys themselves). */
const afterDeploy: Array<(siteId: string, row?: Deploy) => void> = [];
export const onDeploy = (fn: (siteId: string, row?: Deploy) => void): void => void afterDeploy.push(fn);

export async function listDeploys(siteId: string, limit = 30): Promise<Deploy[]> {
  const rows = await db.all<Omit<Deploy, 'pages'> & { pages: string }>(
    'SELECT id, site_id, source, sha, message, url, page, pages, at FROM deploys WHERE site_id = ? ORDER BY at DESC, seq DESC LIMIT ?',
    siteId,
    limit,
  );
  return rows.map((r) => ({ ...r, pages: readPages(r.pages) }));
}

type NewDeploy = {
  source: Deploy['source'];
  sha?: string;
  message?: string;
  url?: string;
  page?: string;
  pages?: string[];
};

export interface ReleaseMark {
  id: string;
  at: number;
  source: Deploy['source'];
  message: string;
}
/**
 * What went live in these dates, oldest first: the marks on the dashboard's chart. The newest 200, however
 * often a day they ship.
 */
export async function deploysBetween(siteId: string, from: number, to: number): Promise<ReleaseMark[]> {
  const rows = await db.all<ReleaseMark & { page: string }>(
    'SELECT id, at, source, message, page FROM deploys WHERE site_id = ? AND at >= ? AND at < ? ORDER BY at DESC, seq DESC LIMIT 200',
    siteId,
    from,
    to,
  );
  return rows.reverse().map((r) => ({
    id: r.id,
    at: Number(r.at),
    source: r.source,
    message: (r.message || (r.source === 'tracker' && r.page ? `A new version of ${r.page}` : 'A new version'))
      .split('\n')[0]!
      .slice(0, 140),
  }));
}

function rowOf(siteId: string, d: NewDeploy, at: number): Deploy {
  const pages = [...new Set((d.pages ?? []).map(pagePath).filter(Boolean))].slice(0, MAX_RELEASE_PAGES);
  return {
    id: randomId(14),
    site_id: siteId,
    source: d.source,
    sha: (d.sha ?? '').slice(0, 64),
    message: (d.message ?? '').slice(0, 300),
    url: (d.url ?? '').slice(0, 500),
    page: (d.page ?? '').slice(0, 300),
    pages,
    at,
  };
}

/**
 * What follows a new release: open dashboards hear of it, its pages are looked at soon, and the agent's run
 * notes it.
 */
async function announce(row: Deploy): Promise<void> {
  publish(row.site_id, 'grow', { type: 'deploy', deploy: row });
  // A new version is the moment pages go missing: look at the ones people visit in a couple of minutes.
  watchSoon(row.site_id);
  for (const fn of afterDeploy) fn(row.site_id, row);
  await noteDeploy(
    row.site_id,
    row.message ||
      (row.source === 'tracker'
        ? `Noticed a new version of ${row.page || 'your site'}`
        : `Went live${row.sha ? ` (${row.sha})` : ''}`),
    row.at,
  );
}

export async function recordDeploy(siteId: string, d: NewDeploy, now = Date.now()): Promise<Deploy> {
  const row = rowOf(siteId, d, now);
  await db.run(
    'INSERT INTO deploys (id, site_id, source, sha, message, url, page, pages, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    row.id,
    siteId,
    row.source,
    row.sha,
    row.message,
    row.url,
    row.page,
    JSON.stringify(row.pages),
    now,
  );
  await announce(row);
  return row;
}

/**
 * Postgres' answer when a unique key is already taken: here, the same release arriving twice at the same
 * moment.
 */
const taken = (e: unknown): boolean => (e as { code?: string })?.code === '23505';

/**
 * A release a platform told us about (a Vercel deployment), recorded once however often it is told. `ref` is
 * the platform's own id for it: the same id twice is one release (a webhook sent again, a webhook and the
 * daily read). A redeploy of the commit that is already live is not a new release. When the tracker noticed
 * the new version first (within half an hour), that release becomes this one, with its commit, instead of a
 * second release for one change. `at` is when the platform says it went live; one recorded more than an hour
 * late (the daily read) is written down without the "just went live" follow-ups. Returns null when nothing
 * new was recorded.
 */
export async function recordDeployOnce(
  siteId: string,
  d: NewDeploy & { ref: string },
  at: number,
  now = Date.now(),
): Promise<Deploy | null> {
  const ref = d.ref.slice(0, 200);
  if (!ref) throw new Error('A release from a platform needs its id.');
  if (await db.get('SELECT 1 AS one FROM deploys WHERE site_id = ? AND ref = ?', siteId, ref)) return null;
  const row = rowOf(siteId, d, Math.min(at, now));
  if (row.sha) {
    const before = await db.get<{ sha: string }>(
      'SELECT sha FROM deploys WHERE site_id = ? AND source = ? AND at <= ? ORDER BY at DESC, seq DESC LIMIT 1',
      siteId,
      row.source,
      row.at,
    );
    if (before?.sha === row.sha) return null;
    // Vercel tells GitHub about its releases, so an owner with both connected hears of one release twice.
    const told = await db.get(
      "SELECT 1 AS one FROM deploys WHERE site_id = ? AND sha = ? AND source <> ? AND ref <> '' AND at BETWEEN ? AND ? LIMIT 1",
      siteId,
      row.sha,
      row.source,
      row.at - DEDUPE_MS,
      row.at + DEDUPE_MS,
    );
    if (told) return null;
  }
  try {
    const noticed = await db.get<Omit<Deploy, 'pages'> & { pages: string }>(
      `SELECT id, site_id, source, sha, message, url, page, pages, at FROM deploys WHERE site_id = ? AND source = 'tracker' AND ref = '' AND at BETWEEN ? AND ? ORDER BY at DESC, seq DESC LIMIT 1`,
      siteId,
      row.at - DEDUPE_MS,
      row.at + DEDUPE_MS,
    );
    if (noticed) {
      const done = await db.run(
        `UPDATE deploys SET source = ?, sha = ?, message = ?, url = ?, ref = ?, at = ? WHERE id = ? AND ref = ''`,
        row.source,
        row.sha,
        row.message,
        row.url,
        ref,
        row.at,
        noticed.id,
      );
      if (done.changes === 1) {
        // Its follow-ups already ran when the tracker noticed it: open dashboards only hear what it is now.
        const merged: Deploy = { ...row, id: noticed.id, page: noticed.page, pages: readPages(noticed.pages) };
        publish(siteId, 'grow', { type: 'deploy', deploy: merged });
        return merged;
      }
    }
    const made = await db.run(
      `INSERT INTO deploys (id, site_id, source, sha, message, url, page, pages, at, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, ref) WHERE ref <> '' DO NOTHING`,
      row.id,
      siteId,
      row.source,
      row.sha,
      row.message,
      row.url,
      row.page,
      JSON.stringify(row.pages),
      row.at,
      ref,
    );
    if (made.changes !== 1) return null;
  } catch (e) {
    if (taken(e)) return null;
    throw e;
  }
  if (now - row.at < 3_600_000) await announce(row);
  else publish(siteId, 'grow', { type: 'deploy', deploy: row });
  return row;
}

interface Candidates {
  known: Set<string>;
  waiting: Map<string, Set<string>>;
}

const memory = new Map<string, Candidates>();

async function pathState(siteId: string, path: string): Promise<Candidates | null> {
  const key = `${siteId}:${path}`;
  const had = memory.get(key);
  if (had) return had;
  if (memory.size > 50_000) memory.clear();
  const rows = await db.all<{ print: string }>(
    'SELECT print FROM site_prints WHERE site_id = ? AND path = ?',
    siteId,
    path,
  );
  if (!rows.length) {
    const count =
      (await db.get<{ n: number }>('SELECT count(DISTINCT path) AS n FROM site_prints WHERE site_id = ?', siteId))?.n ??
      0;
    if (count >= MAX_PATHS) return null;
  }
  const state: Candidates = { known: new Set(rows.map((r) => r.print)), waiting: new Map() };
  memory.set(key, state);
  return state;
}

/**
 * Called for every pageview that carries a fingerprint. Cheap for the usual case: the fingerprint is already
 * known.
 */
export async function notePrint(
  site: Pick<Site, 'id'>,
  path: string,
  print: string,
  visitor: string,
  now = Date.now(),
): Promise<void> {
  if (!print) return;
  const state = await pathState(site.id, path);
  if (!state || state.known.has(print)) return;
  // The first fingerprint we ever see for a page is just how things are today.
  if (!state.known.size) {
    state.known.add(print);
    await db.run(
      'INSERT INTO site_prints (site_id, path, print, first_seen) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, path, print) DO NOTHING',
      site.id,
      path,
      print,
      now,
    );
    return;
  }
  const seenBy = state.waiting.get(print) ?? new Set<string>();
  seenBy.add(visitor);
  state.waiting.set(print, seenBy);
  if (seenBy.size < NEEDED) return;
  state.waiting.delete(print);
  state.known.add(print);
  await db.run(
    'INSERT INTO site_prints (site_id, path, print, first_seen) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, path, print) DO NOTHING',
    site.id,
    path,
    print,
    now,
  );
  const recent = await db.get<{ at: number }>(
    'SELECT at FROM deploys WHERE site_id = ? ORDER BY at DESC LIMIT 1',
    site.id,
  );
  if (recent && now - recent.at < DEDUPE_MS) return;
  await recordDeploy(site.id, { source: 'tracker', page: path }, now);
}
