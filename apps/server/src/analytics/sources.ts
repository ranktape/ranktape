import type { SourceVia } from '@ranktape/shared';
import { OPENED_PAGE } from './counted';
import type { Site } from '../db/app';
import { EVENTS, chTime, query } from '../db/clickhouse';
import { getLink, shortUrl } from '../links/store';
import { NET_REVENUE } from './money';

/** Every platform, website and link that sent visitors. */

const DAY = 86_400_000;

/** Redirect pages: their address says nothing about where the link was. */
const REDIRECT_PATHS = [
  '',
  '/',
  '/l.php',
  '/lsr.php',
  '/url',
  '/redirect',
  '/out',
  '/away',
  '/away.php',
  '/link',
  '/l',
  '/r',
  '/safelink',
];
/** Short links: the address is one specific link (each X post gets its own t.co address). */
const SHORT_HOSTS = new Set([
  't.co',
  'lnkd.in',
  'bit.ly',
  'buff.ly',
  'ow.ly',
  'tinyurl.com',
  'dub.sh',
  'rebrand.ly',
  'youtu.be',
  'fb.me',
  'pin.it',
  'mailchi.mp',
  'ift.tt',
  'cutt.ly',
  'is.gd',
  't.ly',
]);

/**
 * What we know about this row: tracked = one of the site's own links · page = the exact page · short = a
 * platform's short link · site = only the website (the page was hidden) · app = an Android app · in_app =
 * inside an app's browser · tag = a tag on the link · click = an id the platform put on the link · direct =
 * no clue at all
 */
export type SourceKind = 'tracked' | 'page' | 'short' | 'site' | 'app' | 'in_app' | 'tag' | 'click' | 'direct';

export interface SourceRow {
  key: string;
  kind: SourceKind;
  source: string;
  channel: string;
  host: string;
  path: string;
  /** a link to open, when there is one */
  url: string;
  campaign: string;
  tracked: { id: string; label: string; short: string } | null;
  landing: string;
  visitors: number;
  revenue: number;
  first_seen: number;
  last_seen: number;
  /** first visit from this place ever happened in the period */
  new: boolean;
  /** people in the days these are held against; missing when nobody was counting for all of them */
  before?: number;
}

export interface PlatformRow {
  source: string;
  channel: string;
  visitors: number;
  revenue: number;
  places: number;
  new_places: number;
  before?: number;
}

export function kindOf(r: {
  how: string;
  rhost: string;
  rpath: string;
  lid: string;
  camp: string;
  chan: string;
}): SourceKind {
  const how = r.how as SourceVia;
  if (r.lid && (how === 'link' || !how)) return 'tracked';
  if (how === 'app') return 'app';
  if (r.rhost) return r.rpath ? (SHORT_HOSTS.has(r.rhost) ? 'short' : 'page') : 'site';
  if (how === 'in_app') return 'in_app';
  if (how === 'click_id') return 'click';
  if (how === 'tag' || r.camp) return 'tag';
  return r.chan === 'direct' ? 'direct' : 'tag';
}

/** `then`: the days these are held against. Each place then also says how many people it sent in them. */
export async function sourcesReport(site: Site, from: Date, to: Date, limit = 300, then?: { from: Date; to: Date }) {
  const hist = Math.min(to.getTime() - 400 * DAY, then?.from.getTime() ?? Infinity);
  const params = {
    site: site.id,
    from: chTime(from),
    to: chTime(to),
    hist: chTime(hist),
    redirects: REDIRECT_PATHS,
    limit,
    ...(then ? { was_from: chTime(then.from), was_to: chTime(then.to) } : {}),
  };
  const inPeriod = "ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}";
  const counted = `uniqIf(visitor_id, ${OPENED_PAGE} AND ts >= {from:DateTime64(3, 'UTC')}) AS v, sumIf(revenue, type = 'revenue' AND ts >= {from:DateTime64(3, 'UTC')}) AS rev,
              ${then ? `uniqIf(visitor_id, ${OPENED_PAGE} AND ts >= {was_from:DateTime64(3, 'UTC')} AND ts < {was_to:DateTime64(3, 'UTC')})` : '0'} AS was`;
  const before = (r: { was: number }) => (then ? { before: Number(r.was) } : {});
  const where = `site_id = {site:String} AND channel != 'internal' AND ts >= {hist:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`;
  const [rows, platforms, channels, totals] = await Promise.all([
    query<{
      src: string;
      chan: string;
      rhost: string;
      rpath: string;
      lid: string;
      camp: string;
      how: string;
      landing: string;
      v: number;
      rev: number;
      was: number;
      first_ms: number;
      last_ms: number;
    }>(
      // A tracked link is one place, wherever the click happened to come from.
      `SELECT source AS src, channel AS chan, if(link_id != '', '', referrer_host) AS rhost,
              if(link_id != '' OR referrer_path IN {redirects:Array(String)}, '', referrer_path) AS rpath,
              link_id AS lid, utm_campaign AS camp, anyLast(via) AS how, anyHeavyIf(entry_path, entry_path != '') AS landing,
              ${counted},
              toUnixTimestamp64Milli(min(ts)) AS first_ms, toUnixTimestamp64Milli(max(ts)) AS last_ms
       FROM ${EVENTS} WHERE ${where}
       GROUP BY src, chan, rhost, rpath, lid, camp
       HAVING v > 0 OR rev > 0
       -- Equal rows in the same order every time (the screenshot check saw two swap places between loads).
       ORDER BY v DESC, rev DESC, src, chan, rhost, rpath, lid, camp
       LIMIT {limit:UInt32}`,
      params,
    ),
    query<{ src: string; chan: string; v: number; rev: number; was: number }>(
      `SELECT source AS src, anyHeavy(channel) AS chan, ${counted} FROM ${EVENTS} WHERE ${where} GROUP BY src HAVING v > 0 OR rev > 0 ORDER BY v DESC, rev DESC, src LIMIT 120`,
      params,
    ),
    query<{ chan: string; v: number; rev: number; was: number }>(
      `SELECT channel AS chan, ${counted} FROM ${EVENTS} WHERE ${where} GROUP BY chan HAVING v > 0 OR rev > 0 ORDER BY v DESC, chan`,
      params,
    ),
    query<{ v: number; rev: number; direct: number }>(
      `SELECT uniqIf(visitor_id, ${OPENED_PAGE}) AS v, ${NET_REVENUE} AS rev, uniqIf(visitor_id, ${OPENED_PAGE} AND channel = 'direct') AS direct
       FROM ${EVENTS} WHERE site_id = {site:String} AND channel != 'internal' AND ${inPeriod}`,
      params,
    ),
  ]);

  const list: SourceRow[] = rows.map((r) => {
    const kind = kindOf(r);
    const link = r.lid ? getLink(r.lid) : null;
    const isWeb = kind === 'page' || kind === 'short' || kind === 'site';
    return {
      key: `${r.src}|${r.rhost}|${r.rpath}|${r.lid}|${r.camp}`,
      kind,
      source: r.src || (kind === 'direct' ? 'Direct' : r.rhost),
      channel: r.chan,
      host: r.rhost,
      path: r.rpath,
      url: isWeb ? `https://${r.rhost}${r.rpath}` : '',
      campaign: r.camp,
      tracked: link ? { id: link.id, label: link.label, short: shortUrl(link) } : null,
      landing: r.landing,
      visitors: Number(r.v),
      revenue: Math.round(Number(r.rev) * 100) / 100,
      first_seen: Number(r.first_ms),
      last_seen: Number(r.last_ms),
      new: Number(r.first_ms) >= from.getTime(),
      ...before(r),
    };
  });

  const placeCount = new Map<string, { places: number; fresh: number }>();
  for (const r of list) {
    const c = placeCount.get(r.source) ?? { places: 0, fresh: 0 };
    c.places++;
    if (r.new) c.fresh++;
    placeCount.set(r.source, c);
  }

  const t = totals[0];
  return {
    total: {
      visitors: Number(t?.v ?? 0),
      revenue: Math.round(Number(t?.rev ?? 0) * 100) / 100,
      direct: Number(t?.direct ?? 0),
    },
    channels: channels.map((c) => ({
      channel: c.chan,
      visitors: Number(c.v),
      revenue: Math.round(Number(c.rev) * 100) / 100,
      ...before(c),
    })),
    platforms: platforms.map(
      (p): PlatformRow => ({
        source: p.src || 'Direct',
        channel: p.chan,
        visitors: Number(p.v),
        revenue: Math.round(Number(p.rev) * 100) / 100,
        places: placeCount.get(p.src || 'Direct')?.places ?? 0,
        new_places: placeCount.get(p.src || 'Direct')?.fresh ?? 0,
        ...before(p),
      }),
    ),
    rows: list,
  };
}
