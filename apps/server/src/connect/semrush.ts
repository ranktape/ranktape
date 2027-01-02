import { Hono } from 'hono';
import { OPENED_PAGE } from '../analytics/counted';
import { NET_REVENUE, SALE } from '../analytics/money';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { eachAtOnce } from '../lib/each';
import { db, getSite, kvGet, kvSet, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { orElse } from '../lib/fellback';
import { HttpError, readJson } from '../lib/http';
import { busy } from '../lib/load';
import {
  deleteIntegration,
  integrationFor,
  integrationHidden,
  saveIntegration,
  setIntegrationStatus,
  type Integration,
} from '../revenue/integrations';

const API = 'https://api.semrush.com/apis/v4/domain-analytics/v1/organic-search/keywords/monthly';
let api = API;
/** Tests point the API at a stand-in Semrush. */
export function setSemrushApi(next: string | null): void {
  api = next ?? API;
}

/** How many searches a month's read brings back: the owner picks, and pays 10 units for each. */
const SEMRUSH_SIZES = [100, 500, 1000] as const;
const EVERY_MS = 30 * 86_400_000;
const FIELDS = 'keyword,position,position_previous,volume,url,traffic,keyword_difficulty,intents';

interface SemrushKeyword {
  keyword: string;
  position: number;
  previous: number | null;
  volume: number;
  url: string;
  traffic: number;
  difficulty: number | null;
  intents: string[];
}
interface Snapshot {
  month: string;
  read_at: number;
  total: number;
  rows: SemrushKeyword[];
}
export interface SemrushLink {
  country: string;
  device: 'DESKTOP' | 'MOBILE';
  size: number;
  connected_at: number;
  read_at: number | null;
  month: string | null;
  total: number | null;
  status: Integration['status'];
  error: string | null;
}

const snapKey = (siteId: string) => `semrush:${siteId}`;

/** One call to Semrush. Its refusals, in the owner's words. */
async function ask<T>(key: string, path: string, params: Record<string, string | number>): Promise<T> {
  const url = `${api}${path}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { Authorization: `Apikey ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new HttpError(502, `Semrush didn't answer (${(e as Error).message}). Try again in a minute.`);
  }
  const text = await r.text();
  let body: { error?: { message?: string } } & Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {}
  const said = body.error?.message ? `: ${String(body.error.message).slice(0, 160)}` : '';
  if (r.status === 401)
    throw new HttpError(400, `Semrush didn't accept this key${said}. Use a v4 key from Semrush → profile → API Keys.`);
  if (r.status === 403)
    throw new HttpError(
      400,
      `Semrush refused${said}. The key needs Domain Analytics, and the account needs API units (Semrush → Subscription info → API units).`,
    );
  if (r.status === 400)
    throw new HttpError(
      400,
      `Semrush couldn't use this${said}. Check the country: Semrush has no ${String(params.device_type).toLowerCase()} data for every country.`,
    );
  if (r.status === 429) throw new HttpError(503, 'Semrush asked us to slow down. Try again in a minute.');
  if (!r.ok) throw new HttpError(502, `Semrush said ${r.status}${said}`);
  return body as T;
}

const base = (site: Site, c: { country: string; device: string }) => ({
  url: site.domain,
  scope: 'ROOT_DOMAIN',
  country: c.country.toUpperCase(),
  device_type: c.device,
  position_type: 'ORGANIC',
});

/** Reads this month's searches, if a month has passed since the last read (or `now` is asked for). */
async function readSemrush(site: Site, force = false, now = Date.now()): Promise<Snapshot | null> {
  const i = await integrationFor(site.id, 'semrush');
  if (!i) return null;
  const c = i.config as { country: string; device: string; size: number };
  const was = await kvGet<Snapshot>(snapKey(site.id));
  if (!force && was && now - was.read_at < EVERY_MS) return was;
  const key = await integrationHidden(i.id, 'keyEnc');
  if (!key) throw new HttpError(409, 'The Semrush key is missing. Disconnect and connect again.');
  try {
    const total = await ask<{ data?: { total?: number } }>(key, '/total', base(site, c));
    const list = await ask<{
      meta?: { month?: string };
      data?: Array<Record<string, unknown>>;
    }>(key, '', {
      ...base(site, c),
      limit: c.size,
      order_by: 'traffic_percent',
      direction: 'DESC',
      fields: FIELDS,
    });
    const snap: Snapshot = {
      month: String(list.meta?.month ?? ''),
      read_at: now,
      total: Number(total.data?.total ?? 0),
      rows: (list.data ?? []).map(keywordFrom).filter((k): k is SemrushKeyword => k !== null),
    };
    await kvSet(snapKey(site.id), snap);
    await saveIntegration(site.id, 'semrush', {
      config: { read_at: now, month: snap.month, total: snap.total },
    });
    await setIntegrationStatus(i.id, 'ok');
    return snap;
  } catch (e) {
    // A refused key stays refused until the owner acts: say so on the card. Slow or busy Semrush: next time.
    if (e instanceof HttpError && e.status === 400) await setIntegrationStatus(i.id, 'error', e.message);
    throw e;
  }
}

/** One line of Semrush's answer, or nothing when it isn't one. */
export function keywordFrom(r: Record<string, unknown>): SemrushKeyword | null {
  const keyword = typeof r.keyword === 'string' ? r.keyword.slice(0, 200) : '';
  const position = Number(r.position);
  if (!keyword || !Number.isFinite(position)) return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    keyword,
    position,
    previous: r.position_previous === undefined || r.position_previous === null ? null : n(r.position_previous),
    volume: n(r.volume),
    url: typeof r.url === 'string' ? r.url.slice(0, 500) : '',
    traffic: n(r.traffic),
    difficulty: r.keyword_difficulty === undefined || r.keyword_difficulty === null ? null : n(r.keyword_difficulty),
    intents: Array.isArray(r.intents) ? r.intents.filter((x): x is string => typeof x === 'string').slice(0, 4) : [],
  };
}

/** The path we keep for an address: no host, no ending slash (but "/" stays "/"). */
export function pathOf(url: string): string | null {
  try {
    const p = new URL(url).pathname;
    return p.length > 1 ? p.replace(/\/+$/, '') : '/';
  } catch {
    return null;
  }
}

export interface SemrushPage {
  path: string;
  keywords: Array<Pick<SemrushKeyword, 'keyword' | 'position' | 'previous' | 'volume'>>;
  /** Semrush's estimate of the visits a month its searches bring this page */
  estimate: number;
  visits: number;
  buyers: number;
  revenue: number;
}

/** Semrush's searches, by the page that ranks, next to what Google's visitors did there in the last 30 days. */
export async function semrushPages(site: Site, snap: Snapshot): Promise<SemrushPage[]> {
  const pages = new Map<string, SemrushPage>();
  for (const k of snap.rows) {
    const path = pathOf(k.url);
    if (!path) continue;
    const p = pages.get(path) ?? {
      path,
      keywords: [],
      estimate: 0,
      visits: 0,
      buyers: 0,
      revenue: 0,
    };
    p.keywords.push({
      keyword: k.keyword,
      position: k.position,
      previous: k.previous,
      volume: k.volume,
    });
    p.estimate += k.traffic;
    pages.set(path, p);
  }
  const top = [...pages.values()].sort((a, b) => b.estimate - a.estimate || (a.path < b.path ? -1 : 1)).slice(0, 50);
  if (!top.length) return [];
  // Our paths may end with a slash or not: both are asked for, and counted under one.
  const asked = top.flatMap((p) => (p.path === '/' ? ['/'] : [p.path, `${p.path}/`]));
  const rows = await query<{
    entry_path: string;
    visits: number;
    buyers: number;
    money: number;
  }>(
    `SELECT entry_path, uniqIf(session_id, ${OPENED_PAGE}) AS visits, uniqIf(session_id, ${SALE}) AS buyers, ${NET_REVENUE} AS money
     FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts >= now() - INTERVAL 30 DAY AND channel = 'organic_search' AND entry_path IN {paths:Array(String)}
     GROUP BY entry_path`,
    { site: site.id, paths: asked },
  ).catch(orElse([], '[semrush] the visits to the pages Semrush names', site.domain));
  const byPath = new Map(top.map((p) => [p.path, p]));
  for (const r of rows) {
    const p = byPath.get(r.entry_path.length > 1 ? r.entry_path.replace(/\/+$/, '') : '/');
    if (!p) continue;
    p.visits += Number(r.visits);
    p.buyers += Number(r.buyers);
    p.revenue += Number(r.money);
  }
  for (const p of top)
    p.keywords = p.keywords.sort((a, b) => a.position - b.position || b.volume - a.volume).slice(0, 5);
  return top;
}

function linkFrom(i: Integration): SemrushLink {
  const c = i.config as Record<string, unknown>;
  return {
    country: String(c.country ?? ''),
    device: c.device === 'MOBILE' ? 'MOBILE' : 'DESKTOP',
    size: Number(c.size) || 100,
    connected_at: Number(c.connected_at) || 0,
    read_at: Number(c.read_at) || null,
    month: typeof c.month === 'string' && c.month ? c.month : null,
    total: c.total === undefined ? null : Number(c.total),
    status: i.status,
    error: i.last_error ?? null,
  };
}

async function linkSemrush(
  site: Site,
  input: { key?: unknown; country?: unknown; device?: unknown; size?: unknown },
): Promise<SemrushLink> {
  const key = String(input.key ?? '').trim();
  if (!/^\S{16,200}$/.test(key))
    throw new HttpError(400, 'Paste the whole Semrush API key (v4), from Semrush → profile → API Keys.');
  let country = String(input.country ?? '')
    .trim()
    .toLowerCase();
  if (country === 'uk') country = 'gb';
  if (!/^[a-z]{2}$/.test(country)) throw new HttpError(400, 'Choose the country whose Google you care about most.');
  const device = input.device === 'MOBILE' ? 'MOBILE' : 'DESKTOP';
  const size = SEMRUSH_SIZES.find((s) => s === Number(input.size)) ?? 100;
  if (await integrationFor(site.id, 'semrush'))
    throw new HttpError(409, 'Semrush is already connected. Disconnect it first to change it.');
  const i = await saveIntegration(site.id, 'semrush', {
    config: { via: 'own', country, device, size, connected_at: Date.now() },
    hidden: { keyEnc: key },
  });
  try {
    await readSemrush(site, true);
  } catch (e) {
    // A key that can't read keeps nothing: the owner sees why and tries again.
    await deleteIntegration(site.id, i.id);
    await db.run('DELETE FROM kv WHERE k = ?', snapKey(site.id));
    throw e;
  }
  return linkFrom((await integrationFor(site.id, 'semrush'))!);
}

async function unlinkSemrush(site: Site): Promise<void> {
  const i = await integrationFor(site.id, 'semrush');
  if (i) await deleteIntegration(site.id, i.id);
  await db.run('DELETE FROM kv WHERE k = ?', snapKey(site.id));
}

/** Sites whose month has run out, read a few at a time, once an hour at most. */
let looping = false;
export async function readDueSemrush(now = Date.now()): Promise<number> {
  if (looping) return 0;
  looping = true;
  let n = 0;
  try {
    const rows = await db.all<{ site_id: string; config: string }>(
      "SELECT site_id, config FROM integrations WHERE provider = 'semrush' AND status <> 'error'",
    );
    const due = rows
      .filter((r) => {
        try {
          return now - (Number((JSON.parse(r.config) as { read_at?: unknown }).read_at) || 0) >= EVERY_MS;
        } catch (e) {
          console.error('[semrush] a connection with unreadable settings', r.site_id, (e as Error).message);
          return false;
        }
      })
      .map((r) => getSite(r.site_id))
      .filter((s): s is Site => Boolean(s));
    await eachAtOnce(
      due,
      2,
      async (site) => {
        await readSemrush(site, false, now);
        n++;
      },
      'semrush read',
    );
  } finally {
    looping = false;
  }
  return n;
}

export function startSemrushLoop(): () => void {
  const run = () => void readDueSemrush().catch((e) => console.error('[semrush] loop', (e as Error).message));
  const t = setInterval(() => busy() || run(), 3_600_000);
  const first = setTimeout(run, 90_000);
  return () => {
    clearInterval(t);
    clearTimeout(first);
  };
}

export const semrushRoutes = new Hono<AppEnv>();
semrushRoutes.get('/:site/semrush', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const i = await integrationFor(site.id, 'semrush');
  if (!i) return c.json({ link: null, pages: [] });
  const snap = await kvGet<Snapshot>(snapKey(site.id));
  return c.json({
    link: linkFrom(i),
    pages: snap ? await semrushPages(site, snap) : [],
  });
});
semrushRoutes.post('/:site/semrush', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  return c.json({
    link: await linkSemrush(site, (await readJson(c)) as Record<string, unknown>),
  });
});
semrushRoutes.delete('/:site/semrush', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  await unlinkSemrush(site);
  return c.json({ ok: true });
});
