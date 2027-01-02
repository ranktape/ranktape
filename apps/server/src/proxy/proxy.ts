import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { FREE_HOSTS } from '@ranktape/engine';
import { config } from '../config';
import { db, getSite, type Site } from '../db/app';
import { safeFetch } from '../growth/safe-fetch';
import { HttpError } from '../lib/http';
import { orElse, tell } from '../lib/fellback';

type ProxyStatus = 'dns' | 'ssl' | 'active' | 'error';

export interface ProxyDomain {
  site_id: string;
  hostname: string;
  token: string;
  status: ProxyStatus;
  provider: 'cloudflare' | 'dns' | 'demo';
  provider_id: string;
  detail: string;
  created_at: number;
  /** when the current status began */
  since: number;
  checked_at: number;
  nudged_at: number;
  /** failed checks in a row while active (one bad check must not break a working domain) */
  fails: number;
  active_at: number;
  last_hit_at: number;
  hits_day: string;
  hits_today: number;
}

// what can be used as a tracking domain

/** Website builders and hosts that give out subdomains: the customer can't add DNS records there. */
export const SHARED_HOSTS = [
  ...FREE_HOSTS,
  'railway.app',
  'wix.com',
  'squarespace.com',
  'beehiiv.com',
  'gumroad.com',
  'cloudfront.net',
  'stackblitz.io',
];

/** Names block lists look for. A tracking domain called any of these gets blocked again. */
const BLOCKED_WORDS =
  /(^|[-.])(analytics?|stats?|statistics|metrics?|track(er|ing)?|tag|tags|gtm|pixel|telemetry|beacon|collect|counter|ads?|adserver|log|logs|plausible|umami|matomo|posthog|rt|ranktape)([-.]|$)/;

const NAME_IDEAS = ['data', 'hello', 'go', 'cdn', 'edge', 'one'];

/** Second-level names used as a country's public suffix: example.co.uk, example.com.au, example.co.in. */
const COUNTRY_SECOND_LEVEL = new Set([
  'co',
  'com',
  'net',
  'org',
  'ac',
  'gov',
  'edu',
  'ne',
  'or',
  'gen',
  'firm',
  'ind',
  'nom',
  'ltd',
  'plc',
  'me',
  'id',
]);

/**
 * The part of a domain the customer owns: shop.example.co.uk → example.co.uk. Close enough without the full
 * suffix list.
 */
export function rootDomain(domain: string): string {
  const parts = domain.toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const tld = parts[parts.length - 1]!;
  const second = parts[parts.length - 2]!;
  return parts.slice(tld.length === 2 && COUNTRY_SECOND_LEVEL.has(second) ? -3 : -2).join('.');
}

const sharedHost = (domain: string) => SHARED_HOSTS.find((h) => domain === h || domain.endsWith('.' + h));
/** An address its host gave out, like mine.vercel.app: the domain itself belongs to the host. */
export const onSharedHost = (domain: string): boolean =>
  sharedHost(domain) !== undefined && !SHARED_HOSTS.includes(domain);

function bareDomain(site: Pick<Site, 'domain'>): string {
  return site.domain
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

/** Why this site can't have a tracking domain (null when it can). */
export function whyNotPossible(site: Pick<Site, 'domain'>): string | null {
  const domain = bareDomain(site);
  if (
    !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*[a-z0-9]$/.test(domain) ||
    /\.(local|localhost|test|example|invalid|internal|lan|home)$/.test(domain)
  )
    return 'This needs a public website address.';
  const host = sharedHost(domain);
  if (host)
    return `${domain} belongs to ${host}, so you can't add records to it. Connect your own domain to your site first.`;
  return null;
}

/** Turn what the customer typed ("data", "data.example.com", a pasted link) into a clean hostname. */
export function cleanHostname(site: Pick<Site, 'domain'>, input: string): string {
  const root = rootDomain(bareDomain(site));
  let v = String(input ?? '')
    .trim()
    .toLowerCase();
  if (!v) throw new HttpError(400, 'Type a name, like data');
  v = v
    .replace(/^[a-z]+:\/\//, '')
    .split(/[/?#]/)[0]!
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '');
  if (!v.includes('.') || (!v.endsWith('.' + root) && v !== root && !/\.[a-z]{2,}$/.test(v))) v = `${v}.${root}`;
  let host: string;
  try {
    host = new URL(`https://${v}`).hostname;
  } catch {
    throw new HttpError(400, 'Use only letters, numbers and dashes, like data');
  }
  const labels = host.split('.');
  if (host.length > 253 || labels.some((l) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)))
    throw new HttpError(400, 'Use only letters, numbers and dashes, like data');
  if (host === root || host === `www.${root}` || host === bareDomain(site))
    throw new HttpError(400, `That's your website's own address. Pick a new name, like data.${root}`);
  if (!host.endsWith('.' + root))
    throw new HttpError(400, `It has to end with .${root}, so browsers treat it as part of your site.`);
  const sub = host.slice(0, -(root.length + 1));
  if (BLOCKED_WORDS.test(sub))
    throw new HttpError(400, `Ad blockers look for names like "${sub}". Pick a plain one, like data.${root}`);
  return host;
}

// DNS

export interface DnsAnswer {
  /** where the name points, when it is a CNAME */
  cname: string;
  /** addresses it ends up at */
  a: string[];
  /** the lookup itself failed: we know nothing, so change nothing */
  failed?: boolean;
}

interface Deps {
  dns: (host: string) => Promise<DnsAnswer>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** can this domain be reached over HTTPS, and is it really us? */
  probe: (d: ProxyDomain) => Promise<boolean>;
  now: () => number;
}

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'DNS_ENOTFOUND', 'DNS_ENODATA']);

const resolver = new Resolver({ timeout: 3000, tries: 2 });
// Public DNS, so we see what the rest of the world sees rather than a stale local cache.
resolver.setServers(['1.1.1.1', '8.8.8.8']);

async function realDns(host: string): Promise<DnsAnswer> {
  const out: DnsAnswer = { cname: '', a: [] };
  const attempt = async <T>(run: () => Promise<T>, use: (v: T) => void) => {
    try {
      use(await run());
    } catch (e) {
      if (!NO_RECORD.has((e as NodeJS.ErrnoException).code ?? '')) out.failed = true;
    }
  };
  await Promise.all([
    attempt(
      () => resolver.resolveCname(host),
      (v) => (out.cname = (v[0] ?? '').toLowerCase().replace(/\.$/, '')),
    ),
    attempt(
      () => resolver.resolve4(host),
      (v) => (out.a = v),
    ),
  ]);
  if (out.cname || out.a.length) delete out.failed;
  return out;
}

async function realProbe(d: ProxyDomain): Promise<boolean> {
  try {
    const res = await safeFetch(`https://${d.hostname}/${d.token}/ok`, { timeoutMs: 8000, maxBytes: 200 });
    return res.status === 200 && res.text.trim() === d.token;
  } catch (e) {
    tell('[proxy] asking our own address on the site', d.hostname, e);
    return false;
  }
}

const realDeps: Deps = {
  dns: realDns,
  fetch: (url, init) => fetch(url, init),
  probe: realProbe,
  now: () => Date.now(),
};
let deps = realDeps;
/** Tests replace the outside world (DNS, Cloudflare, the clock). */
export function setProxyDepsForTests(d: Partial<Deps> | null): void {
  deps = d ? { ...realDeps, ...d } : realDeps;
}

function proxyTarget(): string {
  return config.proxy.target;
}

function proxyAvailable(): boolean {
  return Boolean(config.proxy.target);
}

function cloudflareOn(): boolean {
  return Boolean(config.proxy.cfZoneId && config.proxy.cfToken);
}

/** Is this name already used by something else (a page, a mail server)? A wildcard record doesn't count. */
async function nameTaken(host: string, root: string): Promise<boolean> {
  const a = await deps.dns(host);
  if (a.failed || (!a.cname && !a.a.length) || a.cname === proxyTarget()) return false;
  const wild = await deps.dns(`rt-${randomBytes(6).toString('hex')}.${root}`);
  return !(wild.cname || wild.a.length);
}

async function freeName(root: string, skip: string): Promise<string | null> {
  for (const n of NAME_IDEAS) {
    const host = `${n}.${root}`;
    if (host !== skip && !(await nameTaken(host, root))) return host;
  }
  return null;
}

// storage

// Every visit through a customer's own domain looks it up, so the (small) table is kept in memory: re-read
// after any change made here, and at least every 30 seconds in case another server changed it.
type Domains = { at: number; byHost: Map<string, ProxyDomain>; bySite: Map<string, ProxyDomain> };
let cache: Domains | null = null;
let reading: Promise<Domains> | null = null;

async function domains(): Promise<Domains> {
  if (cache && deps.now() - cache.at < 30_000) return cache;
  reading ??= db
    .all<ProxyDomain>('SELECT * FROM proxy_domains')
    .then(
      (rows): Domains =>
        (cache = {
          at: deps.now(),
          byHost: new Map(rows.map((r) => [r.hostname, r])),
          bySite: new Map(rows.map((r) => [r.site_id, r])),
        }),
    )
    .finally(() => (reading = null));
  return reading;
}

async function write(sql: string, ...params: unknown[]): Promise<void> {
  await db.run(sql, ...params);
  cache = null;
}

export async function proxyForHost(host: string): Promise<ProxyDomain | null> {
  return (await domains()).byHost.get(host) ?? null;
}

export async function proxyForSite(siteId: string): Promise<ProxyDomain | null> {
  return (await domains()).bySite.get(siteId) ?? null;
}

async function save(d: ProxyDomain, patch: Partial<ProxyDomain>): Promise<ProxyDomain> {
  const next = { ...d, ...patch };
  if (next.status !== d.status) next.since = patch.since ?? deps.now();
  await write(
    `UPDATE proxy_domains SET status = ?, provider = ?, provider_id = ?, detail = ?, since = ?, checked_at = ?, nudged_at = ?, fails = ?, active_at = ? WHERE site_id = ?`,
    next.status,
    next.provider,
    next.provider_id,
    next.detail,
    next.since,
    next.checked_at,
    next.nudged_at,
    next.fails,
    next.active_at,
    d.site_id,
  );
  return next;
}

// Cloudflare for SaaS (issues and renews the certificate for each customer's name)

interface CfHostname {
  id: string;
  hostname: string;
  status: string;
  ssl?: { status?: string; validation_errors?: Array<{ message?: string }> };
  verification_errors?: string[];
}

class CfError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly codes: number[] = [],
  ) {
    super(message);
  }
}

async function cf<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await deps.fetch(
    `https://api.cloudflare.com/client/v4/zones/${config.proxy.cfZoneId}/custom_hostnames${path}`,
    {
      method,
      headers: { Authorization: `Bearer ${config.proxy.cfToken}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    },
  );
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    result?: T;
    errors?: Array<{ code?: number; message?: string }>;
  } | null;
  if (!res.ok || !json?.success) {
    const errs = json?.errors ?? [];
    throw new CfError(
      errs.map((e) => e.message).join('; ') || `Cloudflare answered ${res.status}`,
      res.status,
      errs.map((e) => e.code ?? 0),
    );
  }
  return json.result as T;
}

const SSL_SETTINGS = { method: 'http', type: 'dv' };

async function cfCreate(hostname: string): Promise<CfHostname> {
  try {
    return await cf<CfHostname>('POST', '', { hostname, ssl: SSL_SETTINGS });
  } catch (e) {
    // Already there (a removal that never finished): take it back instead of failing.
    if (
      e instanceof CfError &&
      (e.status === 409 || e.codes.includes(1406) || /duplicate|already exists/i.test(e.message))
    ) {
      const [found] = await cf<CfHostname[]>('GET', `?hostname=${encodeURIComponent(hostname)}`);
      if (found) {
        await db.run('DELETE FROM proxy_orphans WHERE provider_id = ?', found.id);
        return found;
      }
    }
    throw e;
  }
}

/** Stop paying for a hostname. If Cloudflare can't be reached, the loop tries again later. */
async function releaseProvider(d: Pick<ProxyDomain, 'provider' | 'provider_id' | 'hostname'>): Promise<void> {
  if (d.provider !== 'cloudflare' || !d.provider_id || !cloudflareOn()) return;
  try {
    await cf('DELETE', `/${d.provider_id}`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return;
    await db.run(
      'INSERT INTO proxy_orphans (provider_id, hostname, created_at) VALUES (?, ?, ?) ON CONFLICT (provider_id) DO UPDATE SET hostname = excluded.hostname, created_at = excluded.created_at',
      d.provider_id,
      d.hostname,
      deps.now(),
    );
    console.error('[proxy] release', d.hostname, (e as Error).message);
  }
}

/** Words a customer can act on, from what Cloudflare reports. */
function certProblem(h: CfHostname): string {
  const all = [...(h.verification_errors ?? []), ...(h.ssl?.validation_errors ?? []).map((e) => e.message ?? '')].join(
    ' ',
  );
  if (/caa/i.test(all))
    return `A "CAA" record on your domain blocks the certificate. Add one that allows letsencrypt.org and pki.goog, or remove it.`;
  if (/cname|not point|no matching|dns/i.test(all))
    return 'The certificate check cannot see your record yet. It usually clears by itself in a few minutes.';
  return '';
}

// one check

/** The DNS part of a check. Returns what is wrong, or '' when the record is right. */
async function dnsProblem(d: ProxyDomain): Promise<{ ok: boolean; unknown?: boolean; detail: string }> {
  const target = proxyTarget();
  const answer = await deps.dns(d.hostname);
  if (answer.failed) return { ok: false, unknown: true, detail: '' };
  if (answer.cname === target) return { ok: true, detail: '' };
  const site = getSite(d.site_id);
  const root = site ? rootDomain(bareDomain(site)) : '';
  if (answer.cname) {
    if (root && answer.cname.startsWith(`${target}.`) && answer.cname.endsWith(root)) {
      return {
        ok: false,
        detail: `Your provider added your domain to the end of the value. Type it with a dot at the end: ${target}.`,
      };
    }
    return { ok: false, detail: `It points to ${answer.cname}. It should point to ${target}.` };
  }
  if (answer.a.length) {
    // Some providers hide the CNAME and only show where it ends up. Same addresses as ours means it is right.
    const ours = await deps.dns(target);
    if (ours.a.some((ip) => answer.a.includes(ip))) return { ok: true, detail: '' };
    return {
      ok: false,
      detail:
        'It has an address instead of pointing to us. If you use Cloudflare, click the orange cloud so it turns grey (DNS only).',
    };
  }
  if (root) {
    // Pasting the full name where a provider wants only the first part makes data.example.com.example.com.
    const doubled = await deps.dns(`${d.hostname}.${root}`);
    if (doubled.cname === target) {
      return {
        ok: false,
        detail: `Your provider added your domain twice. In the Name box type only: ${d.hostname.slice(0, -(root.length + 1))}`,
      };
    }
  }
  return { ok: false, detail: '' };
}

/** Look once and move the domain along. Safe to call at any time. */
export async function checkDomain(start: ProxyDomain, opts: { nudge?: boolean } = {}): Promise<ProxyDomain> {
  if (start.provider === 'demo') return start;
  let d = start;
  const now = deps.now();
  const dns = await dnsProblem(d);
  if (dns.unknown) return save(d, { checked_at: now });

  if (!dns.ok) {
    // A working domain gets a few chances before it counts as broken (DNS answers can flicker).
    if (d.status === 'active' && d.fails < 2) return save(d, { checked_at: now, fails: d.fails + 1 });
    const detail =
      dns.detail || (d.status === 'active' ? 'Your record is gone, so your tag cannot reach us. Add it back.' : '');
    return save(d, { status: 'dns', detail, checked_at: now, fails: 0 });
  }

  if (cloudflareOn() && d.provider !== 'demo') {
    try {
      let h: CfHostname;
      if (!d.provider_id) {
        // Created only now, once the record is right: unfinished setups cost nothing and can't claim a name.
        h = await cfCreate(d.hostname);
        d = await save(d, { provider: 'cloudflare', provider_id: h.id });
      } else {
        try {
          h = await cf<CfHostname>('GET', `/${d.provider_id}`);
        } catch (e) {
          if (!(e instanceof CfError && e.status === 404)) throw e;
          h = await cfCreate(d.hostname);
          d = await save(d, { provider_id: h.id });
        }
      }
      const ssl = h.ssl?.status ?? '';
      if (/timed_out$/.test(ssl)) {
        if (opts.nudge)
          await cf('PATCH', `/${d.provider_id}`, { ssl: SSL_SETTINGS }).catch(
            orElse(undefined, '[proxy] asking Cloudflare to look at the certificate again', d.hostname),
          );
        return save(d, {
          status: 'error',
          detail: opts.nudge
            ? 'Trying the certificate again.'
            : 'The certificate request ran out of time. Press Check now to try again.',
          checked_at: now,
          fails: 0,
        });
      }
      if (!(h.status === 'active' && ssl === 'active')) {
        // A no-change update makes Cloudflare look again right away.
        const nudge = opts.nudge || now - d.nudged_at > 10 * 60_000;
        if (nudge)
          await cf('PATCH', `/${d.provider_id}`, { ssl: SSL_SETTINGS }).catch(
            orElse(undefined, '[proxy] asking Cloudflare to look at the certificate again', d.hostname),
          );
        return save(d, {
          status: 'ssl',
          detail: certProblem(h),
          checked_at: now,
          fails: 0,
          nudged_at: nudge ? now : d.nudged_at,
        });
      }
    } catch (e) {
      // Our side or Cloudflare's: never blame the customer, try again on the next round.
      console.error('[proxy] cloudflare', d.hostname, (e as Error).message);
      return save(d, { checked_at: now });
    }
  }

  if (await deps.probe(d)) {
    return save(d, { status: 'active', detail: '', checked_at: now, fails: 0, active_at: d.active_at || now });
  }
  // The record and the certificate are right but the page doesn't answer: that's on our side.
  if (d.provider === 'cloudflare')
    console.warn(`[proxy] ${d.hostname}: certificate is active but the domain does not reach this server`);
  if (d.status === 'active' && d.fails < 2) return save(d, { checked_at: now, fails: d.fails + 1 });
  return save(d, { status: 'ssl', detail: '', checked_at: now, fails: 0 });
}

// changes from the dashboard

function newToken(): string {
  // Starts with a letter, looks like any other asset folder. Random per site so no block list can name it.
  const a = 'abcdefghijklmnopqrstuvwxyz';
  const b = a + '0123456789';
  const bytes = randomBytes(8);
  return Array.from(bytes, (x, i) => (i === 0 ? a[x % a.length] : b[x % b.length])).join('');
}

/** Start using (or switch to) a tracking domain. */
export async function setDomain(site: Site, input: string): Promise<ProxyDomain> {
  if (!proxyAvailable()) throw new HttpError(400, 'This is not switched on for this server yet.');
  const why = whyNotPossible(site);
  if (why) throw new HttpError(400, why);
  const hostname = cleanHostname(site, input);
  const current = await proxyForSite(site.id);
  if (current?.hostname === hostname) return checkDomain(current, { nudge: true });
  const other = await proxyForHost(hostname);
  if (other) throw new HttpError(409, `${hostname} is already connected to another website.`);
  const root = rootDomain(bareDomain(site));
  if (await nameTaken(hostname, root)) {
    const idea = await freeName(root, hostname);
    throw new HttpError(
      409,
      `${hostname} is already used by something else. Pick another name so that keeps working${idea ? `, like ${idea}` : ''}.`,
    );
  }
  if (current) await removeDomain(site.id);
  const now = deps.now();
  await write(
    `INSERT INTO proxy_domains (site_id, hostname, token, status, provider, created_at, since) VALUES (?, ?, ?, 'dns', ?, ?, ?)`,
    site.id,
    hostname,
    newToken(),
    cloudflareOn() ? 'cloudflare' : 'dns',
    now,
    now,
  );
  return checkDomain((await proxyForSite(site.id))!);
}

export async function removeDomain(siteId: string): Promise<void> {
  const d = await proxyForSite(siteId);
  if (!d) return;
  await write('DELETE FROM proxy_domains WHERE site_id = ?', siteId);
  await releaseProvider(d);
}

/** Only for the demo: a domain that always shows as working. */
export async function setDemoDomain(
  siteId: string,
  hostname: string,
  token: string,
  hits: number,
  now = Date.now(),
): Promise<void> {
  await write(
    `INSERT INTO proxy_domains (site_id, hostname, token, status, provider, created_at, since, checked_at, active_at, last_hit_at, hits_day, hits_today)
     VALUES (?, ?, ?, 'active', 'demo', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id) DO UPDATE SET hostname = excluded.hostname, token = excluded.token, status = excluded.status, provider = excluded.provider,
       created_at = excluded.created_at, since = excluded.since, checked_at = excluded.checked_at, active_at = excluded.active_at,
       last_hit_at = excluded.last_hit_at, hits_day = excluded.hits_day, hits_today = excluded.hits_today`,
    siteId,
    hostname,
    token,
    now - 86_400_000 * 12,
    now - 86_400_000 * 12,
    now,
    now - 86_400_000 * 12,
    now,
    new Date(now).toISOString().slice(0, 10),
    hits,
  );
}

// traffic through the domain

const pendingHits = new Map<string, number>();

export function noteHit(siteId: string): void {
  pendingHits.set(siteId, (pendingHits.get(siteId) ?? 0) + 1);
}

async function flushHits(now = deps.now()): Promise<void> {
  if (!pendingHits.size) return;
  const day = new Date(now).toISOString().slice(0, 10);
  const batch = [...pendingHits];
  pendingHits.clear();
  for (const [siteId, n] of batch) {
    await write(
      `UPDATE proxy_domains SET last_hit_at = ?, hits_today = CASE WHEN hits_day = ? THEN hits_today + ? ELSE ? END, hits_day = ? WHERE site_id = ?`,
      now,
      day,
      n,
      n,
      day,
      siteId,
    );
  }
}

// what the dashboard shows

function proxyBase(d: Pick<ProxyDomain, 'hostname' | 'token'>): string {
  return `https://${d.hostname}/${d.token}`;
}

export function proxyTag(
  site: Pick<Site, 'domain'>,
  d: Pick<ProxyDomain, 'hostname' | 'token'>,
  attribution = false,
): string {
  const base = proxyBase(d);
  return `<script defer src="${base}/s.js" data-api="${base}/e" data-site="${site.domain}"${attribution ? ' data-attribution="true"' : ''}></script>`;
}

/** The tag this site should use: through its own domain once that works. */
export async function activeProxy(siteId: string): Promise<ProxyDomain | null> {
  const d = await proxyForSite(siteId);
  return d?.status === 'active' ? d : null;
}

export async function proxyView(site: Site) {
  await flushHits();
  const domain = bareDomain(site);
  const root = rootDomain(domain);
  const d = await proxyForSite(site.id);
  const today = new Date(deps.now()).toISOString().slice(0, 10);
  return {
    available: proxyAvailable(),
    blocked_reason: d?.provider === 'demo' ? null : whyNotPossible(site),
    root,
    target: proxyTarget(),
    suggestion: 'data',
    domain: d
      ? {
          hostname: d.hostname,
          status: d.status,
          detail: d.detail,
          since: d.since,
          checked_at: d.checked_at || null,
          active_at: d.active_at || null,
          last_hit_at: d.last_hit_at || null,
          hits_today: d.hits_day === today ? d.hits_today : 0,
          record: {
            type: 'CNAME',
            name: d.hostname.endsWith('.' + root) ? d.hostname.slice(0, -(root.length + 1)) : d.hostname,
            value: proxyTarget(),
          },
          snippet: proxyTag(site, d),
          snippet_attribution: proxyTag(site, d, true),
          script_src: `${proxyBase(d)}/s.js`,
          api: `${proxyBase(d)}/e`,
        }
      : null,
  };
}

// background loop

const MIN = 60_000;
const DAY = 86_400_000;

/** How long to wait between checks: often while someone is setting up, rarely once it works. */
export function checkEvery(d: ProxyDomain, now: number): number {
  if (d.status === 'active') return d.fails ? 10 * MIN : DAY;
  const age = now - d.since;
  if (age < 30 * MIN) return MIN;
  if (age < 3 * DAY) return 10 * MIN;
  return 60 * MIN;
}

/** Give up on setups that were never finished, and on domains that stayed broken. Frees the name and the cost. */
export function isAbandoned(d: ProxyDomain, now: number): boolean {
  if (d.provider === 'demo' || d.status === 'active') return false;
  return d.active_at ? now - d.since > 30 * DAY : now - d.created_at > 7 * DAY;
}

let running = false;

export async function proxyTick(now = deps.now()): Promise<number> {
  if (running) return 0;
  running = true;
  let checked = 0;
  try {
    await flushHits(now);
    const all = await db.all<ProxyDomain>("SELECT * FROM proxy_domains WHERE provider != 'demo'");
    for (const d of all) {
      if (isAbandoned(d, now)) {
        await removeDomain(d.site_id);
        continue;
      }
      if (now - d.checked_at < checkEvery(d, now)) continue;
      if (checked >= 50) break;
      checked++;
      try {
        await checkDomain(d);
      } catch (e) {
        console.error('[proxy] check', d.hostname, (e as Error).message);
      }
    }
    if (cloudflareOn()) {
      for (const o of await db.all<{ provider_id: string; hostname: string }>(
        'SELECT provider_id, hostname FROM proxy_orphans LIMIT 20',
      )) {
        try {
          await cf('DELETE', `/${o.provider_id}`);
          await db.run('DELETE FROM proxy_orphans WHERE provider_id = ?', o.provider_id);
        } catch (e) {
          if (e instanceof CfError && e.status === 404)
            await db.run('DELETE FROM proxy_orphans WHERE provider_id = ?', o.provider_id);
        }
      }
    }
  } finally {
    running = false;
  }
  return checked;
}

export function startProxyLoop(): () => void {
  if (!proxyAvailable()) return () => {};
  const timer = setInterval(() => void proxyTick().catch((e) => console.error('[proxy]', e)), MIN);
  return async () => {
    clearInterval(timer);
    await flushHits();
  };
}
