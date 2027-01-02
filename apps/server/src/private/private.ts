import { BROWSER_UA, pageHides, parseRobots, type Fetcher } from '@ranktape/engine';
import type { ParsedUA } from '@ranktape/shared';
import { config } from '../config';
import { BOT_HITS, EVENTS, GSC, query } from '../db/clickhouse';
import { LATEST_READ } from '../gsc/fresh';
import { db, type Site } from '../db/app';
import { engineFetcher } from '../grow/fetcher';
import { hmac } from '../lib/crypto';
import type { Geo } from '../lib/http';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { tell } from '../lib/fellback';

/**
 * Private pages: the parts of a website only its owner should open (an admin panel, a back office, a staff
 * area).
 *
 * Three things happen for an address the owner names:
 *  1. Visits there are kept out of every public number, so the owner's own work never looks like traffic.
 *  2. Who opened it is remembered, by place and device only, and the owner is told when someone new does.
 *  3. On request we open the address the way a stranger would and say what a stranger gets, and whether anything
 *     gives the address away (robots.txt, the sitemap, search engines).
 *
 * This is a tripwire, not a lock: it sees what the tag on those pages reports. The lock is the website's own
 * sign-in.
 */

export const MOST_AREAS = 20;
const KEEP_PEOPLE = 400;
const KEEP_MS = 180 * 86_400_000;

const squeeze = (p: string): string => p.replace(/\/{2,}/g, '/');

/**
 * An address as the owner typed it (a path, or a whole link), made regular. Null when it can't be a private
 * area.
 */
export function cleanPrivatePath(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let p = input.trim();
  if (/^https?:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      return null;
    }
  }
  p = p.split(/[?#]/)[0]!;
  try {
    p = decodeURIComponent(p);
  } catch {}
  if (!p.startsWith('/')) p = '/' + p;
  p = squeeze(p);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  // "/" would hide the whole website from its own numbers.
  if (p.length < 2 || p.length > 200 || /[\s\u0000-\u001f*]/.test(p)) return null;
  return p;
}

const inside = (path: string, area: string): boolean => path === area || path.startsWith(area + '/');

const matchers = new Map<string, { key: string; match: (path: string) => string | null }>();
/**
 * The private area a path belongs to, or null. Upper and lower case count as the same address: many servers
 * answer "/Admin" with the same page as "/admin".
 */
export function privateArea(site: Site, path: string): string | null {
  const list = site.settings.privatePaths;
  if (!list?.length) return null;
  const key = list.join('\u0001');
  let m = matchers.get(site.id);
  if (!m || m.key !== key) {
    const lower = list.map((a) => a.toLowerCase());
    m = {
      key,
      match: (p) => {
        const x = squeeze(p).toLowerCase();
        for (let i = 0; i < lower.length; i++) if (inside(x, lower[i]!)) return list[i]!;
        return null;
      },
    };
    if (matchers.size > 2000) matchers.clear();
    matchers.set(site.id, m);
  }
  return m.match(path);
}

// who opened it

export interface PrivateVisit {
  site: Site;
  area: string;
  path: string;
  ip: string;
  ua: ParsedUA;
  geo: Geo;
  /** what the page answered, when the browser says (0 = not known) */
  status: number;
  now: number;
}

interface PrivatePerson {
  who: string;
  area: string;
  first_at: number;
  last_at: number;
  visits: number;
  /** visits where the page did open (it did not answer "not found" or "not allowed") */
  opened: number;
  country: string;
  region: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  last_path: string;
  /** nobody from this place on this kind of device had been seen here before */
  fresh: number;
  /** what the owner has been told about this one: 0 nothing, 1 "was turned away", 2 "opened it" */
  told: number;
}

/**
 * A scrambled mark for "this browser on this network", so the same person counts once. The address itself is
 * never kept, and the mark can't be turned back into it.
 */
const whoOf = (v: PrivateVisit): string =>
  hmac(config.appSecret, `private|${v.site.id}|${v.ip}|${v.ua.browser}|${v.ua.os}|${v.ua.device}`).slice(0, 20);
/** What "someone new" means: a place and a kind of device not seen here before. */
const kindOf = (v: { country: string; region: string; device: string; browser: string; os: string }): string =>
  [v.country, v.region, v.device, v.browser, v.os].join('|').toLowerCase();

/**
 * The kinds already seen per website. Filled from the database once, and only ever added to by
 * `notePrivateVisit`.
 */
const seenKinds = new Map<string, Promise<Set<string>>>();
function kindsOf(siteId: string): Promise<Set<string>> {
  let going = seenKinds.get(siteId);
  if (!going) {
    going = db
      .all<{
        country: string;
        region: string;
        device: string;
        browser: string;
        os: string;
      }>('SELECT DISTINCT country, region, device, browser, os FROM private_people WHERE site_id = ?', siteId)
      .then((rows) => new Set(rows.map(kindOf)));
    // A failed read is asked again next time, never remembered as "nobody was ever here".
    going.catch(() => seenKinds.delete(siteId));
    if (seenKinds.size > 5000) seenKinds.clear();
    seenKinds.set(siteId, going);
  }
  return going;
}
/** After anything else changes who is remembered (a website removed, people forgotten). */
export function forgetPrivate(siteId?: string): void {
  if (siteId) seenKinds.delete(siteId);
  else seenKinds.clear();
}

/** One page view inside a private area. Never part of the website's public numbers. */
export async function notePrivateVisit(v: PrivateVisit): Promise<void> {
  const place = {
    country: v.geo.country.slice(0, 2),
    region: v.geo.region.slice(0, 80),
    device: v.ua.device,
    browser: v.ua.browser,
    os: v.ua.os,
  };
  const known = await kindsOf(v.site.id);
  const kind = kindOf(place);
  const fresh = known.has(kind) ? 0 : 1;
  known.add(kind);
  const opened = v.status >= 400 ? 0 : 1;
  await db.run(
    `INSERT INTO private_people (site_id, who, area, first_at, last_at, visits, opened, country, region, city, device, browser, os, last_path, fresh, told)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT (site_id, who) DO UPDATE SET last_at = excluded.last_at, visits = private_people.visits + 1, opened = private_people.opened + excluded.opened,
       area = excluded.area, city = excluded.city, last_path = excluded.last_path`,
    v.site.id,
    whoOf(v),
    v.area,
    v.now,
    v.now,
    opened,
    place.country,
    place.region,
    v.geo.city.slice(0, 80),
    place.device,
    place.browser,
    place.os,
    v.path.slice(0, 300),
    fresh,
  );
  // A ping for screens open on this site: they ask again, where only the owner can read who it was. It
  // carries no address and no person, so a team member who can't see private pages learns nothing from it.
  publish(v.site.id, 'private', null);
  // Someone new is rare: a good moment to let the oldest go.
  if (fresh) await prunePrivate(v.site.id, v.now);
}

async function prunePrivate(siteId: string, now: number): Promise<void> {
  await db.run(
    'DELETE FROM private_people WHERE site_id = ? AND (last_at < ? OR who NOT IN (SELECT who FROM private_people WHERE site_id = ? ORDER BY last_at DESC LIMIT ?))',
    siteId,
    now - KEEP_MS,
    siteId,
    KEEP_PEOPLE,
  );
}

export async function privatePeople(siteId: string, now = Date.now(), days = 90): Promise<PrivatePerson[]> {
  return db.all<PrivatePerson>(
    'SELECT * FROM private_people WHERE site_id = ? AND last_at > ? ORDER BY last_at DESC LIMIT 200',
    siteId,
    now - days * 86_400_000,
  );
}

/** A website was removed, or stopped watching an address: what was remembered about it goes too. */
export async function dropPrivate(siteId: string, area?: string): Promise<void> {
  if (area) await db.run('DELETE FROM private_people WHERE site_id = ? AND area = ?', siteId, area);
  else await db.run('DELETE FROM private_people WHERE site_id = ?', siteId);
  await db.run(
    area ? 'DELETE FROM private_checks WHERE site_id = ? AND path = ?' : 'DELETE FROM private_checks WHERE site_id = ?',
    ...(area ? [siteId, area] : [siteId]),
  );
  forgetPrivate(siteId);
}

const DEVICE: Record<string, string> = { desktop: 'computer', mobile: 'phone', tablet: 'tablet' };
export function describePerson(
  p: Pick<PrivatePerson, 'country' | 'region' | 'city' | 'device' | 'browser' | 'os'>,
): string {
  let country = p.country;
  try {
    country = (p.country && new Intl.DisplayNames(['en'], { type: 'region' }).of(p.country.toUpperCase())) || p.country;
  } catch {}
  const where = [p.city || p.region, country].filter(Boolean).join(', ');
  const what = [p.browser, p.os].filter(Boolean).join(' on ');
  const on = DEVICE[p.device] ? `a ${DEVICE[p.device]}` : '';
  return [what || 'A browser', [on, where ? `in ${where}` : ''].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/**
 * What the owner hasn't been told yet: someone new opened a private page, or was turned away from one. Each
 * is said once; "was turned away" is said again as "opened it" if the same one later gets in.
 */
export async function privateNews(
  site: Site,
): Promise<Array<{ title: string; text: string; data: Record<string, unknown> }>> {
  const rows = await db.all<PrivatePerson>(
    'SELECT * FROM private_people WHERE site_id = ? AND fresh = 1 AND ((opened > 0 AND told < 2) OR (opened = 0 AND told < 1)) ORDER BY last_at LIMIT 10',
    site.id,
  );
  const out = [];
  for (const p of rows) {
    const got = p.opened > 0;
    await db.run('UPDATE private_people SET told = ? WHERE site_id = ? AND who = ?', got ? 2 : 1, site.id, p.who);
    out.push({
      title: got ? `Someone new opened ${p.area}` : `Someone was turned away from ${p.area}`,
      text: got
        ? `${describePerson(p)}.\nIf that was you or your team, there is nothing to do. If not, change your passwords and look at who can sign in.`
        : `${describePerson(p)}.\nThe page did not open for them. Someone knows this address.`,
      data: {
        area: p.area,
        opened: got,
        country: p.country,
        city: p.city,
        device: p.device,
        browser: p.browser,
        os: p.os,
      },
    });
  }
  return out;
}

// what a stranger gets

/**
 * How often Google showed an address under a private area in 28 days (from the owner's own Search Console
 * data).
 */
export const SHOWN_SQL = `SELECT sum(impressions) AS n FROM ${GSC} FINAL WHERE site_id = {site:String} AND date >= today() - 28 AND (lower(path(page)) = {a:String} OR startsWith(lower(path(page)), {b:String})) AND ${LATEST_READ}`;
/** Which search and AI companies read an address under a private area in 30 days. */
const READS_SQL = `SELECT org, count() AS n FROM ${BOT_HITS} WHERE site_id = {site:String} AND ts >= now() - INTERVAL 30 DAY AND (lower(path) = {a:String} OR startsWith(lower(path), {b:String})) GROUP BY org ORDER BY n DESC LIMIT 5`;

/**
 * `hidden`: a stranger is told there is nothing here. `locked`: refused. `sign-in`: sent to, or shown, a
 * sign-in. `open`: a stranger gets a page. `unknown`: we could not tell, and say so.
 */
export type Door = 'hidden' | 'locked' | 'sign-in' | 'open' | 'unknown';
interface PrivateFinding {
  id: 'door' | 'search' | 'robots' | 'sitemap' | 'google' | 'crawlers';
  state: 'good' | 'bad' | 'unknown';
  line: string;
  /** what to change, for the owner's AI or developer */
  fix?: string;
}
export interface PrivateCheck {
  path: string;
  at: number;
  door: Door;
  /** what the address answered to a stranger (0 = no answer) */
  status: number;
  findings: PrivateFinding[];
}

const underArea = (address: string, area: string): boolean => {
  try {
    return inside(
      squeeze(decodeURIComponent(new URL(address, 'https://x').pathname))
        .toLowerCase()
        .replace(/(.)\/$/, '$1'),
      area.toLowerCase(),
    );
  } catch {
    return false;
  }
};

/** The addresses a sitemap lists: read as plain text between <loc> and </loc>, never run or followed blindly. */
function locs(xml: string, max: number): string[] {
  const out: string[] = [];
  let at = 0;
  while (out.length < max) {
    const a = xml.indexOf('<loc>', at);
    if (a < 0) break;
    const b = xml.indexOf('</loc>', a);
    if (b < 0) break;
    out.push(
      xml
        .slice(a + 5, b)
        .trim()
        .replace(/&amp;/g, '&')
        .slice(0, 2000),
    );
    at = b + 6;
  }
  return out;
}

const AS_STRANGER = { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' };

/**
 * Open a private address the way a stranger's browser would (no sign-in, nothing remembered) and say what
 * came back.
 */
export async function checkPrivate(
  site: Site,
  path: string,
  fetcher: Fetcher = engineFetcher,
  now = Date.now(),
): Promise<PrivateCheck> {
  const base = siteBase(site);
  const host = new URL(base).hostname.replace(/^www\./, '');
  const findings: PrivateFinding[] = [];

  // the door itself. A hop that only tidies the address (https, www, a closing slash) is followed; any other
  //    hop is the answer: a stranger is being sent somewhere else.
  let url = base + encodeURI(path);
  let page = await fetcher(url, { manual: true, timeoutMs: 8000, maxBytes: 200_000, headers: AS_STRANGER });
  let sentTo = '';
  for (let hop = 0; hop < 4 && page.status >= 300 && page.status < 400; hop++) {
    const to = page.headers.get('location');
    if (!to) break;
    let next: URL;
    try {
      next = new URL(to, url);
    } catch {
      break;
    }
    if (
      next.hostname.replace(/^www\./, '') === host &&
      underArea(next.href, path) &&
      next.pathname.replace(/\/$/, '').toLowerCase() === path.toLowerCase()
    ) {
      url = next.href;
      page = await fetcher(url, { manual: true, timeoutMs: 8000, maxBytes: 200_000, headers: AS_STRANGER });
      continue;
    }
    sentTo = next.hostname.replace(/^www\./, '') === host ? next.pathname : next.hostname;
    break;
  }

  let door: Door = 'unknown';
  const s = page.status;
  if (!s) {
    findings.push({
      id: 'door',
      state: 'unknown',
      line: `We could not reach this address${page.error ? ` (${page.error.slice(0, 120)})` : ''}.`,
    });
  } else if (s === 404 || s === 410) {
    door = 'hidden';
    findings.push({ id: 'door', state: 'good', line: 'A stranger is told there is nothing here.' });
  } else if (s === 401 || s === 403) {
    door = 'locked';
    findings.push({
      id: 'door',
      state: 'good',
      line: 'A stranger is refused.',
      fix: 'Stronger still: answer "not found" (404) to anyone who is not signed in, so nothing shows that this address exists.',
    });
  } else if (s >= 300 && s < 400) {
    door = 'sign-in';
    findings.push({
      id: 'door',
      state: 'good',
      line: `A stranger is sent to ${sentTo || 'another page'}.`,
      fix: 'Stronger still: answer "not found" (404) to anyone who is not signed in. Sending a stranger to a sign-in page tells them this address is real.',
    });
  } else if (s >= 200 && s < 300) {
    const asksPassword = /type\s*=\s*["']?password/i.test(page.text);
    if (asksPassword) {
      door = 'sign-in';
      findings.push({
        id: 'door',
        state: 'good',
        line: 'A stranger sees a sign-in form.',
        fix: 'Stronger still: keep the sign-in at an address nobody can guess, and answer "not found" (404) everywhere else to anyone who is not signed in.',
      });
    } else {
      door = 'open';
      findings.push({
        id: 'door',
        state: 'bad',
        line: 'A stranger gets a page here.',
        fix: 'Check who is signed in on the server before sending anything, and answer "not found" (404) to everyone else. If the page only protects itself after it loads, its code and its addresses are still handed to anyone.',
      });
    }
    // Only a page that opens can end up in search results.
    findings.push(
      pageHides(page.text, page.headers)
        ? { id: 'search', state: 'good', line: 'It asks search engines not to list it.' }
        : {
            id: 'search',
            state: 'bad',
            line: 'Nothing asks search engines to leave it out.',
            fix: 'Send the header "X-Robots-Tag: noindex, nofollow" with every page under this address.',
          },
    );
  } else {
    findings.push({ id: 'door', state: 'unknown', line: `It answered ${s}, which says neither open nor closed.` });
  }

  // anything that gives the address away. robots.txt is a public file: a line naming a hidden address is a
  // signpost.
  const robots = await fetcher(`${base}/robots.txt`, { timeoutMs: 6000, maxBytes: 200_000, headers: AS_STRANGER });
  const area = path.toLowerCase();
  let sitemaps: string[] = [];
  if (robots.status >= 200 && robots.status < 300) {
    const parsed = parseRobots(robots.text.slice(0, 200_000));
    sitemaps = parsed.sitemaps;
    // A line names the area when it is the area or something inside it ("/admin", "/admin/", "/admin/*",
    // "/admin/users"). "/administrators" and "/a" say nothing about "/admin".
    const named = parsed.groups.some((g) =>
      g.rules.some((r) =>
        inside(
          squeeze(r.path.split('*')[0]!.replace(/\$$/, ''))
            .toLowerCase()
            .replace(/(.)\/$/, '$1'),
          area,
        ),
      ),
    );
    findings.push(
      named
        ? {
            id: 'robots',
            state: 'bad',
            line: 'Your robots.txt names this address. Anyone can read that file.',
            fix: 'Take the line out of robots.txt. To stay out of search, send "X-Robots-Tag: noindex" from the pages themselves instead.',
          }
        : { id: 'robots', state: 'good', line: 'Your robots.txt does not name it.' },
    );
  } else if (robots.status === 404 || robots.status === 410) {
    findings.push({ id: 'robots', state: 'good', line: 'There is no robots.txt to name it.' });
  } else {
    findings.push({ id: 'robots', state: 'unknown', line: 'We could not read your robots.txt.' });
  }

  // the sitemap: a list handed to every search engine.
  const maps = [...new Set([...sitemaps.filter((m) => /^https?:\/\//i.test(m)), `${base}/sitemap.xml`])].slice(0, 3);
  let listed = false;
  let read = 0;
  const queue = [...maps];
  for (let i = 0; i < queue.length && i < 8 && !listed; i++) {
    let mine = false;
    try {
      mine = new URL(queue[i]!).hostname.replace(/^www\./, '') === host;
    } catch {
      mine = false;
    }
    if (!mine) continue;
    const r = await fetcher(queue[i]!, { timeoutMs: 6000, maxBytes: 2_000_000, headers: AS_STRANGER });
    if (r.status < 200 || r.status >= 300) continue;
    read++;
    const all = locs(r.text, 20_000);
    if (r.text.includes('<sitemapindex')) queue.push(...all.filter((u) => /^https?:\/\//i.test(u)).slice(0, 5));
    else listed = all.some((u) => underArea(u, path));
  }
  findings.push(
    listed
      ? {
          id: 'sitemap',
          state: 'bad',
          line: 'Your sitemap lists it.',
          fix: 'Take every address under it out of the sitemap.',
        }
      : read
        ? { id: 'sitemap', state: 'good', line: 'Your sitemap does not list it.' }
        : { id: 'sitemap', state: 'unknown', line: 'We found no sitemap to look in.' },
  );

  // has a search engine or an AI already been there? From what we have recorded ourselves; nothing is asked
  // of Google.
  try {
    const under = { site: site.id, a: area, b: area + '/' };
    const [shown, reads] = await Promise.all([
      query<{ n: number }>(SHOWN_SQL, under),
      query<{ org: string; n: number }>(READS_SQL, under),
    ]);
    const times = Number(shown[0]?.n ?? 0);
    if (times > 0)
      findings.push({
        id: 'google',
        state: 'bad',
        line: `Google showed this address in search results ${times} ${times === 1 ? 'time' : 'times'} in the last 28 days.`,
        fix: 'Send "X-Robots-Tag: noindex" from these pages, then ask Google to remove the address in Search Console (Removals).',
      });
    if (reads.length)
      findings.push({
        id: 'crawlers',
        state: 'bad',
        line: `Read by ${reads.map((r) => `${r.org} (${r.n})`).join(', ')} in the last 30 days.`,
        fix: 'A crawler found this address through a link, a sitemap or robots.txt. Remove what points to it.',
      });
  } catch (e) {
    tell('[private] what Google and AI already saw', site.domain, e);
  }

  const check: PrivateCheck = { path, at: now, door, status: s, findings };
  await db.run(
    'INSERT INTO private_checks (site_id, path, at, result) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, path) DO UPDATE SET at = excluded.at, result = excluded.result',
    site.id,
    path,
    now,
    JSON.stringify(check),
  );
  return check;
}

export async function privateChecks(siteId: string): Promise<Record<string, PrivateCheck>> {
  const rows = await db.all<{ path: string; result: string }>(
    'SELECT path, result FROM private_checks WHERE site_id = ?',
    siteId,
  );
  const out: Record<string, PrivateCheck> = {};
  for (const r of rows) {
    try {
      out[r.path] = JSON.parse(r.result) as PrivateCheck;
    } catch (e) {
      // We wrote it ourselves, so unreadable means something broke. It is checked again.
      tell('[private] reading a saved check', siteId, e);
    }
  }
  return out;
}

// addresses that look private and are counted as traffic today

/**
 * First words of an address that usually mean "staff only". Fixed here; never built from anything outside.
 * Written with no backslash, so it reads the same in our code and in the visits database.
 */
const LOOKS =
  '^/[._-]?(super-?admin|sys-?admin|admin|admin[-_]?(panel|area|portal|console|cp|login|dashboard)|administrator|wp-admin|wp-login[.]php|back-?office|backstage|staff|internal|cpanel|control-?panel|moderator)(/|$)';
const LOOKS_PRIVATE = new RegExp(LOOKS);
const looksPrivate = (path: string): boolean => LOOKS_PRIVATE.test(path.toLowerCase());

/**
 * The first part of every address opened in 30 days that looks like a staff area, with how many people opened
 * it.
 */
const IDEAS_SQL = `SELECT concat('/', lower(arrayElement(splitByChar('/', path), 2))) AS p, uniq(visitor_id) AS people FROM ${EVENTS}
  WHERE site_id = {site:String} AND ts >= now() - INTERVAL 30 DAY AND type = 'pageview' AND match(lower(path), {looks:String})
  GROUP BY p ORDER BY people DESC LIMIT 20`;

interface PrivateIdea {
  path: string;
  /** different people who opened it in the last 30 days */
  people: number;
}

/** Addresses in the website's own traffic that look like a staff area and aren't watched yet. */
export async function privateIdeas(site: Site): Promise<PrivateIdea[]> {
  let rows: Array<{ p: string; people: number }> = [];
  try {
    rows = await query<{ p: string; people: number }>(IDEAS_SQL, { site: site.id, looks: LOOKS });
  } catch (e) {
    tell('[private] finding addresses that look like a staff area', site.domain, e);
    return [];
  }
  const out: PrivateIdea[] = [];
  for (const r of rows) {
    const path = cleanPrivatePath(r.p);
    if (!path || !looksPrivate(path) || privateArea(site, path)) continue;
    out.push({ path, people: Number(r.people) });
  }
  return out.slice(0, 5);
}
