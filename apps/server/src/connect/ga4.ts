import type { Site } from '../db/app';
import { OUTSIDE, insertRows, type OutsideRow } from '../db/clickhouse';
import type { Ask } from './composio';
import { orElse } from '../lib/fellback';
import { onlyBusy } from '../gsc/patience';

/**
 * Google Analytics: a site's history from before RankTape, and a second opinion on its numbers today. Five
 * reports go out in one request, month by month, so a whole year costs a few requests.
 */
const ADMIN = 'https://analyticsadmin.googleapis.com/v1beta';
const DATA = 'https://analyticsdata.googleapis.com/v1beta';

/** How far back the first read goes. */
export const GA4_MONTHS = 14;
/** The last days change for a while after they happen, so each daily read asks for them again. */
const FRESH_DAYS = 3;
const DAY = 86_400_000;

export interface Ga4Property {
  id: string;
  name: string;
  host: string | null;
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (res.status === 401 || (res.status === 403 && !(await onlyBusy(res))))
    throw new Error('Google Analytics refused. Connect it again.');
  if (res.status === 403) throw new Error(`Google Analytics is busy (403), asked for ${what}`);
  if (res.status === 429) throw new Error('quota');
  if (!res.ok)
    throw new Error(`Google Analytics answered ${res.status} to ${what}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()) as T;
}

const hostOf = (url: string | undefined): string | null => {
  if (!url) return null;
  try {
    return new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};

/** Every property this login can read, with the website each one measures. */
export async function ga4Properties(ask: Ask): Promise<Ga4Property[]> {
  const j = await json<{
    accountSummaries?: Array<{ propertySummaries?: Array<{ property?: string; displayName?: string }> }>;
  }>(await ask(`${ADMIN}/accountSummaries?pageSize=200`), 'the property list');
  const props = (j.accountSummaries ?? []).flatMap((a) => a.propertySummaries ?? []).slice(0, 40);
  const out: Ga4Property[] = [];
  for (const p of props) {
    const id = p.property?.split('/')[1];
    if (!id) continue;
    const streams = await ask(`${ADMIN}/properties/${id}/dataStreams?pageSize=50`)
      .then((r) => json<{ dataStreams?: Array<{ webStreamData?: { defaultUri?: string } }> }>(r, 'the data streams'))
      .catch(
        orElse(
          { dataStreams: [] } as { dataStreams?: Array<{ webStreamData?: { defaultUri?: string } }> },
          "[ga4] a property's web address",
          id,
        ),
      );
    const host = (streams.dataStreams ?? []).map((s) => hostOf(s.webStreamData?.defaultUri)).find(Boolean) ?? null;
    out.push({ id, name: p.displayName ?? id, host });
  }
  return out;
}

/** The property for this site, when there's exactly one it could be. Otherwise the owner picks. */
export function matchGa4(domain: string, props: Ga4Property[]): Ga4Property | null {
  const d = domain.replace(/^www\./, '').toLowerCase();
  const same = props.filter((p) => p.host === d);
  if (same.length === 1) return same[0]!;
  return same.length === 0 && props.length === 1 && props[0]!.host === null ? props[0]! : null;
}

const METRICS = ['sessions', 'totalUsers', 'screenPageViews', 'keyEvents', 'purchaseRevenue'].map((name) => ({ name }));
/** What each of the five reports is split by, and what we call it. */
const SPLITS: Array<[string, string | null, number]> = [
  ['', null, 400],
  ['channel', 'sessionDefaultChannelGroup', 4_000],
  ['source', 'sessionSource', 20_000],
  ['page', 'landingPage', 20_000],
  ['country', 'countryId', 10_000],
];

interface Report {
  metadata?: { timeZone?: string };
  rows?: Array<{ dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> }>;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const num = (v: string | undefined) => Number(v ?? 0) || 0;

/**
 * One span of days: asks once, saves what came back. Reading the same days twice is safe, the newer read
 * wins. Google cuts its days by the property's own clock, not the site's, and says in each report whose clock
 * that is (`onZone`).
 */
export async function readGa4Span(
  site: Site,
  property: string,
  from: string,
  to: string,
  ask: Ask,
  save: typeof insertRows = insertRows,
  onZone?: (tz: string) => void,
): Promise<number> {
  const res = await ask(`${DATA}/properties/${property}:batchRunReports`, {
    method: 'POST',
    body: JSON.stringify({
      requests: SPLITS.map(([, name, limit]) => ({
        dateRanges: [{ startDate: from, endDate: to }],
        dimensions: [{ name: 'date' }, ...(name ? [{ name }] : [])],
        metrics: METRICS,
        limit,
        keepEmptyRows: false,
      })),
    }),
  });
  const j = await json<{ reports?: Report[] }>(res, 'a report');
  const zone = j.reports?.find((r) => r.metadata?.timeZone)?.metadata?.timeZone;
  if (zone) onZone?.(zone);
  const rows: OutsideRow[] = [];
  SPLITS.forEach(([dim], i) => {
    for (const r of j.reports?.[i]?.rows ?? []) {
      const [d, key] = (r.dimensionValues ?? []).map((v) => v.value ?? '');
      if (!d || d.length !== 8) continue;
      if (dim && (!key || key === '(not set)')) continue;
      const [visits, people, views, sales, revenue] = (r.metricValues ?? []).map((m) => num(m.value));
      rows.push({
        site_id: site.id,
        provider: 'ga4',
        date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
        dim,
        key: (key ?? '').slice(0, 500),
        visits: Math.round(visits ?? 0),
        people: Math.round(people ?? 0),
        views: Math.round(views ?? 0),
        sales: Math.round(sales ?? 0),
        revenue: revenue ?? 0,
      });
    }
  });
  if (rows.length) await save(OUTSIDE, rows);
  return rows.length;
}

interface Ga4Progress {
  backTo: string | null;
  backfillDone: boolean;
  /** when the last read finished; the days since then are asked for, however many they are */
  readAt?: number | null;
}

/**
 * Today's freshest days first, then a month at a time going back, newest first, so the screen fills as it
 * goes. `onMonth` keeps where it got to, so after a restart, or Google saying "enough for today", the next
 * read carries on from there. Two empty months in a row mean the property is younger than that.
 */
export async function syncGa4(
  site: Site,
  property: string,
  progress: Ga4Progress,
  ask: Ask,
  opts: {
    now?: number;
    onMonth?: (done: number, of: number, month: string) => unknown;
    pause?: number;
    save?: typeof insertRows;
  } = {},
): Promise<Ga4Progress & { rows: number; timeZone: string | null }> {
  const now = opts.now ?? Date.now();
  // The newest days, and after a gap every day since the last read, a month at a time.
  const last = Math.min(now, Math.max(progress.readAt || now, now - GA4_MONTHS * 30 * DAY));
  let rows = 0;
  let timeZone: string | null = null;
  const heard = (tz: string) => void (timeZone = tz);
  for (let from = last - (FRESH_DAYS - 1) * DAY; day(from) <= day(now); from += 31 * DAY)
    rows += await readGa4Span(site, property, day(from), day(Math.min(now, from + 30 * DAY)), ask, opts.save, heard);
  let backTo = progress.backTo;
  let done = progress.backfillDone;
  if (!done) {
    const d = new Date(now);
    const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    let empty = 0;
    for (let i = 0; i < GA4_MONTHS; i++) {
      const start = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() - i, 1));
      const month = start.toISOString().slice(0, 7);
      if (backTo && month >= backTo) continue;
      const end = i === 0 ? day(now) : day(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
      const got = await readGa4Span(site, property, day(start.getTime()), end, ask, opts.save, heard);
      rows += got;
      backTo = month;
      await opts.onMonth?.(i + 1, GA4_MONTHS, month);
      empty = got ? 0 : empty + 1;
      if (empty >= 2) break;
      if (opts.pause) await Bun.sleep(opts.pause);
    }
    done = true;
  }
  return { backTo, backfillDone: done, rows, timeZone };
}
