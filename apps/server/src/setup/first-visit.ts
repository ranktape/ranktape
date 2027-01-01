import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import type { HitResult } from '../ingest/collect';
import { publish } from '../live/live';
import { setupKeys } from './options';

export const TEST_TTL_MS = 30 * 60_000;
const MARK = 'omh-check=';
const TOKEN = /[#&]omh-check=([a-z0-9]{6,24})\.([a-z0-9]{1,10})\.([a-f0-9]{16})(?![a-f0-9])/;

type TestOutcome = 'counted' | 'other_address' | 'excluded' | 'unwatched' | 'robot' | 'private' | 'wrong_site';

export interface TestVisit {
  at: number;
  outcome: TestOutcome;
  host: string;
  path: string;
  named?: string;
}

const mac = (siteId: string, minute: string): string =>
  createHmac('sha256', config.appSecret).update(`test-visit:${siteId}:${minute}`).digest('hex').slice(0, 16);

export function testToken(siteId: string, now = Date.now()): string {
  const minute = Math.floor(now / 60_000).toString(36);
  return `${siteId}.${minute}.${mac(siteId, minute)}`;
}

export function testVisitUrl(site: Pick<Site, 'id' | 'domain'>, now = Date.now()): string {
  const local =
    site.domain.includes(':') || site.domain === 'localhost' || /\.(local|localhost|test)$/.test(site.domain);
  return `${local ? 'http' : 'https'}://${site.domain}/#${MARK}${testToken(site.id, now)}`;
}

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

export function noteTestVisit(payload: unknown, res: HitResult, now = Date.now()): void {
  const p = payload as { t?: unknown; u?: unknown; s?: unknown } | null;
  if (!p || typeof p.u !== 'string' || !p.u.includes(MARK)) return;
  const siteId = readMark(p.u, now);
  if (!siteId) return;
  let outcome = outcomeOf(res, p.t === 'pageview');
  if (!outcome) return;
  const site = getSite(siteId);
  if (!site) return;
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
