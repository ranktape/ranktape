import { freeHostOf, hidesFromGoogle } from '@ranktape/engine';
import { classifyTraffic, detectBot, readCampaign } from '@ranktape/shared';
import { db, getSite, hostAllowed, updateSite, type Site } from '../db/app';
import { BOT_INFO_URL, safeFetch } from '../growth/safe-fetch';
import { sha256Hex } from '../lib/crypto';
import { wordsOf } from './words';

/**
 * A site's other addresses. Our script on a page says which site it belongs to (data-site). When it sends a
 * hit from an address that is not that site, the hit is refused (ingest/collect.ts, reason 'host') and looked
 * into here. Either someone copied the page, script and all, or the address is the owner's: an app made with
 * AI starts at its host's free address (x.lovable.app), and moves when its owner buys a domain.
 *
 * What it is comes from what the site itself does (`kinOf`). Only its owner can make its first address send
 * people to another one, so that is proof: visits there count from then on. Without proof we ask.
 *
 * Only what we can prove is shown: a browser sent it (its Origin says the same address), not a robot, not a
 * translator or an archive; then we open that page ourselves and it really carries this site's script. No
 * outside service, and nothing for the visitor to wait for: hits are counted in memory and written once a
 * minute.
 */

/**
 * moved: the site's own address leads there, so it is the owner's and its visits count. maybe: a domain
 * nobody has spoken for, running the tag of a site that is still at a free address. spare: a host's free
 * address, most likely the owner's own app. copy: anything else. mine and theirs are the owner's own word.
 */
type CopyStatus = 'new' | 'copy' | 'unverified' | 'mine' | 'moved' | 'maybe' | 'spare' | 'theirs';
/**
 * What a spare address says to Google: list my main address (points), don't list me (hidden), or nothing
 * (open).
 */
export type Tells = '' | 'points' | 'hidden' | 'open';

export interface SiteCopy {
  host: string;
  /** the page the hit came from (no query) */
  page: string;
  first_seen: number;
  last_seen: number;
  /** pages opened there */
  hits: number;
  /** of those, by people who came from a search or an AI answer */
  found: number;
  tells: Tells;
  /** different addresses that sent hits, roughly */
  people: number;
  status: CopyStatus;
  checked_at: number;
}

const MIN = 60_000;
const DAY = 86_400_000;
/** Addresses noted per site at most; more are dropped until the next minute. */
const PER_SITE = 30;
/** Entries held in memory for the whole server. */
const MAX_HELD = 5_000;
const UA = `RankTapeCopyCheck/1.0 (+${BOT_INFO_URL})`;

/** Places that show a site's own page under their address: a translation, an archive, a cache, an AMP viewer. */
const NOT_COPIES = [
  /(^|\.)translate\.goog$/,
  /(^|\.)googleusercontent\.com$/,
  /(^|\.)ampproject\.org$/,
  /(^|\.)ampproject\.net$/,
  /^web\.archive\.org$/,
  /^(www\.)?archive\.(org|ph|is|li|today|vn|md)$/,
  /(^|\.)translatoruser[-.a-z]*\.(com|net)$/,
  /(^|\.)microsofttranslator\.com$/,
  /(^|\.)bing\.com$/,
  /(^|\.)bingj\.com$/,
  /(^|\.)yandex\.(net|ru|com)$/,
  /(^|\.)baidu\.com$/,
  /(^|\.)webcache\./,
];

export function maybeCopy(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253 || !h.includes('.')) return false;
  if (/^\d+(\.\d+){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return false;
  if (/(^|\.)(localhost|local|test|internal|lan|home|example|invalid)$/.test(h)) return false;
  return !NOT_COPIES.some((re) => re.test(h));
}

interface Held {
  siteId: string;
  host: string;
  page: string;
  first: number;
  last: number;
  hits: number;
  found: number;
  people: Set<string>;
}

const held = new Map<string, Held>();
const perSite = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
let due = 0;
/** Addresses this server has met already: only the first page opened on a new one is looked into in a hurry. */
const met = new Set<string>();
const SOON = 2_000;

const bare = (host: string) =>
  host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
const hostOf = (url: string | undefined, from?: string): string => bare(URL.parse(url ?? '', from)?.hostname ?? '');

function flushIn(ms: number): void {
  if (timer && due <= Date.now() + ms) return;
  if (timer) clearTimeout(timer);
  due = Date.now() + ms;
  timer = setTimeout(() => {
    timer = null;
    void flushCopies().catch((e) => console.error('[copies] flush', (e as Error).message));
  }, ms);
  (timer as { unref?: () => void }).unref?.();
}

/**
 * A hit came from an address that isn't the site. Never waits and never throws: it only counts, and only
 * pages opened (`type`), sent by a browser from that very page.
 */
export function noteCopy(
  site: Site,
  page: string,
  ctx: { origin: string | undefined; ua: string; ip: string; now: number; type?: string; referrer?: string },
): void {
  if (ctx.type && ctx.type !== 'pageview') return;
  let url: URL;
  let origin: URL;
  try {
    url = new URL(page);
    origin = new URL(ctx.origin ?? '');
  } catch {
    return;
  }
  // A browser says where the hit came from; a script on a server usually doesn't, or says something else.
  if (origin.hostname !== url.hostname) return;
  const host = bare(url.hostname);
  if (!maybeCopy(host) || detectBot(ctx.ua).isBot) return;
  const key = `${site.id}|${host}`;
  let h = held.get(key);
  if (!h) {
    if (held.size >= MAX_HELD || (perSite.get(site.id) ?? 0) >= PER_SITE) return;
    h = { siteId: site.id, host, page: '', first: ctx.now, last: ctx.now, hits: 0, found: 0, people: new Set() };
    held.set(key, h);
    perSite.set(site.id, (perSite.get(site.id) ?? 0) + 1);
  }
  h.page = `${url.protocol}//${url.host}${url.pathname}`.slice(0, 600);
  h.last = ctx.now;
  h.hits++;
  if (
    ctx.referrer &&
    /^(organic_search|ai_search)$/.test(
      classifyTraffic({ referrer: ctx.referrer, pageHost: url.hostname, ...campaignOf(url) }).channel,
    )
  )
    h.found++;
  if (h.people.size < 50) h.people.add(sha256Hex(`${ctx.ip}|${ctx.ua}`).slice(0, 12));
  // A site at a free address, and its tag on a new domain: its owner is most likely looking at their new home
  // right now.
  const first = !met.has(key);
  if (met.size > MAX_HELD) met.clear();
  met.add(key);
  flushIn(first && freeHostOf(bare(site.domain)) && !freeHostOf(host) ? SOON : MIN);
}

const campaignOf = (url: URL) => {
  const c = readCampaign(url);
  return { utm: c.utm, click: c.click, affiliate: c.affiliate };
};

/** Write what was counted, then check the addresses we haven't checked yet. */
export async function flushCopies(now = Date.now(), open: Opener = openPage): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const rows = [...held.values()];
  held.clear();
  perSite.clear();
  if (rows.length) {
    await db.insertMany(
      'site_copies',
      [
        'site_id',
        'host',
        'page',
        'first_seen',
        'last_seen',
        'hits',
        'found',
        'people',
        'status',
        'checked_at',
        'told_at',
      ],
      rows.map((h) => [h.siteId, h.host, h.page, h.first, h.last, h.hits, h.found, h.people.size, 'new', 0, 0]),
      `(site_id, host) DO UPDATE SET page = excluded.page, last_seen = GREATEST(site_copies.last_seen, excluded.last_seen),
         hits = site_copies.hits + excluded.hits, found = site_copies.found + excluded.found, people = GREATEST(site_copies.people, excluded.people)`,
    );
  }
  await checkCopies(now, open);
}

/** `url` is where it ended up, `robots` its X-Robots-Tag. */
type Opener = (url: string) => Promise<{ status: number; text: string; url?: string; robots?: string } | null>;

const openPage: Opener = async (url) => {
  try {
    const r = await safeFetch(url, {
      timeoutMs: 8_000,
      maxBytes: 1_500_000,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
    });
    return { status: r.status, text: r.text, url: r.url, robots: r.headers.get('x-robots-tag') ?? '' };
  } catch (e) {
    console.warn('[copies] could not open', new URL(url).hostname, (e as Error).message);
    return null;
  }
};

let onProven: ((siteId: string) => Promise<void>) | null = null;
export function whenProven(fn: typeof onProven): void {
  onProven = fn;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does this page carry this site's script? Its tag names the site in data-site, by address (today's or one it
 * had) or by id.
 */
export function carriesScript(
  html: string,
  site: Pick<Site, 'id' | 'domain'> & { settings?: Site['settings'] },
): boolean {
  const ids = [site.domain.toLowerCase().replace(/^www\./, ''), ...(site.settings?.movedFrom ?? []), site.id]
    .map(escapeRe)
    .join('|');
  return new RegExp(`<script\\b[^>]*\\bdata-site\\s*=\\s*["']?(?:www\\.)?(?:${ids})["'\\s/>]`, 'i').test(
    html.slice(0, 1_500_000),
  );
}

/**
 * Does the site's own address send people to this one, or name it as the main one? Only the site's owner can
 * make it do that.
 */
function leadsTo(domain: string, host: string, front: Awaited<ReturnType<Opener>>): boolean {
  if (!front || front.status >= 400) return false;
  const end = front.url ? hostOf(front.url) : bare(domain);
  if (end === host) return true;
  return end === bare(domain) && hostOf(wordsOf(front.text).canonical, `https://${domain}/`) === host;
}

/** What another address running this site's tag is to the site. */
function kinOf(domain: string, host: string, leads: boolean): 'moved' | 'spare' | 'maybe' | 'copy' {
  if (leads) return 'moved';
  if (freeHostOf(host)) return 'spare';
  return freeHostOf(bare(domain)) ? 'maybe' : 'copy';
}

function tellsOf(domain: string, page: { text: string; robots?: string }, at: string): Tells {
  const w = wordsOf(page.text);
  if (hidesFromGoogle(w.robots) || hidesFromGoogle(page.robots ?? '')) return 'hidden';
  return hostOf(w.canonical, at) === bare(domain) ? 'points' : 'open';
}

/** Visits at this address count for the site from now on, or no longer. */
async function countHere(siteId: string, host: string, on: boolean): Promise<void> {
  const site = getSite(siteId);
  if (!site || hostAllowed(site, host) === on) return;
  const others = (site.settings.allowedHosts ?? []).filter((h) => bare(h) !== host);
  await updateSite(siteId, { settings: { ...site.settings, allowedHosts: on ? [...others, host] : others } });
}

/**
 * Open each address not checked yet (and each unproven one again after a day), a few per round for the whole
 * server. Two servers never check the same one: the first to move its time takes it.
 */
async function checkCopies(now = Date.now(), open: Opener = openPage, max = 5): Promise<number> {
  const due = await db.all<{
    site_id: string;
    host: string;
    page: string;
    status: CopyStatus;
    checked_at: number;
    domain: string;
  }>(
    `SELECT c.site_id, c.host, c.page, c.status, c.checked_at, s.domain FROM site_copies c JOIN sites s ON s.id = c.site_id
     WHERE s.deleted_at IS NULL AND (c.status = 'new' OR (c.status IN ('unverified', 'copy', 'spare', 'maybe') AND c.checked_at < ?))
     ORDER BY c.checked_at LIMIT ?`,
    now - DAY,
    max,
  );
  let done = 0;
  /** Each site's own front page, opened once a round. */
  const fronts = new Map<string, ReturnType<Opener>>();
  const frontOf = (domain: string) => {
    const known = fronts.get(domain) ?? open(`https://${domain}/`);
    fronts.set(domain, known);
    return known;
  };
  for (const d of due) {
    const claimed = await db.run(
      'UPDATE site_copies SET checked_at = ? WHERE site_id = ? AND host = ? AND checked_at = ?',
      now,
      d.site_id,
      d.host,
      Number(d.checked_at),
    );
    if (!claimed.changes) continue;
    const page = await open(d.page || `https://${d.host}/`);
    const proven = Boolean(
      page &&
        page.status === 200 &&
        carriesScript(page.text, getSite(d.site_id) ?? { id: d.site_id, domain: d.domain }),
    );
    const leads = leadsTo(d.domain, d.host, await frontOf(d.domain));
    // Where the site's own address leads is proof by itself: the tag there may come from a tag manager, or
    // the page may keep us out.
    const kin = leads || proven ? kinOf(d.domain, d.host, leads) : d.status === 'new' ? 'unverified' : d.status;
    const tells = kin === 'spare' && proven ? tellsOf(d.domain, page!, d.page || `https://${d.host}/`) : null;
    // The owner may have answered while we were looking: their word stays.
    const said = await db.run(
      `UPDATE site_copies SET status = ?, tells = COALESCE(?, tells) WHERE site_id = ? AND host = ? AND status NOT IN ('mine', 'theirs')`,
      kin,
      tells,
      d.site_id,
      d.host,
    );
    if (said.changes && kin === 'moved') await countHere(d.site_id, d.host, true);
    if (said.changes && kin !== d.status && (kin === 'copy' || kin === 'moved' || kin === 'maybe'))
      await onProven?.(d.site_id).catch((e) => console.error('[copies] alert', (e as Error).message));
    done++;
  }
  return done;
}

const ROW = 'host, page, first_seen, last_seen, hits, found, tells, people, status, checked_at';
const rowOf = (r: SiteCopy): SiteCopy => ({
  ...r,
  first_seen: Number(r.first_seen),
  last_seen: Number(r.last_seen),
  hits: Number(r.hits),
  found: Number(r.found),
  people: Number(r.people),
  checked_at: Number(r.checked_at),
});

export async function copiesOf(siteId: string): Promise<SiteCopy[]> {
  return (
    await db.all<SiteCopy>(`SELECT ${ROW} FROM site_copies WHERE site_id = ? ORDER BY last_seen DESC LIMIT 100`, siteId)
  ).map(rowOf);
}

/**
 * The owner's word on an address: theirs, or not. A domain that is theirs has its visits counted from now on;
 * a spare free address (a preview, a test) is only taken off the list, since counting it would mix their own
 * visits in.
 */
export async function markMine(siteId: string, host: string, mine: boolean): Promise<boolean> {
  const row = await db.get<{ status: CopyStatus }>(
    'SELECT status FROM site_copies WHERE site_id = ? AND host = ?',
    siteId,
    host,
  );
  if (!row) return false;
  await db.run(
    'UPDATE site_copies SET status = ? WHERE site_id = ? AND host = ?',
    mine ? 'mine' : 'theirs',
    siteId,
    host,
  );
  if (!mine) await countHere(siteId, host, false);
  else if (row.status === 'maybe') await countHere(siteId, host, true);
  return true;
}

export async function copyNews(siteId: string, now = Date.now()): Promise<SiteCopy[]> {
  const rows = await db.all<SiteCopy>(
    `SELECT ${ROW} FROM site_copies WHERE site_id = ? AND status IN ('copy', 'moved', 'maybe') AND told_at = 0 LIMIT 5`,
    siteId,
  );
  for (const r of rows)
    await db.run('UPDATE site_copies SET told_at = ? WHERE site_id = ? AND host = ?', now, siteId, r.host);
  return rows.map(rowOf);
}

/** Tests. */
export function heldCopies(): number {
  return held.size;
}
