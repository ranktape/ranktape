import type { EarthRange, Site, WidgetSettings } from '../db/app';
import { OPENED_PAGE } from '../analytics/counted';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { config } from '../config';
import { globSet } from '../lib/glob';
import { tell } from '../lib/fellback';
import { onlinePlaces, stats } from '../live/live';
import { widgetSettings } from './widget';

/**
 * RankTape Earth on a customer's website: our planet with their live visitors on it.
 *
 * Honest in the same way as the live widget: every number is real and the owner can't type one in. The dots
 * are rounded (about 50 km, or 500 km when the owner only wants countries shown), so nobody can be picked
 * out.
 */

const MINUTES = 30;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Each choice: how far back, and how many bars it's drawn in (so one bar is span / bars). */
export const SPANS: Record<EarthRange, { span: number; bars: number }> = {
  '30m': { span: 30 * MIN, bars: 30 },
  '1d': { span: DAY, bars: 24 },
  '2d': { span: 2 * DAY, bars: 24 },
  '3d': { span: 3 * DAY, bars: 24 },
  '30d': { span: 30 * DAY, bars: 30 },
  '60d': { span: 60 * DAY, bars: 30 },
};

/**
 * Roughly where a country's visitors are, so pressing the country can turn the planet there. Rounded before
 * it leaves the server.
 */
const WHERE_THEY_ARE = `avgIf(lat, lat != 0 OR lon != 0) AS la, avgIf(lon, lat != 0 OR lon != 0) AS lo`;
interface CountryRow {
  code: string;
  n: string | number;
  la: number | null;
  lo: number | null;
}
const countryOf = (c: CountryRow): Country => ({
  code: c.code,
  n: Number(c.n),
  ...(c.la || c.lo ? { la: Number(c.la), lo: Number(c.lo) } : {}),
});
interface Country {
  code: string;
  n: number;
  la?: number;
  lo?: number;
}

interface Recent {
  last30: number;
  /** people per minute, oldest first; the last one is the minute we're in */
  minutes: number[];
  /** when the last minute started */
  end: number;
  countries: Country[];
  points: Array<[number, number, number]>;
}

const recentCache = new Map<string, { at: number; value: Promise<Recent> }>();

/**
 * The last half hour from the database. Asked at most every 20 seconds per site, however many people are
 * looking.
 */
function recent(site: Site, step: number, now: number): Promise<Recent> {
  const key = `${site.id}|${step}`;
  const hit = recentCache.get(key);
  if (hit && now - hit.at < 20_000) return hit.value;
  const value = readRecent(site, step, now);
  recentCache.set(key, { at: now, value });
  if (recentCache.size > 20_000) recentCache.clear();
  return value;
}

async function readRecent(site: Site, step: number, now: number): Promise<Recent> {
  const end = Math.floor(now / 60_000) * 60_000;
  const empty: Recent = { last30: 0, minutes: new Array<number>(MINUTES).fill(0), end, countries: [], points: [] };
  // Visits and what people do on the page count; a payment arriving from a webhook isn't someone on the site.
  const where = `site_id = {site:String} AND toDate(ts) >= toDate(now() - INTERVAL 31 MINUTE) AND ts > now() - INTERVAL 30 MINUTE AND type != 'revenue'`;
  try {
    const [all, perMinute, countries, points] = await Promise.all([
      query<{ n: string | number }>(`SELECT uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${where}`, { site: site.id }),
      query<{ m: number; n: string | number }>(
        `SELECT toUnixTimestamp(toStartOfMinute(ts)) AS m, uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${where} GROUP BY m`,
        { site: site.id },
      ),
      step
        ? query<CountryRow>(
            `SELECT country AS code, uniq(visitor_id) AS n, ${WHERE_THEY_ARE} FROM ${EVENTS} WHERE ${where} AND country != '' GROUP BY code ORDER BY n DESC LIMIT 3`,
            { site: site.id },
          )
        : Promise.resolve([]),
      step
        ? query<{ la: number; lo: number; n: string | number }>(
            `SELECT round(lat / {step:Float64}) * {step:Float64} AS la, round(lon / {step:Float64}) * {step:Float64} AS lo, uniq(visitor_id) AS n
             FROM ${EVENTS} WHERE ${where} AND (lat != 0 OR lon != 0) GROUP BY la, lo ORDER BY n DESC LIMIT 150`,
            { site: site.id, step },
          )
        : Promise.resolve([]),
    ]);
    const minutes = new Array<number>(MINUTES).fill(0);
    for (const r of perMinute) {
      const i = MINUTES - 1 - Math.round((end - r.m * 1000) / 60_000);
      if (i >= 0 && i < MINUTES) minutes[i] = Number(r.n);
    }
    return {
      last30: Number(all[0]?.n ?? 0),
      minutes,
      end,
      countries: countries.map(countryOf),
      points: points.map((p) => [Number(p.la), Number(p.lo), Number(p.n)]),
    };
  } catch (e) {
    tell('[earth] the last half hour', site.domain, e);
    return empty;
  }
}

interface Over {
  total: number;
  /** people per bar, oldest first; the last one is the bar we're in */
  bars: number[];
  /** ms per bar */
  bucket: number;
  /** when the last bar started */
  end: number;
  countries: Country[];
  points: Array<[number, number, number]>;
}

const overCache = new Map<string, { at: number; value: Promise<Over | null> }>();

/** Is a days-back read for this site and choice being kept? (For the test that a failed read is not.) */
export const daysBackKept = (siteId: string, range: string): boolean =>
  [...overCache.keys()].some((k) => k.startsWith(`${siteId}|${range}|`));

/**
 * Days back, for the card: asked at most every 5 minutes per site, however many people are looking. null when
 * the database didn't answer, and that is not kept: the next look asks again.
 */
function over(site: Site, range: Exclude<EarthRange, '30m'>, step: number, now: number): Promise<Over | null> {
  const key = `${site.id}|${range}|${step}`;
  const hit = overCache.get(key);
  if (hit && now - hit.at < 5 * MIN) return hit.value;
  const value = readOver(site, range, step, now);
  overCache.set(key, { at: now, value });
  // Everyone looking meanwhile shares this one read; only a good one is kept for the 5 minutes.
  void value.then((o) => {
    if (!o && overCache.get(key)?.value === value) overCache.delete(key);
  });
  if (overCache.size > 20_000) overCache.clear();
  return value;
}

async function readOver(
  site: Site,
  range: Exclude<EarthRange, '30m'>,
  step: number,
  now: number,
): Promise<Over | null> {
  const { span, bars } = SPANS[range];
  const bucket = span / bars;
  const end = Math.floor(now / bucket) * bucket;
  const from = end - (bars - 1) * bucket;
  const params = {
    site: site.id,
    from: chTime(from),
    day: new Date(from).toISOString().slice(0, 10),
    b: Math.round(bucket / 1000),
    step,
  };
  // Counted the way the dashboard counts people (analytics/counted.ts), so the Earth and the dashboard agree.
  const where = `site_id = {site:String} AND toDate(ts) >= toDate({day:String}) AND ts >= {from:DateTime64(3, 'UTC')} AND ${OPENED_PAGE}`;
  try {
    const [all, perBar, countries, points] = await Promise.all([
      query<{ n: string | number }>(`SELECT uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${where}`, params),
      query<{ k: number; n: string | number }>(
        `SELECT intDiv(toUnixTimestamp(ts), {b:UInt32}) AS k, uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${where} GROUP BY k`,
        params,
      ),
      step
        ? query<CountryRow>(
            `SELECT country AS code, uniq(visitor_id) AS n, ${WHERE_THEY_ARE} FROM ${EVENTS} WHERE ${where} AND country != '' GROUP BY code ORDER BY n DESC LIMIT 3`,
            params,
          )
        : Promise.resolve([]),
      step
        ? query<{ la: number; lo: number; n: string | number }>(
            `SELECT round(lat / {step:Float64}) * {step:Float64} AS la, round(lon / {step:Float64}) * {step:Float64} AS lo, uniq(visitor_id) AS n
             FROM ${EVENTS} WHERE ${where} AND (lat != 0 OR lon != 0) GROUP BY la, lo ORDER BY n DESC LIMIT 150`,
            params,
          )
        : Promise.resolve([]),
    ]);
    const counts = new Array<number>(bars).fill(0);
    for (const r of perBar) {
      const i = bars - 1 - Math.round((end - Number(r.k) * bucket) / bucket);
      if (i >= 0 && i < bars) counts[i] = Number(r.n);
    }
    return {
      total: Number(all[0]?.n ?? 0),
      bars: counts,
      bucket,
      end,
      countries: countries.map(countryOf),
      points: points.map((p) => [Number(p.la), Number(p.lo), Number(p.n)]),
    };
  } catch (e) {
    // Never a 0 standing in for a count nobody read: the card falls back to the last half hour, labelled as
    // that.
    tell('[earth] the days back', site.domain, e);
    return null;
  }
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code: string): string {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** How far to round the dots for what the owner chose to show. 0 means no places at all. */
const stepFor = (place: WidgetSettings['place']): number => (place === 'none' ? 0 : place === 'country' ? 5 : 0.5);

export async function earthData(
  site: Site,
  opts: { preview?: boolean; path?: string; range?: string } = {},
  now = Date.now(),
) {
  const w = widgetSettings(site);
  const e = w.earth;
  if (!e.enabled && !opts.preview) return { enabled: false };
  // The dashboard's preview can ask for a time before the choice has finished saving.
  const chosen: EarthRange =
    opts.preview && opts.range && opts.range in SPANS ? (opts.range as EarthRange) : (e.range ?? '30m');

  const step = stepFor(w.place);
  const [r, o] = await Promise.all([recent(site, step, now), chosen === '30m' ? null : over(site, chosen, step, now)]);
  // range is what the numbers cover, and the card's words follow it ("people in the last 7 days"). When the
  // days back couldn't be read, it is the last half hour, said as that: never a too-small total under "the
  // last 7 days".
  const range: EarthRange = o ? chosen : '30m';
  const look = {
    style: e.style,
    theme: e.theme,
    spot: e.spot,
    accent: w.accent,
    position: w.position,
    mobile: w.showOnMobile,
    range,
    chosen,
    t: now,
  };
  const live = stats(site.id, now);
  // The database is a few seconds behind what's in memory, and memory forgets at a restart: the larger is
  // right.
  const last30 = Math.max(r.last30, live.visitors30m, live.online);
  // For the same reason, whoever is on the site right now counts in this minute's bar.
  const minutes = [...r.minutes];
  minutes[MINUTES - 1] = Math.max(minutes[MINUTES - 1] ?? 0, live.online);
  // What the card shows: the chosen time. last30 and minutes stay for cards a browser still has from before.
  const total = o ? Math.max(o.total, last30) : last30;
  const bars = o ? [...o.bars] : minutes;
  if (o) bars[bars.length - 1] = Math.max(bars[bars.length - 1] ?? 0, live.online);

  const path = (opts.path || '').split('?')[0]!.slice(0, 300);
  const hiddenHere = Boolean(path) && globSet(w.hidePaths)(path);
  // A tag on a page always shows, even when it's quiet. Anyone who set their own higher minimum keeps it (1
  // was the old default).
  if (!opts.preview && (hiddenHere || (e.minVisitors > 1 && total < e.minVisitors)))
    return { enabled: true, show: false, ...look };

  const round = (v: number) => (step ? Math.round(v / step) * step : 0);
  const points = new Map<string, [number, number, number, number]>();
  for (const [la, lo, n] of (o ?? r).points) points.set(`${la}|${lo}`, [la, lo, n, 0]);
  if (step) {
    for (const p of onlinePlaces(site.id)) {
      const la = round(p.lat);
      const lo = round(p.lon);
      const k = `${la}|${lo}`;
      const had = points.get(k);
      points.set(k, [la, lo, had ? had[2] : 1, 1]);
    }
  }
  const known = (o ?? r).countries;
  const countries = (
    known.length
      ? known
      : step
        ? live.countries
            .filter((c) => c.name !== '??')
            .map((c): Country => ({ code: c.name, n: c.count }))
            .slice(0, 3)
        : []
  ).map((c) => ({
    code: c.code,
    name: countryName(c.code),
    n: c.n,
    ...(c.la !== undefined && c.lo !== undefined ? { at: [round(c.la), round(c.lo)] as [number, number] } : {}),
  }));

  return {
    enabled: true,
    show: true,
    online: live.online,
    last30,
    minutes,
    total,
    bars,
    bucket: o ? o.bucket : MIN,
    /** when the last bar started; end is the same for the minutes */
    barsEnd: o ? o.end : r.end,
    end: r.end,
    countries,
    points: [...points.values()],
    verified: `${config.appUrl}/verified/${encodeURIComponent(site.domain)}`,
    ...look,
  };
}

/**
 * The one tag to paste, anywhere: what shows there is what the owner chose. The others fix it to a globe or a
 * card.
 */
export function earthSnippets(site: Site): { tag: string; card: string; globe: string } {
  const script = `<script defer src="${config.appUrl}/js/earth.js" data-key="${site.public_key}"></script>`;
  return {
    tag: `<div data-rt-earth></div>\n${script}`,
    card: `<div data-rt-earth data-style="card"></div>\n${script}`,
    globe: `<div data-rt-earth data-style="globe"></div>\n${script}`,
  };
}
