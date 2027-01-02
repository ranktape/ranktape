import type { EarthSettings, Site, WidgetSettings } from '../db/app';
import type { Performance } from '@ranktape/engine/performance';
import { EVENTS, query } from '../db/clickhouse';
import { config } from '../config';
import { globSet } from '../lib/glob';
import { onlineHues, onlineOnPath, recentFeed, stats } from '../live/live';
import { PUBLIC_KEY_RE, recExtra } from '../rec/rec';
import { tell } from '../lib/fellback';

export const EARTH_RANGES = ['30m', '1d', '2d', '3d', '30d', '60d'] as const;

/**
 * What the owner switched on, for the tracker that's already on their website: it loads these itself, so
 * turning the Earth or the live bubble on in the dashboard is all it takes. Nothing else to paste.
 */
/**
 * `base` is the address the site's tag came from: a page that only lets that address in must get the rest
 * from it too.
 */
export function extrasFor(
  site: Site,
  base = config.appUrl,
): {
  earth?: { src: string; key: string };
  live?: { src: string; key: string };
  rec?: NonNullable<ReturnType<typeof recExtra>>;
  id?: { src: string; key: string };
} {
  const w = widgetSettings(site);
  const rec = recExtra(site, base);
  // The owner's key, whether or not recordings are on: a signed-in user is locked with it in their own
  // browser.
  const key = site.settings.rec?.key ?? '';
  return {
    ...(PUBLIC_KEY_RE.test(key) ? { id: { src: `${base}/js/id.js`, key } } : {}),
    ...(w.earth.enabled ? { earth: { src: `${base}/js/earth.js`, key: site.public_key } } : {}),
    ...(w.enabled ? { live: { src: `${base}/js/live.js`, key: site.public_key } } : {}),
    ...(rec ? { rec } : {}),
  };
}

/**
 * The "live visitors" trust widget customers can show on their own websites.
 *
 * Honest by design (and so it stays legal under India's Dark Patterns Guidelines 2023 and the US FTC rules on
 * fake social proof):
 *  - numbers come straight from RankTape's live data; the site owner can't type a number in
 *  - no padding, no fake "minimum" counts; owners may only HIDE the widget below a threshold
 *  - recent activity is real events only, anonymized ("Someone in Pune"), never names or emails
 *  - every widget links to a public "Verified by RankTape" page explaining how numbers are counted
 */
export const WIDGET_DEFAULTS: WidgetSettings = {
  enabled: false,
  scope: 'site',
  minOnline: 1,
  position: 'bottom-left',
  theme: 'auto',
  accent: '#16a34a',
  showRecent: false,
  recentEvents: {},
  place: 'city',
  showOnMobile: true,
  textSite: '{n} {people} {are} on this site right now',
  textPage: '{n} {people} {are} viewing this page',
  hidePaths: [],
  earth: { enabled: false, style: 'globe', theme: 'light', spot: 'tag', minVisitors: 0, range: '30m' },
};

export function widgetSettings(site: Site): WidgetSettings {
  const saved = site.settings.widget ?? {};
  const earth = { ...WIDGET_DEFAULTS.earth, ...(saved.earth ?? {}) };
  if ((earth.style as string) === 'button') earth.style = 'globe';
  return { ...WIDGET_DEFAULTS, ...saved, earth };
}

export type WidgetPatch = Partial<Omit<WidgetSettings, 'earth'>> & { earth?: Partial<EarthSettings> };

/** Validate settings coming from the dashboard. */
export function cleanWidgetSettings(input: WidgetPatch): WidgetPatch {
  const out: WidgetPatch = {};
  if (input.earth && typeof input.earth === 'object') {
    const e = input.earth;
    const earth: Partial<EarthSettings> = {};
    if (e.enabled !== undefined) earth.enabled = Boolean(e.enabled);
    if (e.style === 'card' || e.style === 'globe') earth.style = e.style;
    if (e.spot === 'tag' || e.spot === 'corner') earth.spot = e.spot;
    if (e.theme && ['auto', 'light', 'dark'].includes(e.theme)) earth.theme = e.theme;
    if (e.minVisitors !== undefined)
      earth.minVisitors = Math.max(0, Math.min(1000, Math.round(Number(e.minVisitors) || 0)));
    if (e.range && (EARTH_RANGES as readonly string[]).includes(e.range)) earth.range = e.range;
    out.earth = earth;
  }
  if (input.enabled !== undefined) out.enabled = Boolean(input.enabled);
  if (input.dp !== undefined) out.dp = Boolean(input.dp);
  if (input.scope === 'site' || input.scope === 'page') out.scope = input.scope;
  if (input.minOnline !== undefined)
    out.minOnline = Math.max(1, Math.min(1000, Math.round(Number(input.minOnline) || 1)));
  if (input.position && ['bottom-left', 'bottom-right', 'top-left', 'top-right'].includes(input.position))
    out.position = input.position;
  if (input.theme && ['auto', 'light', 'dark'].includes(input.theme)) out.theme = input.theme;
  if (input.accent && /^#[0-9a-fA-F]{6}$/.test(input.accent)) out.accent = input.accent;
  if (input.showRecent !== undefined) out.showRecent = Boolean(input.showRecent);
  if (input.recentEvents && typeof input.recentEvents === 'object') {
    out.recentEvents = Object.fromEntries(
      Object.entries(input.recentEvents)
        .slice(0, 10)
        .map(([k, v]) => [String(k).slice(0, 120), String(v).replace(/[<>]/g, '').slice(0, 60)]),
    );
  }
  if (input.place && ['city', 'country', 'none'].includes(input.place)) out.place = input.place;
  if (input.showOnMobile !== undefined) out.showOnMobile = Boolean(input.showOnMobile);
  for (const k of ['textSite', 'textPage'] as const) {
    if (input[k] !== undefined) {
      const t = String(input[k]).replace(/[<>]/g, '').slice(0, 80);
      // The real number must always be shown.
      if (!t.includes('{n}')) throw new Error('Widget text must include {n}, the live number.');
      out[k] = t;
    }
  }
  if (Array.isArray(input.hidePaths)) out.hidePaths = input.hidePaths.map((p) => String(p).slice(0, 200)).slice(0, 20);
  return out;
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code: string): string {
  try {
    return code ? (regionNames.of(code) ?? code) : '';
  } catch {
    return code;
  }
}

function place(w: WidgetSettings, city: string, country: string): string {
  if (w.place === 'none' || !country) return '';
  const c = countryName(country);
  return w.place === 'city' && city ? `${city}, ${c}` : c;
}

export function fill(template: string, n: number): string {
  return template
    .replace(/\{n\}/g, n.toLocaleString('en-US'))
    .replace(/\{people\}/g, n === 1 ? 'person' : 'people')
    .replace(/\{are\}/g, n === 1 ? 'is' : 'are');
}

interface Recent {
  text: string;
  place: string;
  ago: number;
}

const dbRecent = new Map<
  string,
  { at: number; rows: Array<{ ts: number; name: string; country: string; city: string }> }
>();

/** Recent qualifying events from the database (covers quiet sites and restarts). Cached 60 s. */
async function recentFromDb(
  site: Site,
  names: string[],
): Promise<Array<{ ts: number; name: string; country: string; city: string }>> {
  const key = site.id + '|' + names.join(',');
  const hit = dbRecent.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.rows;
  let rows: Array<{ ts: number; name: string; country: string; city: string }> = [];
  try {
    rows = await query(
      `SELECT toUnixTimestamp64Milli(ts) AS ts, name, country, city FROM ${EVENTS}
       WHERE site_id = {site:String} AND type IN ('event', 'revenue') AND name IN {names:Array(String)} AND ts > now() - INTERVAL 2 DAY
       ORDER BY ts DESC LIMIT 8`,
      { site: site.id, names },
    );
  } catch (e) {
    // The live feed still shows.
    tell('[widget] the last two days', site.domain, e);
  }
  dbRecent.set(key, { at: Date.now(), rows });
  return rows;
}

const cache = new Map<string, { at: number; body: unknown }>();

export async function widgetData(site: Site, path: string, now = Date.now()) {
  const w = widgetSettings(site);
  if (!w.enabled) return { enabled: false };
  const cleanPath = (path || '/').split('?')[0]!.slice(0, 300) || '/';
  const key = `${site.id}|${w.scope === 'page' ? cleanPath : '*'}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < 5000) return hit.body;

  const hidden = globSet(w.hidePaths)(cleanPath);
  const online = w.scope === 'page' ? onlineOnPath(site.id, cleanPath) : stats(site.id, now).online;
  let recent: Recent[] = [];
  const names = Object.keys(w.recentEvents);
  if (w.showRecent && names.length) {
    const live = recentFeed(site.id, ['event', 'revenue'], 2 * 86_400_000, now)
      .filter((f) => f.event && names.includes(f.event))
      .map((f) => ({ ts: f.at, name: f.event!, country: f.country, city: f.city }));
    const rows = live.length >= 3 ? live : [...live, ...(await recentFromDb(site, names))];
    const seen = new Set<string>();
    recent = rows
      .sort((a, b) => b.ts - a.ts)
      .filter((r) => {
        const k = `${r.ts}|${r.name}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 5)
      .map((r) => {
        const where = place(w, r.city, r.country);
        return {
          text: `Someone${where ? ' in ' + where : ''} ${w.recentEvents[r.name]}`,
          place: where,
          ago: Math.max(0, Math.round((now - r.ts) / 1000)),
        };
      });
  }
  const body = {
    enabled: true,
    show: !hidden && online >= w.minOnline,
    online,
    text: fill(w.scope === 'page' ? w.textPage : w.textSite, online),
    recent,
    hues: onlineHues(site.id, Math.min(online, 5)),
    position: w.position,
    theme: w.theme,
    accent: w.accent,
    mobile: w.showOnMobile,
    verified: `${config.appUrl}/verified/${encodeURIComponent(site.domain)}`,
    t: now,
  };
  cache.set(key, { at: now, body });
  if (cache.size > 20_000) cache.clear();
  return body;
}

/** A tiny live badge for places that don't run scripts (READMEs, docs). */
/** Where the badge with a site's Domain Performance is, and whether the owner has switched it on. */
export const badgeOf = (site: Site) => ({
  on: widgetSettings(site).dp === true,
  picture: `${config.appUrl}/w/${site.public_key}/dp.svg`,
  page: `${config.appUrl}/verified/${encodeURIComponent(site.domain)}`,
});

/**
 * "Domain Performance 34.2", and how far it grew when it did. Null: the owner hasn't switched it on, or it
 * can't be read now.
 */
export function dpBadge(p: Pick<Performance, 'dp' | 'grown'> | null): string {
  const label = 'Domain Performance';
  const up = p?.grown?.sure && p.grown.points > 0 ? p.grown.points.toFixed(1) : '';
  const value = p ? p.dp.toFixed(1) : '–';
  // How wide digits are at these sizes; a dot is half of one.
  const wide = (s: string, digit: number) => [...s].reduce((sum, c) => sum + (c === '.' ? digit / 2 : digit), 0);
  const lw = 130;
  const end = lw + wide(value, 7.9);
  const w = Math.round(end + (up ? 24 + wide(up, 7.2) : 0) + 11);
  const says = p
    ? `${label} ${value} of 100${up ? `, up ${up} in ${p.grown!.days} days` : ''}. Counted by RankTape.`
    : `${label}: no number right now`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="24" role="img" aria-label="${says}"><title>${says}</title>
<rect x=".5" y=".5" width="${w - 1}" height="23" rx="7" fill="#fff" stroke="#d5dce4"/>
<g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Verdana,sans-serif" font-size="12"><text x="10" y="16" fill="#4a5763" textLength="112">${label}</text><text x="${lw}" y="16" font-weight="700" font-size="13" fill="#0a0f14">${value}</text>${
    up
      ? `<path d="M${end + 10} 15.5l4-6 4 6z" fill="#0a7f4f"/><text x="${end + 22}" y="16" font-weight="600" fill="#0a7f4f">${up}</text>`
      : ''
  }</g></svg>`;
}

export function badgeSvg(online: number, label = 'online now'): string {
  const value = online.toLocaleString('en-US');
  const lw = 8 + label.length * 6.4;
  const vw = 22 + value.length * 7.4;
  const w = Math.round(lw + vw);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22" role="img" aria-label="${value} ${label}">
<title>${value} ${label} (live, verified by RankTape)</title>
<rect width="${w}" height="22" rx="11" fill="#0f172a"/><rect x="${lw}" width="${vw}" height="22" rx="11" fill="#16a34a"/>
<rect x="${lw}" width="12" height="22" fill="#16a34a"/>
<g font-family="-apple-system,Segoe UI,Roboto,Verdana,sans-serif" font-size="11.5" fill="#fff">
<text x="9" y="15">${label}</text><circle cx="${lw + 10}" cy="11" r="3.2" fill="#dcfce7"/><text x="${lw + 18}" y="15" font-weight="600">${value}</text></g></svg>`;
}
