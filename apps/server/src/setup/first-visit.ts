import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import type { HitResult } from '../ingest/collect';
import { publish } from '../live/live';
import { setupKeys } from './options';

/**
 * "Send a test visit": the owner opens their own website from the setup screen, and the screen turns green
 * from their own browser in a second, or says in plain words why it didn't.
 *
 * The link is the site's home page with a mark after the #: `https://example.com/#rt-check=<token>`. A #
 * part never reaches the website's server, its cache or its logs, and the tag sends the page's full address
 * with every page view, so the mark rides along on a real page view that goes through every check a visitor's
 * would. Nothing about the visit changes: it is the owner's own visit and it counts like any other. This only
 * listens, and remembers what happened to it: counted, or turned away and why.
 *
 * The token is signed with the server's secret and names the site, so only the owner's screen can make one,
 * it says which site was being tested even when the tag on the page names another, and it stops working after
 * half an hour. Costs: one substring search per hit, and one small write per marked page view (a person
 * pressing a button).
 */

export const TEST_TTL_MS = 30 * 60_000;
const MARK = 'rt-check=';
const TOKEN = /[#&]rt-check=([a-z0-9]{6,24})\.([a-z0-9]{1,10})\.([a-f0-9]{16})(?![a-f0-9])/;

/** What happened to the test visit. Everything except `counted` is a reason it didn't count. */
type TestOutcome =
  /** it is in the numbers */
  | 'counted'
  /** the page was on another address (a preview, the platform's own address), not the site's */
  | 'other_address'
  /** the owner's own internet address, or this page, is excluded in Settings */
  | 'excluded'
  /** a part of the site the owner chose not to watch */
  | 'unwatched'
  /** the browser said it was automated, or looked like a robot */
  | 'robot'
  /** a private area (an admin panel): never counted */
  | 'private'
  /** the tag on the page names another website */
  | 'wrong_site';

export interface TestVisit {
  at: number;
  outcome: TestOutcome;
  /** the address the browser was really on */
  host: string;
  path: string;
  /** for wrong_site: the website the tag on the page names */
  named?: string;
}

const mac = (siteId: string, minute: string): string =>
  createHmac('sha256', config.appSecret).update(`test-visit:${siteId}:${minute}`).digest('hex').slice(0, 16);

export function testToken(siteId: string, now = Date.now()): string {
  const minute = Math.floor(now / 60_000).toString(36);
  return `${siteId}.${minute}.${mac(siteId, minute)}`;
}

/** The link the owner opens. Local addresses are plain http. */
export function testVisitUrl(site: Pick<Site, 'id' | 'domain'>, now = Date.now()): string {
  const local =
    site.domain.includes(':') || site.domain === 'localhost' || /\.(local|localhost|test)$/.test(site.domain);
  return `${local ? 'http' : 'https'}://${site.domain}/#${MARK}${testToken(site.id, now)}`;
}

/** The site a page address was opened to test, if it carries a mark this server made in the last half hour. */
export function readMark(address: string, now = Date.now()): string | null {
  if (!address.includes(MARK)) return null;
  const m = TOKEN.exec(address);
  if (!m) return null;
  const [, siteId, minute, sig] = m as unknown as [string, string, string, string];
  const at = parseInt(minute, 36) * 60_000;
  if (!Number.isFinite(at) || at > now + 60_000 || now - at > TEST_TTL_MS) return null;
  const want = Buffer.from(mac(siteId, minute));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want) ? siteId : null;
}

/** What the ingest said about this page view, as a test result. Null: not a page view, or not about the visit. */
export function outcomeOf(res: HitResult, pageview: boolean): TestOutcome | null {
  if (res.ok) return res.kind === 'pageview' ? 'counted' : null;
  if (!pageview) return null;
  switch (res.reason) {
    case 'host':
      return 'other_address';
    case 'excluded':
      return 'excluded';
    case 'unwatched':
      return 'unwatched';
    case 'bot':
    case 'posing':
      return 'robot';
    case 'private':
      return 'private';
    case 'unknown_site':
      return 'wrong_site';
    default:
      return null;
  }
}

const key = (siteId: string) => setupKeys(siteId).test;

export async function lastTestVisit(siteId: string): Promise<TestVisit | null> {
  return kvGet<TestVisit>(key(siteId));
}

/**
 * Called by the ingest for every hit, after it decided what to do with it. Almost every hit leaves at the
 * first line. Never throws, never waits the ingest: a failure is logged and the visit itself is untouched.
 */
export function noteTestVisit(payload: unknown, res: HitResult, now = Date.now()): void {
  const p = payload as { t?: unknown; u?: unknown; s?: unknown } | null;
  if (!p || typeof p.u !== 'string' || !p.u.includes(MARK)) return;
  const siteId = readMark(p.u, now);
  if (!siteId) return;
  let outcome = outcomeOf(res, p.t === 'pageview');
  if (!outcome) return;
  const site = getSite(siteId);
  if (!site) return;
  // The tag on the page answers for another website (copied from elsewhere, or a typo): this site never hears
  // of it.
  const named = typeof p.s === 'string' ? p.s.slice(0, 120) : '';
  const tagSite = named ? getSite(named) : undefined;
  if (outcome === 'counted' && tagSite && tagSite.id !== site.id) outcome = 'wrong_site';
  let host = '';
  let path = '/';
  try {
    const u = new URL(p.u);
    host = u.hostname;
    path = u.pathname.slice(0, 200);
  } catch {}
  const visit: TestVisit = { at: now, outcome, host, path, ...(outcome === 'wrong_site' ? { named } : {}) };
  void kvSet(key(site.id), visit)
    .then(() => publish(site.id, 'setup', { type: 'test', ...visit }))
    .catch((e: Error) => console.error('[setup] test visit', e.message));
}

/** The one sentence for an AI (and the CLI) about a test visit that didn't count, with its one fix. */
export function testVisitProblem(v: TestVisit, domain: string): string | null {
  switch (v.outcome) {
    case 'counted':
      return null;
    case 'other_address':
      return `The test visit came from ${v.host}, not ${domain}. Only visits on ${domain} count: open ${domain} itself, or add ${v.host} in Settings → Website → What to count → Also accept data from.`;
    case 'excluded':
      return `The test visit arrived, but the owner's own internet address (or that page) is ignored in Settings → Website → What to count, so it isn't counted. Visitors from elsewhere are.`;
    case 'unwatched':
      return `The test visit arrived on ${v.path}, a part of the site the owner chose not to watch.`;
    case 'robot':
      return 'The test visit came from a browser that says it is automated, so it was not counted. Open the link in a normal browser.';
    case 'private':
      return `The test visit arrived on ${v.path}, a private area, which is never counted.`;
    case 'wrong_site':
      return `The tag on ${domain} names ${v.named || 'another website'}, not ${domain}. Copy the tag again from the setup screen.`;
  }
}
