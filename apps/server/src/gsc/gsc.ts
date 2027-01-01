import { pool } from '@ranktape/engine';
import { db, getSite, ownHostnames, type Site } from '../db/app';
import {
  EVENTS,
  GSC,
  GSC_AI,
  GSC_AI_PLACES,
  GSC_READS,
  chTime,
  command,
  insertRows,
  query,
  type GscAiRow,
  type GscReadRow,
  type GscRow,
} from '../db/clickhouse';
import { googleRefresh, serviceAccountEmail, serviceAccountToken, type GoogleTokens } from '../lib/google';
import { dayCount, localDateKey, type Period } from '../api/period';
import {
  deleteIntegration,
  integrationFor,
  integrationSecret,
  saveIntegration,
  setIntegrationStatus,
  type Integration,
} from '../revenue/integrations';
import { asker, type Ask } from '../connect/composio';
import { busy } from '../lib/load';
import { NET_REVENUE } from '../analytics/money';
import { whoStays, type Stay } from '../revenue/stay';
import { orElse } from '../lib/fellback';
import { AT_ONCE, OTHER, again, afterFailure, isNo, onlyBusy, patient, restingAfterNo } from './patience';
import {
  FINAL_READ,
  LA,
  addDays,
  addUpSpellings,
  daysFrom,
  finalRule,
  likelyEnd,
  readStamp,
  revisedDays,
  type DayRead,
  type Likely,
} from './fresh';

const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
export const GSC_WRITE_SCOPE = 'https://www.googleapis.com/auth/webmasters';
export const VERIFY_SCOPE = 'https://www.googleapis.com/auth/siteverification.verify_only';
export const GA_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
export const ONE_YES = [GSC_WRITE_SCOPE, VERIFY_SCOPE, GA_SCOPE];
const API = 'https://www.googleapis.com/webmasters/v3';
const DAY = 86_400_000;
type Fetcher = typeof fetch;

const tokenCache = new Map<string, { token: string; exp: number }>();

export function cacheAccessToken(integrationId: string, token: string, expiresIn: number): void {
  tokenCache.set(integrationId, { token, exp: Date.now() + expiresIn * 1000 });
}

async function accessToken(i: Integration, fetcher: Fetcher): Promise<string> {
  if (i.config.via === 'service') return serviceAccountToken(GSC_SCOPE, fetcher);
  const hit = tokenCache.get(i.id);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const refresh = await integrationSecret(i.id);
  if (!refresh) throw new Error(`${i.provider === 'ga4' ? 'Google Analytics' : 'Search Console'} is not connected.`);
  const t = await googleRefresh(refresh, fetcher);
  cacheAccessToken(i.id, t.access_token, t.expires_in);
  return t.access_token;
}

export async function askGoogle(i: Integration, fetcher: Fetcher = fetch): Promise<Ask> {
  if (i.config.via === 'composio')
    return asker(i.site_id, i.provider === 'ga4' ? 'google_analytics' : 'google_search_console', fetcher);
  return askWith(await accessToken(i, fetcher), fetcher);
}

export function askWith(token: string, fetcher: Fetcher = fetch): Ask {
  return (url, init = {}) =>
    fetcher(url, {
      method: init.method,
      body: init.body,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(30_000),
    });
}

export interface GscProperty {
  siteUrl: string;
  permissionLevel: string;
}

export async function listProperties(token: string, fetcher: Fetcher = fetch): Promise<GscProperty[]> {
  const res = await fetcher(`${API}/sites`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Search Console returned ${res.status}`);
  const j = (await res.json()) as { siteEntry?: GscProperty[] };
  return (j.siteEntry ?? []).filter((p) => p.permissionLevel !== 'siteUnverifiedUser');
}

type GoogleWhy = 'slow' | 'signin' | 'refused' | 'busy' | 'google' | 'answer' | 'unreachable';
export function googleWhy(e: unknown): GoogleWhy {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  const status = Number(/\breturned ([1-5]\d\d)\b/.exec(m)?.[1] ?? 0);
  if (/timeout|timed out|abort/i.test(m)) return 'slow';
  if (status === 401) return 'signin';
  if (status === 403) return 'refused';
  if (status === 429) return 'busy';
  if (status >= 500) return 'google';
  if (status) return 'answer';
  return 'unreachable';
}

export async function listPropertiesWith(ask: Ask): Promise<GscProperty[]> {
  const res = await ask(`${API}/sites`);
  if (!res.ok) throw new Error(`Search Console returned ${res.status}`);
  const j = (await res.json()) as { siteEntry?: GscProperty[] };
  return (j.siteEntry ?? []).filter((p) => p.permissionLevel !== 'siteUnverifiedUser');
}

export function matchProperty(domain: string, props: GscProperty[]): string | null {
  const d = domain.replace(/^www\./, '').replace(/:\d+$/, '');
  const urls = new Set(props.map((p) => p.siteUrl));
  for (const want of [`sc-domain:${d}`, `https://${d}/`, `https://www.${d}/`, `http://${d}/`, `http://www.${d}/`])
    if (urls.has(want)) return want;
  const parent = props.find(
    (p) => p.siteUrl.startsWith('sc-domain:') && d.endsWith('.' + p.siteUrl.slice('sc-domain:'.length)),
  );
  return parent?.siteUrl ?? null;
}

export async function findOwnProperty(domain: string, token: string, fetcher: Fetcher = fetch): Promise<string | null> {
  const d = domain.replace(/^www\./, '').replace(/:\d+$/, '');
  for (const want of [`sc-domain:${d}`, `https://${d}/`, `https://www.${d}/`, `http://${d}/`, `http://www.${d}/`]) {
    const res = await fetcher(`${API}/sites/${encodeURIComponent(want)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 403 || res.status === 404) continue;
    if (!res.ok) throw new Error(`Google didn't answer (${res.status}). Try again in a minute.`);
    const p = (await res.json()) as Partial<GscProperty>;
    if (p.permissionLevel && p.permissionLevel !== 'siteUnverifiedUser') return want;
  }
  return null;
}

type ServiceConnect =
  | { connected: true; property: string }
  | { connected: false; reason: 'prove_site' | 'not_added'; message: string };

export async function connectByServiceAccount(
  site: Site,
  proven: () => Promise<boolean>,
  fetcher: Fetcher = fetch,
): Promise<ServiceConnect> {
  const email = serviceAccountEmail();
  if (!email) throw new Error('Google Search is not switched on for this server.');
  if (!(await proven())) {
    return {
      connected: false,
      reason: 'prove_site',
      message: `We can't see the RankTape tag in the home page of ${site.domain} yet. That's how we know the site is yours. Add it to the page's HTML, deploy, and check again.`,
    };
  }
  const property = await findOwnProperty(site.domain, await serviceAccountToken(GSC_SCOPE, fetcher), fetcher);
  if (!property) {
    return {
      connected: false,
      reason: 'not_added',
      message: `Google says ${email} can't see ${site.domain} yet. Add it as a user of that site in Search Console. It can take a minute to reach Google.`,
    };
  }
  const i = await saveIntegration(site.id, 'gsc', {
    secret: 'service-account',
    config: {
      via: 'service',
      property,
      properties: [property],
      account: email,
      initialSyncDone: false,
      lastSyncAt: 0,
      canSubmit: false,
    },
  });
  await setIntegrationStatus(i.id, 'ok');
  return { connected: true, property };
}

export async function followMove(site: Site, fetcher: Fetcher = fetch): Promise<string | null> {
  const i = await integrationFor(site.id, 'gsc');
  if (!i?.has_secret || !i.config.property || i.config.via === 'service') return null;
  const property = matchProperty(site.domain, await listPropertiesWith(await askGoogle(i, fetcher)));
  if (!property || property === i.config.property) return null;
  const had = (i.config.properties as string[] | undefined) ?? [];
  await saveIntegration(site.id, 'gsc', {
    config: {
      property,
      propertyName: property,
      properties: [...new Set([...had, property])].slice(0, 100),
      initialSyncDone: false,
      lastSyncAt: 0,
    },
  });
  return property;
}

const siteOfProperty = (p: string) =>
  p
    .replace(/^sc-domain:/, '')
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '');

export function keepPick(match: string | null, held: Integration | null, props: GscProperty[]): string | null {
  const before = held?.config.property as string | null | undefined;
  if (!before || !props.some((p) => p.siteUrl === before)) return match;
  return !match || siteOfProperty(before) === siteOfProperty(match) ? before : match;
}

export async function leaveOther(site: Site, next: string | null): Promise<void> {
  const before = (await integrationFor(site.id, 'gsc'))?.config.property as string | null | undefined;
  if (!before) return;
  const was = siteOfProperty(before);
  if ((next && was === siteOfProperty(next)) || ownHostnames(site).includes(was)) return;
  await deleteGscData(site.id);
}

export async function pickProperty(site: Site, property: string, name = property): Promise<void> {
  await leaveOther(site, property);
  await saveIntegration(site.id, 'gsc', {
    config: { property, propertyName: name, initialSyncDone: false, lastSyncAt: 0 },
  });
}

export async function gscState(
  site: Pick<Site, 'id'>,
): Promise<{ connected: boolean; canSubmit: boolean; property: string | null }> {
  const i = await integrationFor(site.id, 'gsc');
  return {
    connected: Boolean(i?.has_secret),
    canSubmit: Boolean(i?.config.canSubmit),
    property: (i?.config.property as string | null) ?? null,
  };
}

async function gscAsk(site: Site, fetcher: Fetcher): Promise<{ ask: Ask; property: string }> {
  const i = await integrationFor(site.id, 'gsc');
  const property = i?.config.property as string | null | undefined;
  if (!i?.has_secret || !property) throw new Error('Connect Search Console first.');
  return { ask: await askGoogle(i, fetcher), property };
}

export interface GoogleSitemap {
  submitted: boolean;
  lastSubmitted: string | null;
  lastRead: string | null;
  pending: boolean;
  errors: number;
  warnings: number;
}

export async function googleSitemapInfo(
  site: Site,
  sitemapUrl: string,
  fetcher: Fetcher = fetch,
): Promise<GoogleSitemap> {
  const { ask, property } = await gscAsk(site, fetcher);
  const res = await ask(`${API}/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(sitemapUrl)}`);
  if (res.status === 404)
    return { submitted: false, lastSubmitted: null, lastRead: null, pending: false, errors: 0, warnings: 0 };
  if (!res.ok) throw new Error(`Search Console returned ${res.status}`);
  const j = (await res.json()) as {
    lastSubmitted?: string;
    lastDownloaded?: string;
    isPending?: boolean;
    errors?: string;
    warnings?: string;
  };
  return {
    submitted: true,
    lastSubmitted: j.lastSubmitted ?? null,
    lastRead: j.lastDownloaded ?? null,
    pending: Boolean(j.isPending),
    errors: Number(j.errors ?? 0),
    warnings: Number(j.warnings ?? 0),
  };
}

export async function submitSitemap(site: Site, sitemapUrl: string, fetcher: Fetcher = fetch): Promise<void> {
  const { ask, property } = await gscAsk(site, fetcher);
  const res = await ask(`${API}/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(sitemapUrl)}`, {
    method: 'PUT',
  });
  if (res.status === 403)
    throw new Error('Google says RankTape may only read this property. Allow submitting, then try again.');
  if (!res.ok) throw new Error(`Google answered ${res.status}. Try again, or submit it in Search Console.`);
}

export async function inspectUrl(
  site: Site,
  url: string,
  fetcher: Fetcher = fetch,
): Promise<{ indexed: boolean; state: string }> {
  const { ask, property } = await gscAsk(site, fetcher);
  const res = await ask('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
    method: 'POST',
    body: JSON.stringify({ inspectionUrl: url, siteUrl: property }),
  });
  if (!res.ok) throw new Error(`Search Console returned ${res.status}`);
  const j = (await res.json()) as {
    inspectionResult?: { indexStatusResult?: { verdict?: string; coverageState?: string } };
  };
  const status = j.inspectionResult?.indexStatusResult;
  return { indexed: status?.verdict === 'PASS', state: status?.coverageState ?? 'Unknown' };
}

export function normalizePage(url: string): string {
  try {
    const u = new URL(url);
    let path = u.pathname || '/';
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    return `${u.hostname.replace(/^www\./, '')}${path}`;
  } catch {
    return url.slice(0, 500);
  }
}

interface ApiRow {
  keys?: string[];
  clicks: number;
  impressions: number;
  position: number;
}

interface Answer {
  rows?: ApiRow[];
  metadata?: { first_incomplete_date?: string; first_incomplete_hour?: string };
}

async function searchAnswer(ask: Ask, property: string, body: Record<string, unknown>): Promise<Answer> {
  const res = await ask(`${API}/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (res.status === 403)
    throw new Error(
      (await onlyBusy(res))
        ? 'Search Console is busy with this site (403).'
        : 'Google says this account cannot read that property. Pick another property or reconnect.',
    );
  if (!res.ok) throw new Error(`Search Console returned ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()) as Answer;
}

async function searchAnalytics(ask: Ask, property: string, body: Record<string, unknown>): Promise<ApiRow[]> {
  return (await searchAnswer(ask, property, body)).rows ?? [];
}

export async function clicksLately(token: string, property: string, now = Date.now()): Promise<number> {
  const to = addDays(localDateKey(new Date(now), LA), -3);
  const [all] = await searchAnalytics(askWith(token), property, {
    startDate: addDays(to, -27),
    endDate: to,
    type: 'web',
  });
  return all?.clicks ?? 0;
}

export async function daysOnGoogle(
  i: Integration,
  from: string,
  to: string,
  fetcher: Fetcher = fetch,
): Promise<Array<{ date: string; clicks: number }>> {
  const rows = await searchAnalytics(await askGoogle(i, fetcher), String(i.config.property), {
    startDate: from,
    endDate: to,
    dimensions: ['date'],
    type: 'web',
    dataState: 'final',
    rowLimit: 1000,
  });
  return rows.flatMap((r) => (r.keys?.[0] ? [{ date: r.keys[0], clicks: r.clicks }] : []));
}

interface SearchLine {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  position: number;
}

export async function liveSearches(
  i: Integration,
  o: { from: string; to: string; country?: string; device?: string },
  fetcher: Fetcher = fetch,
): Promise<SearchLine[]> {
  const filters = [
    ...(o.country ? [{ dimension: 'country', operator: 'equals', expression: o.country }] : []),
    ...(o.device ? [{ dimension: 'device', operator: 'equals', expression: o.device.toUpperCase() }] : []),
  ];
  const rows = await searchAnalytics(await askGoogle(i, fetcher), String(i.config.property), {
    startDate: o.from,
    endDate: o.to,
    dimensions: ['query', 'page'],
    type: 'web',
    dataState: 'final',
    rowLimit: 25_000,
    dimensionFilterGroups: [{ groupType: 'and', filters }],
  });
  return rows.flatMap((r) =>
    r.keys?.[0]
      ? [
          {
            query: r.keys[0].slice(0, 300),
            page: normalizePage(r.keys[1] ?? ''),
            clicks: r.clicks,
            impressions: r.impressions,
            position: r.position,
          },
        ]
      : [],
  );
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

const SETTLE_DAYS = 30;

function owed(i: Integration, now: number): number {
  const last = Number(i.config.lastSyncAt ?? 0);
  return i.config.initialSyncDone && last ? Math.max(5, Math.round((now - last) / DAY) + 4) : 90;
}

export async function syncGsc(
  site: Site,
  opts: { days?: number; fetcher?: Fetcher; now?: number; waits?: number[] } = {},
): Promise<{ days: number; rows: number }> {
  const i = await integrationFor(site.id, 'gsc');
  const property = i?.config.property as string | undefined;
  if (!i || !property) throw new Error('Choose a Search Console property first.');
  const fetcher = opts.fetcher ?? fetch;
  const now = opts.now ?? Date.now();
  const asked = Math.min(Math.max(opts.days ?? owed(i, now), 1), 480);
  try {
    const ask = patient(await again(() => askGoogle(i, fetcher), opts.waits), opts.waits);
    const end = addDays(localDateKey(new Date(now), LA), -1);
    const settling = (
      await query<{ d: string }>(
        `SELECT toString(date) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 0 AND date >= {from:Date} AND date <= {to:Date} ORDER BY date`,
        { site: site.id, from: addDays(end, -SETTLE_DAYS), to: end },
      ).catch((e) => {
        console.error('[gsc] days still counting could not be read', site.domain, (e as Error).message);
        return [];
      })
    ).map((r) => r.d);
    const days = Math.min(480, Math.max(asked, settling.length ? daysFrom(settling[0]!, end) + 1 : 0));
    const start = addDays(end, -(days - 1));
    const read_at = chTime(readStamp(site.id, now));
    const totalsAsk = { startDate: start, endDate: end, dimensions: ['date'], type: 'web', rowLimit: 25_000 };
    const answer = await searchAnswer(ask, property, { ...totalsAsk, dataState: 'all' });
    const firstIncomplete = answer.metadata?.first_incomplete_date ?? null;
    const finalAnswer = firstIncomplete
      ? null
      : (await searchAnalytics(ask, property, { ...totalsAsk, dataState: 'final' })).map((r) => r.keys?.[0] ?? '');
    const isFinal = finalRule(firstIncomplete, finalAnswer);
    const totals: GscRow[] = [];
    for (const r of answer.rows ?? []) {
      const date = r.keys?.[0];
      if (date && date >= start && date <= end)
        totals.push({
          site_id: site.id,
          date,
          query: '',
          page: '',
          country: '',
          device: '',
          clicks: r.clicks,
          impressions: r.impressions,
          position: r.position,
          final: isFinal(date) ? 1 : 0,
          read_at,
        });
    }
    for (const date of settling) {
      if (isFinal(date) && !totals.some((t) => t.date === date))
        totals.push({
          site_id: site.id,
          date,
          query: '',
          page: '',
          country: '',
          device: '',
          clicks: 0,
          impressions: 0,
          position: 0,
          final: 1,
          read_at,
        });
    }
    const stillChosen = async () => {
      if ((await integrationFor(site.id, 'gsc'))?.config.property !== property) throw new Error(OTHER);
    };
    let total = 0;
    for (const t of totals) {
      if (!t.clicks && !t.impressions) continue;
      const rows: GscRow[] = [];
      for (let first = 0; first < 50_000; first += 25_000) {
        const batch = await searchAnalytics(ask, property, {
          startDate: t.date,
          endDate: t.date,
          dimensions: ['query', 'page'],
          type: 'web',
          dataState: 'all',
          rowLimit: 25_000,
          startRow: first,
        });
        for (const r of batch) {
          const [q, page] = r.keys ?? [];
          if (!q) continue;
          rows.push({
            site_id: site.id,
            date: t.date,
            query: q.slice(0, 300),
            page: normalizePage(page ?? ''),
            country: '',
            device: '',
            clicks: r.clicks,
            impressions: r.impressions,
            position: r.position,
            final: t.final,
            read_at,
          });
        }
        if (batch.length < 25_000) break;
      }
      const merged = addUpSpellings(rows);
      await stillChosen();
      await insertRows(GSC, merged);
      total += merged.length;
    }
    await stillChosen();
    if (totals.length) {
      await insertRows(GSC, totals);
      await insertRows<GscReadRow>(
        GSC_READS,
        totals.map((t) => ({
          site_id: site.id,
          date: t.date,
          read_at,
          final: t.final!,
          clicks: t.clicks,
          impressions: t.impressions,
        })),
      ).catch((e) => console.error('[gsc] the copy of this read was not kept', site.domain, (e as Error).message));
    }
    total += totals.length;
    const ai = await syncAi(site, ask, property, i.config.aiProperty === property ? start : AI_SINCE, end);
    const places = await syncAiPlaces(
      site,
      ask,
      property,
      i.config.aiPlacesProperty === property ? start : AI_SINCE,
      end,
    );
    await stillChosen();
    await saveIntegration(site.id, 'gsc', {
      config: {
        lastSyncAt: now,
        lastSyncRows: total,
        initialSyncDone: true,
        ...(ai ? { aiProperty: property } : {}),
        ...(places ? { aiPlacesProperty: property } : {}),
      },
    });
    await setIntegrationStatus(i.id, 'ok');
    return { days, rows: total };
  } catch (e) {
    const msg = (e as Error).message;
    if (/returned 401/.test(msg)) tokenCache.delete(i.id);
    const signedOut = /invalid_grant/i.test(msg) || (i.config.via === 'composio' && /returned 401/.test(msg));
    const removed = i.config.via === 'service' && /cannot read that property|returned 404/.test(msg);
    if (msg !== OTHER)
      await afterFailure(
        i,
        signedOut
          ? 'Google access was removed or expired. Reconnect Search Console.'
          : removed
            ? `Google says ${i.config.account} can't read this site any more. Add it back as a user in Search Console, then update.`
            : isNo(e)
              ? msg
              : null,
        now,
      );
    throw e;
  }
}

export const AI_SINCE = '2026-05-18';

const AI_PLACES = { lens: 'webMultimodal', discover: 'discover' } as const;
type AiPlace = keyof typeof AI_PLACES;

async function readAi(
  site: Site,
  ask: Ask,
  property: string,
  type: string,
  startDate: string,
  endDate: string,
): Promise<GscAiRow[]> {
  const body = { startDate, endDate, type, scope: 'generativeAi' };
  const rows: GscAiRow[] = [];
  for (const r of await searchAnalytics(ask, property, { ...body, dimensions: ['date'], rowLimit: 25_000 })) {
    if (r.keys?.[0])
      rows.push({ site_id: site.id, date: r.keys[0], page: '', clicks: r.clicks, impressions: r.impressions });
  }
  const pages = new Map<string, GscAiRow>();
  for (let start = 0; rows.length && start < 100_000; start += 25_000) {
    const batch = await searchAnalytics(ask, property, {
      ...body,
      dimensions: ['date', 'page'],
      rowLimit: 25_000,
      startRow: start,
    });
    for (const r of batch) {
      const [date, url] = r.keys ?? [];
      if (!date || !url) continue;
      const page = normalizePage(url);
      const had = pages.get(`${date} ${page}`);
      if (had) {
        had.clicks += r.clicks;
        had.impressions += r.impressions;
      } else
        pages.set(`${date} ${page}`, { site_id: site.id, date, page, clicks: r.clicks, impressions: r.impressions });
    }
    if (batch.length < 25_000) break;
  }
  return [...rows, ...pages.values()];
}

async function syncAi(site: Site, ask: Ask, property: string, from: string, to: string): Promise<boolean> {
  const startDate = from < AI_SINCE ? AI_SINCE : from;
  if (startDate > to) return false;
  try {
    const rows = await readAi(site, ask, property, 'web', startDate, to);
    if (rows.length) await insertRows(GSC_AI, rows);
    return true;
  } catch (e) {
    console.error('[gsc] clicks from AI answers', site.domain, (e as Error).message);
    return false;
  }
}

async function syncAiPlaces(site: Site, ask: Ask, property: string, from: string, to: string): Promise<boolean> {
  const startDate = from < AI_SINCE ? AI_SINCE : from;
  if (startDate > to) return false;
  try {
    for (const [place, type] of Object.entries(AI_PLACES)) {
      const rows = await readAi(site, ask, property, type, startDate, to);
      if (rows.length)
        await insertRows(
          GSC_AI_PLACES,
          rows.map((r) => ({ ...r, place })),
        );
    }
    return true;
  } catch (e) {
    console.error('[gsc] clicks from AI answers in photo search and Discover', site.domain, (e as Error).message);
    return false;
  }
}

const BAD_HOUR = 8;

let syncing = false;
export async function syncAllGsc(now = Date.now()): Promise<number> {
  if (syncing) return 0;
  syncing = true;
  let n = 0;
  let bad = 0;
  try {
    const rows = await db.all<{ site_id: string }>(
      "SELECT site_id FROM integrations WHERE provider = 'gsc' AND secret_enc IS NOT NULL ORDER BY random()",
    );
    await pool(rows, AT_ONCE, async ({ site_id }) => {
      const site = getSite(site_id);
      if (bad >= BAD_HOUR || !site) return;
      const i = await integrationFor(site_id, 'gsc');
      if (!i?.config.property || i.config.demo || restingAfterNo(i, now)) return;
      if (now - Number(i.config.lastSyncAt ?? 0) < 20 * 3_600_000) return;
      try {
        await syncGsc(site, { now });
        n++;
        bad = 0;
      } catch (e) {
        console.error('[gsc] sync failed', site.domain, (e as Error).message);
        if (!isNo(e) && ++bad === BAD_HOUR)
          console.error('[gsc] a bad hour: the other websites wait for the next round');
      }
    });
  } finally {
    syncing = false;
  }
  return n;
}

export function startGscLoop(): () => void {
  const round = () => syncAllGsc().catch(orElse(0, '[gsc] the round of every website', 'all'));
  const t = setInterval(() => busy() || void round(), 3_600_000);
  setTimeout(() => void round(), 30_000);
  return () => clearInterval(t);
}

async function deleteGscData(siteId: string): Promise<void> {
  for (const table of [GSC, GSC_AI, GSC_AI_PLACES, GSC_READS])
    await command(`ALTER TABLE ${table} DELETE WHERE site_id = {site:String}`, { site: siteId });
}

export async function giveBack(i: Integration, fetcher: Fetcher = fetch): Promise<void> {
  const refresh =
    i.config.demo || i.config.via === 'service' || i.config.via === 'composio' ? null : await integrationSecret(i.id);
  await deleteIntegration(i.site_id, i.id);
  tokenCache.delete(i.id);
  if (!refresh) return;
  const account = typeof i.config.account === 'string' ? i.config.account : '';
  if (account && (await othersOf(account))) return;
  await fetcher('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refresh }),
    signal: AbortSignal.timeout(10_000),
  }).catch(orElse(undefined, '[gsc] giving the access back to Google', i.site_id));
}

interface Held {
  id: string;
  site_id: string;
  team_id: string | null;
  provider: string;
  status: string;
  config: string;
  sure: boolean;
}

async function heldBy(account: string): Promise<Held[]> {
  const rows = await db.all<Held>(
    "SELECT i.id, i.site_id, i.provider, i.status, i.config, s.team_id FROM integrations i LEFT JOIN sites s ON s.id = i.site_id WHERE i.provider IN ('gsc', 'ga4') AND i.secret_enc IS NOT NULL AND i.config LIKE ?",
    `%${account.replace(/[\\%_]/g, '\\$&')}%`,
  );
  return rows.flatMap((r): Held[] => {
    try {
      const c = JSON.parse(r.config) as { account?: unknown; via?: unknown };
      return c.account === account && c.via !== 'service' && c.via !== 'composio' ? [{ ...r, sure: true }] : [];
    } catch (e) {
      console.error("[gsc] a connection's settings could not be read", (e as Error).message);
      return [{ ...r, sure: false }];
    }
  });
}

const othersOf = async (account: string): Promise<number> => (await heldBy(account)).length;

export async function shareKey(site: Site, account: string | null, tokens: GoogleTokens): Promise<number> {
  const got = new Set((tokens.scope ?? '').split(/\s+/));
  if (!account || !site.team_id || !tokens.refresh_token || !ONE_YES.every((s) => got.has(s))) return 0;
  let n = 0;
  for (const h of await heldBy(account)) {
    if (!h.sure || h.team_id !== site.team_id || (await integrationSecret(h.id)) === tokens.refresh_token) continue;
    await saveIntegration(h.site_id, h.provider, { secret: tokens.refresh_token });
    tokenCache.delete(h.id);
    if (h.status === 'ok') await setIntegrationStatus(h.id, 'ok');
    n++;
  }
  return n;
}

export async function revokeGsc(siteId: string): Promise<void> {
  const i = await integrationFor(siteId, 'gsc');
  if (i) await giveBack(i);
}

export const beforeDisconnect: Array<(siteId: string) => Promise<void>> = [];

export async function disconnectGsc(siteId: string): Promise<void> {
  for (const fn of beforeDisconnect)
    await fn(siteId).catch((e) => console.error('[gsc] before disconnecting', siteId, (e as Error).message));
  await revokeGsc(siteId);
  await deleteGscData(siteId);
}

const DEFAULT_CTR = [0, 0.28, 0.16, 0.11, 0.08, 0.06, 0.045, 0.035, 0.03, 0.025, 0.02];
const expectedCtr = (curve: number[], pos: number) => curve[Math.min(Math.max(Math.round(pos), 1), 10)] ?? 0.01;

interface Agg {
  query: string;
  page: string;
  clk: number;
  imp: number;
  pos: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function searchWindow(site: Site, p: Period) {
  const [last] = await query<{ d: string }>(
    `SELECT toString(max(date)) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  if (!last?.d || last.d === '1970-01-01') return null;
  const lenDays = dayCount(p);
  const wanted = localDateKey(new Date(p.to.getTime() - 1), p.tz);
  const end = wanted < last.d ? wanted : last.d;
  const endT = Date.parse(end + 'T00:00:00Z');
  return {
    from: isoDay(endT - (lenDays - 1) * DAY),
    to: end,
    prevFrom: isoDay(endT - (2 * lenDays - 1) * DAY),
    prevTo: isoDay(endT - lenDays * DAY),
    lastData: last.d,
    days: lenDays,
    wanted,
  };
}

export interface FreshDay {
  date: string;
  clicks: number;
  impressions: number;
  readAt: number;
  likely: Likely | null;
}

async function freshDays(site: Site, after: string, to: string): Promise<FreshDay[]> {
  if (to <= after) return [];
  const params = { site: site.id, after, to, from: addDays(after, -130) };
  const fresh = await query<{ d: string; clicks: number; impressions: number; at: number }>(
    `SELECT toString(date) AS d, clicks, impressions, toUnixTimestamp64Milli(read_at) AS at FROM ${GSC} FINAL
     WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 0 AND date > {after:Date} AND date <= {to:Date} ORDER BY date`,
    params,
  );
  if (!fresh.length) return [];
  const [reads, finals] = await Promise.all([
    query<{ d: string; at: number; final: number; clicks: number }>(
      `SELECT toString(date) AS d, toUnixTimestamp64Milli(read_at) AS at, final, clicks FROM ${GSC_READS} WHERE site_id = {site:String} AND date >= {from:Date} ORDER BY date, read_at`,
      params,
    ),
    query<{ d: string; clicks: number }>(
      `SELECT toString(date) AS d, clicks FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {from:Date} AND date <= {after:Date}`,
      params,
    ),
  ]);
  const past: DayRead[] = reads.map((r) => ({
    date: r.d,
    at: Number(r.at),
    final: Number(r.final) === 1,
    clicks: Number(r.clicks),
  }));
  const finalBy = new Map(finals.map((r) => [r.d, Number(r.clicks)]));
  return fresh.map((f) => {
    const day = { date: f.d, at: Number(f.at), clicks: Number(f.clicks) };
    return {
      date: f.d,
      clicks: day.clicks,
      impressions: Number(f.impressions),
      readAt: day.at,
      likely: likelyEnd(day, past, finalBy),
    };
  });
}

export async function valuePerVisit(
  site: Site,
  from: string,
  to: string,
): Promise<Map<string, { visits: number; revenue: number }>> {
  const rows = await query<{ host: string; entry: string; visits: number; rev: number }>(
    `SELECT host, entry, count() AS visits, sum(r) AS rev FROM (
       SELECT session_id, any(hostname) AS host, any(entry_path) AS entry, ${NET_REVENUE} AS r
       FROM ${EVENTS} WHERE site_id = {site:String} AND channel = 'organic_search'
         AND ts >= toDateTime64({from:Date}, 3, 'UTC') AND ts < toDateTime64({to:Date}, 3, 'UTC') + INTERVAL 1 DAY
       GROUP BY session_id)
     GROUP BY host, entry`,
    { site: site.id, from, to },
  );
  const m = new Map<string, { visits: number; revenue: number }>();
  for (const r of rows) {
    const key = normalizePage(`https://${r.host || site.domain}${r.entry || '/'}`);
    const cur = m.get(key) ?? { visits: 0, revenue: 0 };
    cur.visits += r.visits;
    cur.revenue += r.rev;
    m.set(key, cur);
  }
  return m;
}

interface AiClicks {
  clicks: number;
  impressions: number;
  ctr: number;
  share: number | null;
  previous: { clicks: number; impressions: number } | null;
  pages: AiPage[];
  places: Array<{ place: AiPlace; clicks: number; impressions: number; ctr: number; pages: AiPage[] }>;
  since: string;
}

export interface AiPage {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  try_search?: string;
}

export async function aiClicks(
  site: Site,
  w: { from: string; to: string; prevFrom: string; prevTo: string },
  page = '',
  limit = 20,
): Promise<AiClicks | null> {
  const from = w.from < AI_SINCE ? AI_SINCE : w.from;
  if (from > w.to) return null;
  const params = { site: site.id, page, from, to: w.to, prevFrom: w.prevFrom, prevTo: w.prevTo, limit };
  const [ever, sums, pages, all, placed] = await Promise.all([
    query<{ n: number }>(
      `SELECT (SELECT count() FROM ${GSC_AI} WHERE site_id = {site:String}) + (SELECT count() FROM ${GSC_AI_PLACES} WHERE site_id = {site:String}) AS n`,
      params,
    ),
    query<{ cur: number; clk: number; imp: number }>(
      `SELECT date >= {from:Date} AS cur, sum(clicks) AS clk, sum(impressions) AS imp FROM ${GSC_AI} FINAL
       WHERE site_id = {site:String} AND page = {page:String} AND ((date >= {from:Date} AND date <= {to:Date}) OR (date >= {prevFrom:Date} AND date <= {prevTo:Date})) GROUP BY cur`,
      params,
    ),
    query<{ page: string; clk: number; imp: number }>(
      `SELECT page, sum(clicks) AS clk, sum(impressions) AS imp FROM ${GSC_AI} FINAL
       WHERE site_id = {site:String} AND page != '' AND ({page:String} = '' OR page = {page:String}) AND date >= {from:Date} AND date <= {to:Date}
       GROUP BY page ORDER BY clk DESC, imp DESC LIMIT {limit:UInt32}`,
      params,
    ),
    query<{ clk: number }>(
      `SELECT sum(clicks) AS clk FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {from:Date} AND date <= {to:Date}`,
      params,
    ),
    query<{ place: AiPlace; page: string; clk: number; imp: number }>(
      `SELECT place, page, sum(clicks) AS clk, sum(impressions) AS imp FROM ${GSC_AI_PLACES} FINAL
       WHERE site_id = {site:String} AND ({page:String} = '' OR page = {page:String}) AND date >= {from:Date} AND date <= {to:Date}
       GROUP BY place, page ORDER BY page != '', clk DESC, imp DESC LIMIT {limit:UInt32} + 1 BY place`,
      params,
    ),
  ]);
  if (!Number(ever[0]?.n)) return null;
  const rate = (clk: number, imp: number) => (imp ? r2((clk / imp) * 100) : 0);
  const places = (Object.keys(AI_PLACES) as AiPlace[]).flatMap((place) => {
    const mine = placed
      .filter((r) => r.place === place)
      .map((r) => ({
        page: r.page,
        clicks: Number(r.clk),
        impressions: Number(r.imp),
        ctr: rate(Number(r.clk), Number(r.imp)),
      }));
    const total = mine.find((r) => r.page === page);
    return total?.impressions
      ? [
          {
            place,
            clicks: total.clicks,
            impressions: total.impressions,
            ctr: total.ctr,
            pages: mine.filter((r) => r.page !== '').slice(0, limit),
          },
        ]
      : [];
  });
  const cur = sums.find((s) => Number(s.cur)) ?? { clk: 0, imp: 0 };
  const prev = sums.find((s) => !Number(s.cur)) ?? { clk: 0, imp: 0 };
  return {
    clicks: cur.clk,
    impressions: cur.imp,
    ctr: rate(cur.clk, cur.imp),
    share: page ? null : all[0]?.clk ? r1(Math.min(100, (cur.clk / all[0].clk) * 100)) : 0,
    previous: w.prevFrom >= AI_SINCE ? { clicks: prev.clk, impressions: prev.imp } : null,
    pages: pages.map((p) => ({ page: p.page, clicks: p.clk, impressions: p.imp, ctr: rate(p.clk, p.imp) })),
    places,
    since: from,
  };
}

export interface PageSearches {
  from: string;
  to: string;
  rows: Array<{ query: string; clicks: number; impressions: number }>;
  aiClicks: number;
}

export async function pageSearches(site: Site, p: Period, path: string, limit = 5): Promise<PageSearches | null> {
  const w = await searchWindow(site, p);
  if (!w) return null;
  const params = {
    site: site.id,
    page: normalizePage(`https://${site.domain}${path}`),
    from: w.from,
    to: w.to,
    aiFrom: w.from < AI_SINCE ? AI_SINCE : w.from,
    limit,
  };
  const [rows, ai] = await Promise.all([
    query<{ q: string; clk: number; imp: number }>(
      `SELECT query AS q, sum(clicks) AS clk, sum(impressions) AS imp FROM ${GSC} FINAL
       WHERE site_id = {site:String} AND query != '' AND page = {page:String} AND date >= {from:Date} AND date <= {to:Date}
       GROUP BY q ORDER BY clk DESC, imp DESC LIMIT {limit:UInt32}`,
      params,
    ),
    params.aiFrom > w.to
      ? Promise.resolve([])
      : query<{ clk: number }>(
          `SELECT sum(clicks) AS clk FROM ${GSC_AI} FINAL WHERE site_id = {site:String} AND page = {page:String} AND date >= {aiFrom:Date} AND date <= {to:Date}`,
          params,
        ),
  ]);
  return {
    from: w.from,
    to: w.to,
    rows: rows.map((r) => ({ query: r.q, clicks: Number(r.clk), impressions: Number(r.imp) })),
    aiClicks: Number(ai[0]?.clk ?? 0),
  };
}

export async function gscInsights(site: Site, p: Period, opts: { page?: string; limit?: number } = {}) {
  const w = await searchWindow(site, p);
  if (!w)
    return {
      available: false as const,
      note: 'No Search Console data yet. Connect it in Settings → Search Console; the first import takes a few minutes.',
    };
  const limit = Math.min(opts.limit ?? 20, 100);
  const params: Record<string, unknown> = {
    site: site.id,
    ...w,
    page: opts.page
      ? normalizePage(opts.page.startsWith('http') ? opts.page : `https://${site.domain}${opts.page}`)
      : '',
  };
  const pageCond = opts.page ? ' AND page = {page:String}' : '';

  const [totals, rows, prevRows, curveRows, money, ai, stays, fresh] = await Promise.all([
    query<{ cur: number; clk: number; imp: number; pos: number }>(
      `SELECT date >= {from:Date} AS cur, sum(clicks) AS clk, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {prevFrom:Date} AND date <= {to:Date} GROUP BY cur`,
      params,
    ),
    query<Agg>(
      `SELECT query, page, sum(clicks) AS clk, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {from:Date} AND date <= {to:Date}${pageCond} AND ${FINAL_READ}
       GROUP BY query, page ORDER BY imp DESC LIMIT 5000`,
      params,
    ),
    query<{ query: string; clk: number; imp: number; pos: number }>(
      `SELECT query, sum(clicks) AS clk, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {prevTo:Date}${pageCond} AND ${FINAL_READ}
       GROUP BY query ORDER BY imp DESC LIMIT 5000`,
      params,
    ),
    query<{ b: number; clk: number; imp: number }>(
      `SELECT toUInt8(least(greatest(round(position), 1), 10)) AS b, sum(clicks) AS clk, sum(impressions) AS imp
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {to:Date} AND ${FINAL_READ} GROUP BY b`,
      params,
    ),
    valuePerVisit(site, w.from, w.to),
    aiClicks(site, w, String(params.page), limit),
    whoStays(site),
    opts.page ? Promise.resolve([]) : freshDays(site, w.to, w.wanted),
  ]);

  const finalReads = await query<{ d: string; at: number; clk: number }>(
    `SELECT toString(date) AS d, toUnixTimestamp64Milli(read_at) AS at, clicks AS clk FROM ${GSC_READS} WHERE site_id = {site:String} AND final = 1 AND date >= {from:Date} AND date <= {to:Date} ORDER BY date, read_at`,
    params,
  );
  const revised = revisedDays(
    finalReads.map((r) => ({ date: r.d, at: Number(r.at), final: true, clicks: Number(r.clk) })),
  );

  const curve = [...DEFAULT_CTR];
  for (const c of curveRows) if (c.imp >= 500) curve[c.b] = c.clk / c.imp;
  const cur = totals.find((t) => t.cur) ?? { clk: 0, imp: 0, pos: 0 };
  const prev = totals.find((t) => !t.cur) ?? { clk: 0, imp: 0, pos: 0 };
  const rpc = (page: string) => {
    const v = money.get(page);
    return v && v.visits >= 5 ? v.revenue / v.visits : 0;
  };

  const byQuery = new Map<string, { clk: number; imp: number; posw: number; pages: Agg[] }>();
  for (const r of rows) {
    const q = byQuery.get(r.query) ?? { clk: 0, imp: 0, posw: 0, pages: [] };
    q.clk += r.clk;
    q.imp += r.imp;
    q.posw += r.pos * r.imp;
    q.pages.push(r);
    byQuery.set(r.query, q);
  }
  const prevMap = new Map(prevRows.map((r) => [r.query, r]));
  const minImp = Math.max(20, Math.round(w.days * 3));

  const best = new Map<string, Agg>();
  for (const r of rows) if (r.clk > (best.get(r.page)?.clk ?? 0)) best.set(r.page, r);
  for (const p of [...(ai?.pages ?? []), ...(ai?.places ?? []).flatMap((x) => x.pages)]) {
    const search = best.get(p.page)?.query;
    if (search) p.try_search = search;
  }

  const stayByPage = new Map<string, Stay>();
  for (const [path, s] of Object.entries(stays.search_paths))
    stayByPage.set(normalizePage(`https://${site.domain}${path}`), s);

  const queries = [...byQuery.entries()].map(([query, q]) => {
    const pos = q.imp ? q.posw / q.imp : 0;
    const value = q.pages.reduce((s, pg) => s + pg.clk * rpc(pg.page), 0);
    const pv = prevMap.get(query);
    const top_page = q.pages.sort((a, b) => b.clk - a.clk)[0]?.page ?? '';
    return {
      query,
      clicks: q.clk,
      impressions: q.imp,
      ctr: q.imp ? r1((q.clk / q.imp) * 100) : 0,
      position: r1(pos),
      est_revenue: r2(value),
      clicks_prev: pv?.clk ?? 0,
      top_page,
      top_page_customers: stayByPage.get(top_page) ?? null,
    };
  });

  const striking = rows
    .filter((r) => r.pos >= 4 && r.pos <= 20 && r.imp >= minImp)
    .map((r) => {
      const gain = Math.max(0, r.imp * (expectedCtr(curve, 3) - r.clk / r.imp));
      return {
        query: r.query,
        page: r.page,
        position: r1(r.pos),
        impressions: r.imp,
        clicks: r.clk,
        extra_clicks_if_top3: Math.round(gain),
        est_extra_revenue: r2(gain * rpc(r.page)),
      };
    })
    .sort((a, b) => b.est_extra_revenue - a.est_extra_revenue || b.extra_clicks_if_top3 - a.extra_clicks_if_top3)
    .slice(0, limit);

  const ctrGaps = rows
    .filter((r) => r.pos <= 5 && r.imp >= minImp && r.clk / r.imp < 0.5 * expectedCtr(curve, r.pos))
    .map((r) => ({
      query: r.query,
      page: r.page,
      position: r1(r.pos),
      impressions: r.imp,
      ctr: r1((r.clk / r.imp) * 100),
      expected_ctr: r1(expectedCtr(curve, r.pos) * 100),
      missed_clicks: Math.round(r.imp * expectedCtr(curve, r.pos) - r.clk),
    }))
    .sort((a, b) => b.missed_clicks - a.missed_clicks)
    .slice(0, limit);

  const cannibal = [...byQuery.entries()]
    .map(([query, q]) => ({ query, pages: q.pages.filter((pg) => pg.imp >= q.imp * 0.15) }))
    .filter((x) => x.pages.length >= 2 && x.pages.reduce((s, pg) => s + pg.imp, 0) >= minImp)
    .map((x) => ({
      query: x.query,
      pages: x.pages.map((pg) => ({ page: pg.page, position: r1(pg.pos), impressions: pg.imp, clicks: pg.clk })),
    }))
    .slice(0, limit);

  const movers = queries
    .filter((q) => q.clicks + q.clicks_prev >= 5)
    .map((q) => ({
      query: q.query,
      clicks: q.clicks,
      clicks_prev: q.clicks_prev,
      change: q.clicks - q.clicks_prev,
      position: q.position,
    }));

  return {
    available: true as const,
    window: { from: w.from, to: w.to, lastData: w.lastData, note: 'Google shares search data with a 2-3 day delay.' },
    fresh,
    revised,
    totals: {
      clicks: cur.clk,
      impressions: cur.imp,
      ctr: cur.imp ? r1((cur.clk / cur.imp) * 100) : 0,
      position: r1(cur.pos),
      previous: {
        clicks: prev.clk,
        impressions: prev.imp,
        ctr: prev.imp ? r1((prev.clk / prev.imp) * 100) : 0,
        position: r1(prev.pos),
      },
    },
    ai,
    currency: site.currency,
    topQueries: queries.sort((a, b) => b.clicks - a.clicks).slice(0, limit),
    moneyQueries: queries
      .filter((q) => q.est_revenue > 0)
      .sort((a, b) => b.est_revenue - a.est_revenue)
      .slice(0, limit),
    strikingDistance: striking,
    ctrGaps,
    cannibalization: cannibal,
    rising: [...movers]
      .sort((a, b) => b.change - a.change)
      .filter((m) => m.change > 0)
      .slice(0, 10),
    falling: [...movers]
      .sort((a, b) => a.change - b.change)
      .filter((m) => m.change < 0)
      .slice(0, 10),
    ctrCurve: curve.slice(1).map((c, i) => ({ position: i + 1, ctr: r1(c * 100) })),
    estimates:
      "Revenue estimates use each landing page's revenue per organic visit in RankTape; extra clicks assume a top-3 position at your typical click-through rate.",
  };
}
