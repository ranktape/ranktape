import { isIP } from 'node:net';
import { Hono, type Context, type Next } from 'hono';
import { detectBot, readerApp, type BotInfo } from '@ranktape/shared';
import { TAG_FILE } from '@ranktape/shared/src/install-guides';
import { botBuffer, chTime, type BotHitRow } from '../db/clickhouse';
import { getSite, hostAllowed, kvGet, kvSet, type Site } from '../db/app';
import { BOT_INFO_URL, safeFetch } from '../growth/safe-fetch';
import { randomId } from '../lib/crypto';
import { HttpError, clientIp } from '../lib/http';
import { RateLimiter } from '../lib/ratelimit';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { orElse, tell } from '../lib/fellback';

type ReadVia = 'edge' | 'render' | 'script' | 'pixel' | 'vercel';
type BotRead = BotHitRow & { via: ReadVia };

// IP addresses

export interface Net {
  v6: boolean;
  /** the network, shifted right so only its prefix is left */
  base: bigint;
  bits: number;
}

function v4(ip: string): bigint | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(Number(p));
  }
  return n;
}

function v6(ip: string): bigint | null {
  let s = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  let tail: bigint | null = null;
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    tail = v4(dotted[2]!);
    if (tail === null) return null;
    s = `${dotted[1]}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return null;
  let n = 0n;
  for (const g of [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return tail === null ? n : (n & ~0xffffffffn) | tail;
}

/** An address as a number. IPv4 written inside IPv6 (::ffff:1.2.3.4) counts as IPv4. */
function parseIp(raw: string): { v6: boolean; n: bigint } | null {
  const ip = raw.trim().replace(/^\[|\]$/g, '');
  if (isIP(ip) === 4) {
    const n = v4(ip);
    return n === null ? null : { v6: false, n };
  }
  if (isIP(ip) === 6) {
    const n = v6(ip);
    if (n === null) return null;
    return n >> 32n === 0xffffn ? { v6: false, n: n & 0xffffffffn } : { v6: true, n };
  }
  return null;
}

function parseNet(cidr: string): Net | null {
  const [addr, len] = cidr.trim().split('/');
  const ip = parseIp(addr ?? '');
  if (!ip) return null;
  const max = ip.v6 ? 128 : 32;
  const bits = len === undefined ? max : Number(len);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  return { v6: ip.v6, base: ip.n >> BigInt(max - bits), bits };
}

function inNets(nets: Net[], ip: { v6: boolean; n: bigint }): boolean {
  const max = ip.v6 ? 128 : 32;
  for (const net of nets) if (net.v6 === ip.v6 && ip.n >> BigInt(max - net.bits) === net.base) return true;
  return false;
}

/**
 * A published list: the companies' JSON ({ prefixes: [{ ipv4Prefix }] }), or a web page that lists addresses
 * (Amazon).
 */
export function parseList(text: string): Net[] | null {
  const out: Net[] = [];
  const t = text.trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as { prefixes?: Array<{ ipv4Prefix?: string; ipv6Prefix?: string }> };
      for (const p of j.prefixes ?? []) {
        const n = parseNet(p.ipv4Prefix ?? p.ipv6Prefix ?? '');
        if (n) out.push(n);
      }
    } catch {
      return null;
    }
    return out.length ? out : null;
  }
  for (const m of t.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?)(?![\d.])/g)) {
    const n = parseNet(m[1]!);
    if (n) out.push(n);
  }
  // A page with only a few numbers on it isn't a list of addresses.
  return out.length >= 10 ? out : null;
}

// the companies' own lists

const G = 'https://developers.google.com/static/crawling/ipranges/';
const AMAZON = 'https://developer.amazon.com/amazonbot/';

/** Where each company publishes its bots' addresses. By bot name where one company keeps separate lists. */
const LISTS: Record<string, string[]> = {
  OpenAI: [
    'https://openai.com/gptbot.json',
    'https://openai.com/searchbot.json',
    'https://openai.com/chatgpt-user.json',
    'https://openai.com/adsbot.json',
  ],
  Anthropic: ['https://claude.com/crawling/bots.json'],
  Perplexity: ['https://www.perplexity.ai/perplexitybot.json', 'https://www.perplexity.ai/perplexity-user.json'],
  Google: [`${G}common-crawlers.json`, `${G}special-crawlers.json`],
  'Google-Agent': [`${G}user-triggered-agents.json`],
  'Gemini Notebook': [`${G}user-triggered-fetchers-google.json`],
  // Google doesn't say which of its lists these two use: an address on any of Google's own lists is Google.
  'Gemini-Deep-Research': [
    `${G}common-crawlers.json`,
    `${G}special-crawlers.json`,
    `${G}user-triggered-fetchers-google.json`,
    `${G}user-triggered-agents.json`,
  ],
  'Google-Pinpoint': [
    `${G}common-crawlers.json`,
    `${G}special-crawlers.json`,
    `${G}user-triggered-fetchers-google.json`,
    `${G}user-triggered-agents.json`,
  ],
  Microsoft: ['https://www.bing.com/toolbox/bingbot.json'],
  Apple: ['https://search.developer.apple.com/applebot.json'],
  DuckDuckGo: ['https://duckduckgo.com/duckduckbot.json', 'https://duckduckgo.com/duckassistbot.json'],
  'Common Crawl': ['https://index.commoncrawl.org/ccbot.json'],
  Mistral: ['https://mistral.ai/mistralai-user-ips.json'],
  Amazon: [`${AMAZON}ip-addresses/`, `${AMAZON}searchbot-ip-addresses/`, `${AMAZON}live-ip-addresses/`],
};

/**
 * Addresses a company documents on a page rather than in a list file. The crawlers' list above doesn't hold
 * those addresses, so a real Claude read was counted as a fake and never shown live. The IPv6 block is
 * Anthropic's own, listed on the same page.
 */
const FIXED: Record<string, Net[]> = {
  Anthropic: ['160.79.104.0/21', '153.61.208.0/20', '2607:6bc0::/48'].map(parseNet).filter((n): n is Net => n !== null),
};

const DAY = 86_400_000;
interface List {
  nets: Net[] | null;
  /** when to look again: a day after a good copy, an hour after a failed one */
  next: number;
  loading?: Promise<void>;
}
const lists = new Map<string, List>();

async function refresh(url: string, l: List): Promise<void> {
  try {
    const res = await safeFetch(url, { timeoutMs: 8000, maxBytes: 3_000_000 });
    const nets = res.status === 200 ? parseList(res.text) : null;
    if (nets) {
      l.nets = nets;
      l.next = Date.now() + DAY;
      return;
    }
  } catch (e) {
    // The copy we have stays; it is asked again in an hour.
    tell('[bots] refreshing a published list', url, e);
  }
  l.next = Date.now() + 3_600_000;
}

/**
 * One list, kept in memory and read again at most once a day. Never throws: a bad or missing list keeps the
 * last good one.
 */
async function loadList(url: string): Promise<Net[] | null> {
  let l = lists.get(url);
  if (!l) lists.set(url, (l = { nets: null, next: 0 }));
  const list = l;
  if (Date.now() >= list.next && !list.loading)
    list.loading = refresh(url, list).finally(() => void (list.loading = undefined));
  // Only the very first read waits for the list. After that, a refresh happens behind the scenes.
  if (list.loading && !list.nets) await list.loading;
  return list.nets;
}

/** For tests: use this list instead of fetching it. */
export function useList(url: string, cidrs: string[]): void {
  lists.set(url, { nets: cidrs.map(parseNet).filter((n): n is Net => n !== null), next: Number.POSITIVE_INFINITY });
}
/**
 * Readers whose company publishes no addresses for them: its crawlers' list says nothing about them, so a
 * read from elsewhere is "nothing to check against", never "fake". (Anthropic's own outbound addresses, in
 * FIXED, still prove one.)
 */
const UNLISTED = new Set(['Claude-Agent', 'Anthropic-Claude']);
export const listUrls = (bot: Pick<BotInfo, 'name' | 'org'>): string[] | undefined =>
  UNLISTED.has(bot.name) ? undefined : (LISTS[bot.name] ?? LISTS[bot.org]);

/**
 * 1 = the address is on the company's published list, 2 = it has a list and this address isn't on it, 0 =
 * nothing to check against.
 */
export async function verifyBot(bot: Pick<BotInfo, 'name' | 'org'>, ip: string): Promise<0 | 1 | 2> {
  const urls = listUrls(bot);
  const fixed = FIXED[bot.name] ?? FIXED[bot.org];
  const addr = parseIp(ip);
  if (!addr) return 0;
  if (fixed && inNets(fixed, addr)) return 1;
  if (!urls) return 0;
  const sets = await Promise.all(urls.map(loadList));
  if (sets.some((s) => s && inNets(s, addr))) return 1;
  return sets.every((s) => s) ? 2 : 0;
}

// did the page work for the bot?

const statusCache = new Map<string, { at: number; code: number }>();
const statusLimit = new RateLimiter(30, 30 / 3600);

/**
 * The site's own server can't wait for its page before telling us, so we look once a day per page. Our check
 * has its own name (RankTapeBot), so the site's capture never reports it as a read.
 */
async function pageStatus(site: Site, path: string): Promise<number> {
  const key = `${site.id}|${path}`;
  const hit = statusCache.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.code;
  if (!statusLimit.take(site.id)) return 0;
  let code = 0;
  try {
    code = (await safeFetch(siteBase(site) + encodeURI(path), { timeoutMs: 6000, maxBytes: 64_000, manual: true }))
      .status;
  } catch (e) {
    tell("[bots] checking a page's status", site.domain, e);
    code = 0;
  }
  if (statusCache.size > 20_000) statusCache.clear();
  statusCache.set(key, { at: Date.now(), code });
  return code;
}

// is capture working on this site?

export interface Capture {
  /** the last read the site's own server (or Vercel's logs) told us about */
  edgeAt?: number;
  /** the last read Vercel's logs told us about: the site's own server's lines would count the same reads again */
  drainAt?: number;
  /** the last "Test it" and whether the site answered */
  checkAt?: number;
  checkOk?: boolean;
}
const captures = new Map<string, Capture>();
const savedAt = new Map<string, number>();
const kvKey = (siteId: string) => `ai-capture:${siteId}`;

export async function captureState(siteId: string): Promise<Capture> {
  let c = captures.get(siteId);
  if (!c) {
    c =
      (await kvGet<Capture>(kvKey(siteId)).catch(orElse(null, "[bots] what the site's server reported", siteId))) ?? {};
    captures.set(siteId, { ...c, ...captures.get(siteId) });
    c = captures.get(siteId)!;
  }
  return c;
}

/** A deleted site: forget what its server reported (the saved copy goes with the site's other rows). */
export function forgetCapture(siteId: string): void {
  captures.delete(siteId);
  savedAt.delete(siteId);
}

export async function noteCapture(siteId: string, patch: Capture): Promise<void> {
  const next = { ...(await captureState(siteId)), ...patch };
  captures.set(siteId, next);
  const now = Date.now();
  // Reads arrive often: write them down at most every ten minutes. Tests are always saved.
  if (patch.checkAt === undefined && now - (savedAt.get(siteId) ?? 0) < 600_000) return;
  savedAt.set(siteId, now);
  await kvSet(kvKey(siteId), next).catch(orElse(undefined, "[bots] saving what the site's server reported", siteId));
}

/** The site's own server reports reads, so the script and pixel would only count the same reads again. */
function edgeActive(siteId: string): boolean {
  const c = captures.get(siteId);
  if (!c) void captureState(siteId).catch(orElse(undefined, "[bots] what the site's server reported", siteId));
  return Boolean(c?.edgeAt && Date.now() - c.edgeAt < 14 * DAY);
}

/**
 * Vercel's logs report every read of this site, so lines from its own server would count each one twice. Two
 * days: a drain only sends robots' lines, and a site robots leave alone for longer gets its server's lines
 * back meanwhile.
 */
async function drainActive(siteId: string, now: number): Promise<boolean> {
  const c = await captureState(siteId);
  return Boolean(c.drainAt && now - c.drainAt < 2 * DAY);
}

// recording a read

/** Where rows go (tests swap it out). */
export const sink = { push: (row: BotRead): void => botBuffer.push(row) };

const perSite = new RateLimiter(1200, 20);
const everyone = new RateLimiter(5000, 500);

export function cleanPath(url: URL): string {
  let p: string;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    p = url.pathname;
  }
  p = p.slice(0, 500);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const isReader = (b: BotInfo): boolean => b.category === 'ai' || b.category === 'search';

export interface Read {
  site: Site;
  path: string;
  ip: string;
  via: ReadVia;
  status?: number;
}

/**
 * Open dashboards hear about reads as they happen, but a busy crawler can't flood them: a few a second per
 * site at most.
 */
const liveReads = new RateLimiter(10, 2);

export async function recordRead(r: Read, bot: BotInfo, now = Date.now()): Promise<BotRead | null> {
  if (!perSite.take(r.site.id) || !everyone.take('all')) return null;
  const verified = await verifyBot(bot, r.ip);
  // Someone just asked an AI and it opened this page for them: say so the moment it happens.
  if (bot.purpose === 'user_fetch' && verified !== 2)
    publish(r.site.id, 'ai-read', {
      at: now,
      bot: bot.name,
      org: bot.org,
      app: readerApp(bot.name, bot.org),
      path: r.path,
      verified,
    });
  if (verified !== 2 && liveReads.take(r.site.id))
    publish(r.site.id, 'read', { at: now, bot: bot.name, org: bot.org, purpose: bot.purpose, path: r.path });
  const status = r.status ?? (r.path ? await pageStatus(r.site, r.path) : 0);
  const row: BotRead = {
    site_id: r.site.id,
    ts: chTime(now),
    bot: bot.name,
    org: bot.org,
    category: bot.category,
    purpose: bot.purpose,
    path: r.path,
    status,
    verified,
    via: r.via,
  };
  sink.push(row);
  if (r.via === 'edge') await noteCapture(r.site.id, { edgeAt: now });
  else if (r.via === 'vercel') await noteCapture(r.site.id, { edgeAt: now, drainAt: now });
  return row;
}

/**
 * A bot that runs scripts opened a page and our tag ran inside it, naming the site and the exact page. Google
 * renders most pages it crawls, and its test tools (the Rich Results Test, "Test live URL") do the same, so
 * Google's reads show with nothing added to the site. Anyone can send a hit that claims to be Googlebot, so
 * it only counts from an address the company publishes (Google, Bing and Apple all do). With the site's own
 * server reporting reads, the same read would be counted twice.
 */
export async function noteRender(
  site: Site,
  ua: string,
  path: string,
  ip: string,
  now = Date.now(),
): Promise<BotRead | null> {
  const bot = detectBot(ua);
  if (!isReader(bot) || edgeActive(site.id)) return null;
  if ((await verifyBot(bot, ip)) !== 1) return null;
  return recordRead({ site, path, ip, via: 'render', status: 200 }, bot, now);
}

// "Test it": open the site the way an AI does and wait for its server to tell us

const waiting = new Map<string, (ok: boolean) => void>();
const testLimit = new RateLimiter(6, 6 / 60);
export const CHECK_UA = (nonce: string) => `Mozilla/5.0 (compatible; RankTape-Check/${nonce}; +${BOT_INFO_URL})`;

export async function testCapture(
  site: Site,
  waitMs = 6000,
): Promise<{ ok: boolean; status: number | null; error?: string }> {
  if (!testLimit.take(site.id)) throw new HttpError(429, 'Please wait a minute before testing again.');
  const nonce = randomId(16);
  const arrived = new Promise<boolean>((resolve) => waiting.set(nonce, resolve));
  let status: number | null = null;
  let error: string | undefined;
  try {
    status = (
      await safeFetch(`${siteBase(site)}/`, {
        timeoutMs: 8000,
        maxBytes: 300_000,
        headers: { 'User-Agent': CHECK_UA(nonce) },
      })
    ).status;
  } catch (e) {
    error = (e as Error).message;
  }
  const ok = await Promise.race([arrived, Bun.sleep(error ? 0 : waitMs).then(() => false)]);
  waiting.delete(nonce);
  await noteCapture(site.id, { checkAt: Date.now(), checkOk: ok });
  return { ok, status, error };
}

// the three ways in

interface Beacon {
  /** site domain */
  s?: unknown;
  /** the page's full address */
  u?: unknown;
  /** the bot's user agent */
  a?: unknown;
  /** the bot's IP address, as the site's server saw it */
  i?: unknown;
  /** the status the page answered with, when the server knows it */
  c?: unknown;
}

/**
 * "Test it" opened the site with its own name: when that request is reported back (by the site's server, or
 * by Vercel's logs), the test passes. True when this was our test, so it is never counted as a read.
 */
export async function noticeCheck(site: Site, ua: string, now = Date.now()): Promise<boolean> {
  const check = /RankTape-Check\/([\w-]{8,40})/.exec(ua);
  if (!check) return false;
  const done = waiting.get(check[1]!);
  if (done) {
    done(true);
    await noteCapture(site.id, { edgeAt: now });
  }
  return true;
}

/**
 * A read reported by the site's own server. Anything that isn't a known AI or search bot on this site is
 * dropped.
 */
export async function handleBeacon(p: Beacon, now = Date.now()): Promise<BotRead | null> {
  if (!p || typeof p !== 'object') return null;
  const ua = str(p.a, 600);
  const site = getSite(str(p.s, 253));
  if (!site || !ua) return null;
  let url: URL;
  try {
    url = new URL(str(p.u, 2000));
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !hostAllowed(site, url.hostname)) return null;
  if (await noticeCheck(site, ua, now)) return null;
  const bot = detectBot(ua);
  if (!isReader(bot)) return null;
  // Vercel's logs already brought this read, with its real status.
  if (await drainActive(site.id, now)) return null;
  const ip = str(p.i, 64);
  const code = Number(p.c);
  return recordRead(
    {
      site,
      path: cleanPath(url),
      ip: isIP(ip) ? ip : '',
      via: 'edge',
      status: Number.isInteger(code) && code >= 100 && code < 600 ? code : undefined,
    },
    bot,
    now,
  );
}

/** The site and page behind a script or image request: ?s= on the tag, or the page that asked for it. */
function siteOf(s: string | undefined, referer: string, page?: string): { site: Site; path: string } | null {
  let ref: URL | null = null;
  try {
    ref = referer ? new URL(referer) : null;
  } catch {
    ref = null;
  }
  const site =
    (s ? getSite(s.slice(0, 253)) : undefined) ?? (ref ? getSite(ref.hostname.replace(/^www\./, '')) : undefined);
  if (!site) return null;
  if (page && page.startsWith('/')) {
    try {
      return { site, path: cleanPath(new URL(page.slice(0, 500), 'https://x')) };
    } catch {}
  }
  return { site, path: ref && hostAllowed(site, ref.hostname) ? cleanPath(ref) : '' };
}

/** A bot asked for a file directly, so its address really is its own. */
function noteDirect(c: Context, via: 'script' | 'pixel', page?: string): void {
  const ua = c.req.header('user-agent') || '';
  if (!ua) return;
  const bot = detectBot(ua);
  if (!isReader(bot)) return;
  const at = siteOf(c.req.query('s'), c.req.header('referer') || '', page);
  if (!at || edgeActive(at.site.id)) return;
  void recordRead({ site: at.site, path: at.path, ip: clientIp(c), via }, bot).catch(
    orElse(undefined, '[bots] saving a read', at.site.domain),
  );
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const MAX_BYTES = 4000;
/** per reporting server: they're shared by many sites, so this only stops floods */
const gate = new RateLimiter(3000, 100);
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (ch) => ch.charCodeAt(0));

export const botRoutes = new Hono();

botRoutes.options('/api/bot', (c) => c.body(null, 204, CORS));
botRoutes.post('/api/bot', async (c) => {
  if (Number(c.req.header('content-length') || 0) > MAX_BYTES) return c.body(null, 413, CORS);
  const text = await c.req.text().catch(() => '');
  if (text.length > MAX_BYTES) return c.body(null, 413, CORS);
  let payload: Beacon;
  try {
    payload = JSON.parse(text) as Beacon;
  } catch {
    return c.body(null, 400, CORS);
  }
  if (!gate.take(clientIp(c) || 'unknown')) return c.body(null, 429, CORS);
  // Answer at once: the site's server never waits on us. Checking the address happens after.
  void handleBeacon(payload).catch((e) => console.error('[ai-reads]', (e as Error).message));
  return c.body(null, 202, CORS);
});

// The invisible image in <noscript>: browsers that run scripts never load it.
botRoutes.get('/api/bot.gif', (c) => {
  try {
    noteDirect(c, 'pixel', c.req.query('p'));
  } catch (e) {
    // The image always loads.
    tell('[bots] noting a read of the pixel', 'a crawler', e);
  }
  return c.body(GIF, 200, {
    'Content-Type': 'image/gif',
    'Cache-Control': 'no-store, max-age=0',
    'Access-Control-Allow-Origin': '*',
    'X-Robots-Tag': 'noindex',
  });
});

// Some AI crawlers fetch the tag's script without running it. That's a read too, of the newest or of a pinned
// build.
const scriptRead = async (c: Context, next: Next) => {
  try {
    noteDirect(c, 'script');
  } catch (e) {
    // Never in the way of the script.
    tell('[bots] noting a read of the script', 'a crawler', e);
  }
  await next();
};
botRoutes.use('/js/rt.js', scriptRead);
botRoutes.use(TAG_FILE, scriptRead);
botRoutes.use('/js/:file{rt-[0-9a-f]+\.js}', scriptRead);
