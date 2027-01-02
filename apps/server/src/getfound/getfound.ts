import { resolveNs, resolveTxt } from 'node:dns/promises';
import { pool, type Fetcher } from '@ranktape/engine';
import { proofTag, proofWay, type ProofWay } from '@ranktape/shared/src/google-proof';
import { OPENED_PAGE } from '../analytics/counted';
import type { Ask } from '../connect/composio';
import { db, ownHostnames, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { engineFetcher } from '../grow/fetcher';
import { onSitemapChecked, openPage, sitemapStatus, startSitemapCheck, tellBing, tellGoogle } from '../grow/sitemap';
import * as indexnow from '../growth/indexnow';
import {
  askGoogle,
  cacheAccessToken,
  GSC_WRITE_SCOPE,
  gscState,
  keepPick,
  leaveOther,
  listProperties,
  matchProperty,
  syncGsc,
  VERIFY_SCOPE,
} from '../gsc/gsc';
import { SOON, again } from '../gsc/patience';
import { googleEnabled, googleUser, type GoogleTokens } from '../lib/google';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';
import { cleanPath, keyOf } from './paths';
import { waiting } from './waiting';
import { builtWith } from '../setup/check';
import { integrationFor, saveIntegration, setIntegrationStatus, type Integration } from '../revenue/integrations';

export { VERIFY_SCOPE };
const FULL_VERIFY_SCOPE = 'https://www.googleapis.com/auth/siteverification';
const VERIFY_API = 'https://www.googleapis.com/siteVerification/v1';
const GSC_API = 'https://www.googleapis.com/webmasters/v3';
/** The sitemaps protocol's limit for one file (sitemaps.org/protocol.html). */
export const MAX_URLS = 50_000;
/** Pages we open ourselves in one build, when nothing has checked them yet. */
const MAX_OPEN = 300;
/** Where Bing's import from Search Console starts (the Bing post above). */
const BING_START = 'https://www.bing.com/toolbox/webmaster';
const BING_STEPS = (domain: string): string[] => [
  'Sign in to Bing Webmaster Tools.',
  'Press Import, next to Google Search Console.',
  `Allow, pick ${domain}, press Import.`,
];

export type Method = 'FILE' | 'META' | 'DNS_TXT';
/**
 * Google's own tags, when they are on the site already: whoever runs that Analytics or Tag Manager has
 * nothing to add.
 */
type TagMethod = 'ANALYTICS' | 'TAG_MANAGER';
export type Look = 'there' | 'missing' | 'wrong' | 'unreachable';
export interface Seen {
  at: number;
  file: Look;
  meta: Look;
  dns: Look;
}

export interface Proof {
  /** the URL-prefix property, as the site answers: https://example.com/ or https://www.example.com/ */
  site: string;
  /** the Domain property's name, without www */
  domain: string;
  /** FILE: the file's name, like google12cfc68677988bb4.html */
  file: string | null;
  /** META: the tag's content value */
  meta: string | null;
  /** DNS_TXT: the TXT record's value */
  dns: string | null;
  askedAt: number;
  verifiedBy: Method | TagMethod | null;
  verifiedAt: number | null;
  /** what our last look at the live site found */
  seen: Seen | null;
  /** what the site is built with, so the owner is told the one place where the line goes */
  platform?: string | null;
}

type HttpFetch = typeof fetch;
export type TxtLookup = (name: string) => Promise<string[][]>;
export type NsLookup = (name: string) => Promise<string[]>;

const bare = (domain: string) =>
  domain
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/:\d+$/, '');
const parse = (u: string): URL | null => (URL.canParse(u) ? new URL(u) : null);

/** Google gave both permissions this needs: adding a property, and proving a new site. */
export function hasScopes(granted: string | undefined): boolean {
  const s = (granted ?? '').split(/\s+/);
  return s.includes(GSC_WRITE_SCOPE) && (s.includes(VERIFY_SCOPE) || s.includes(FULL_VERIFY_SCOPE));
}

export function proofOf(i: Integration | null | undefined): Proof | null {
  const f = i?.config.found as Proof | undefined;
  return f && typeof f.site === 'string' ? f : null;
}

export async function liveSite(domain: string, fetcher: Fetcher = engineFetcher): Promise<string> {
  const d = bare(domain);
  const res = await fetcher(`https://${domain}/`, { timeoutMs: 8000, maxBytes: 50_000 });
  if (res.status === 0) console.error('[found] home page did not answer', domain, res.error);
  const u = res.status > 0 && res.status < 400 ? parse(res.url) : null;
  if (u && (u.hostname === d || u.hostname === `www.${d}`)) return `${u.protocol}//${u.host}/`;
  return `https://${domain}/`;
}

/** An Ask that carries an access token we were just given. */
export function bearer(token: string, fetcher: HttpFetch = fetch): Ask {
  return (url, init = {}) =>
    fetcher(url, {
      method: init.method,
      body: init.body,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(15_000),
    });
}

const identOf = (p: Pick<Proof, 'site' | 'domain'>, m: Method) =>
  m === 'DNS_TXT' ? { type: 'INET_DOMAIN', identifier: p.domain } : { type: 'SITE', identifier: p.site };

/**
 * The tag Google gives for META is the whole tag: we keep its content value, and write the tag out again
 * ourselves.
 */
export function metaContent(token: string): string | null {
  const t = token.trim();
  const v = t.startsWith('<') ? t.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1] : t;
  return v && /^[\w-]{10,200}$/.test(v) ? v : null;
}

export const fileContents = (file: string) => `google-site-verification: ${file}`;
export const metaTag = proofTag;

/** Google's three ways for this site: a file and a tag for the address, a TXT record for the whole domain. */
export async function askTokens(
  ask: Ask,
  where: Pick<Proof, 'site' | 'domain'>,
): Promise<Pick<Proof, 'file' | 'meta' | 'dns'>> {
  const out: Pick<Proof, 'file' | 'meta' | 'dns'> = { file: null, meta: null, dns: null };
  const failed: string[] = [];
  for (const m of ['FILE', 'META', 'DNS_TXT'] as const) {
    const res = await ask(`${VERIFY_API}/token`, {
      method: 'POST',
      body: JSON.stringify({ verificationMethod: m, site: identOf(where, m) }),
    });
    if (!res.ok) {
      failed.push(`${m} ${res.status}`);
      continue;
    }
    const token = String(((await res.json()) as { token?: unknown }).token ?? '').trim();
    // The file's name becomes a path on the site and in the owner's project: nothing but a plain name gets
    // through.
    if (m === 'FILE') out.file = /^[A-Za-z0-9_-]{1,100}\.html$/.test(token) ? token : null;
    else if (m === 'META') out.meta = metaContent(token);
    else out.dns = /^[\x21-\x7e]{1,255}$/.test(token) ? token : null;
    if (!out[m === 'FILE' ? 'file' : m === 'META' ? 'meta' : 'dns']) failed.push(`${m} gave an odd token`);
  }
  if (failed.length) console.error('[found] Google gave no token for', where.domain, failed.join(', '));
  if (!out.file && !out.meta && !out.dns)
    throw new Error(
      `Google gave no way to prove ${where.domain} is yours (${failed.join(', ')}). Try again in a minute.`,
    );
  return out;
}

// looking before asking Google

async function lookFile(url: string, file: string, fetcher: Fetcher): Promise<Look> {
  const res = await fetcher(url, { timeoutMs: 8000, maxBytes: 10_000 });
  if (res.status === 0) return 'unreachable';
  if (res.status !== 200) return 'missing';
  // A site that answers every address with its home page says 200 here too, so only the exact words count.
  return res.text.trim() === fileContents(file) ? 'there' : 'wrong';
}

/** Is the tag in the head of this page, with exactly this content? */
export function hasMeta(html: string, content: string): boolean {
  const end = html.search(/<\/head>/i);
  const head = end >= 0 ? html.slice(0, end) : html;
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = tag.match(/\bname\s*=\s*(["']?)([^"'\s>]+)\1/i)?.[2];
    const value = tag.match(/\bcontent\s*=\s*(["'])(.*?)\1/i)?.[2] ?? tag.match(/\bcontent\s*=\s*([^\s"'>]+)/i)?.[1];
    if (name?.toLowerCase() === 'google-site-verification' && value === content) return true;
  }
  return false;
}

async function lookMeta(site: string, content: string, fetcher: Fetcher): Promise<Look> {
  const res = await fetcher(site, { timeoutMs: 8000, maxBytes: 1_500_000 });
  if (res.status === 0) return 'unreachable';
  if (res.status >= 400) return 'missing';
  return hasMeta(res.text, content) ? 'there' : 'missing';
}

const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND']);

/**
 * Google's own tags in the head of the page, as it is sent (Google's checker runs no scripts). It takes
 * gtag.js or analytics.js for Analytics, and the container's snippet for Tag Manager. Whether they are this
 * account's is Google's to say.
 */
export function googleTags(html: string): TagMethod[] {
  const end = html.search(/<\/head>/i);
  const head = (end >= 0 ? html.slice(0, end) : html).replace(/<!--[\s\S]*?-->/g, '');
  const out: TagMethod[] = [];
  if (/googletagmanager\.com\/gtag\/js\?|google-analytics\.com\/analytics\.js/.test(head)) out.push('ANALYTICS');
  if (/googletagmanager\.com\/gtm\.js/.test(head) && /\bGTM-[A-Z0-9]{4,12}\b/.test(head)) out.push('TAG_MANAGER');
  return out;
}

async function lookTxt(domain: string, value: string, txt: TxtLookup): Promise<Look> {
  try {
    return (await txt(domain)).some((r) => r.join('').trim() === value) ? 'there' : 'missing';
  } catch (e) {
    if (NO_RECORD.has((e as { code?: string }).code ?? '')) return 'missing';
    console.error('[found] DNS did not answer', domain, (e as Error).message);
    return 'unreachable';
  }
}

/**
 * What the live site shows now: the file, the tag and the record, each checked by us. Nothing is asked of
 * Google.
 */
export async function lookForProof(
  p: Proof,
  deps: { fetcher?: Fetcher; txt?: TxtLookup; now?: number } = {},
): Promise<Seen> {
  const fetcher = deps.fetcher ?? engineFetcher;
  const [file, meta, dns] = await Promise.all([
    p.file ? lookFile(p.site + p.file, p.file, fetcher) : ('missing' as const),
    p.meta ? lookMeta(p.site, p.meta, fetcher) : ('missing' as const),
    p.dns ? lookTxt(p.domain, p.dns, deps.txt ?? resolveTxt) : ('missing' as const),
  ]);
  return { at: deps.now ?? Date.now(), file, meta, dns };
}

/** The words Google gave with a refusal, when it gave any. */
function googleSaid(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } };
    return typeof j.error?.message === 'string' ? j.error.message.slice(0, 200) : '';
  } catch {
    return text.slice(0, 120);
  }
}

// the Google sign-in, and the proof

export interface FoundDeps {
  google?: HttpFetch;
  fetcher?: Fetcher;
  txt?: TxtLookup;
  now?: number;
  /** what runs once the site is in Search Console: the first import, and the sitemap if there is one */
  after?: (site: Site) => Promise<void>;
}

/** Once the site is in Search Console: read its first days, and send the sitemap when one is live. */
async function firstSteps(site: Site): Promise<void> {
  void syncGsc(site, { days: 90 }).catch((e) => console.error('[found] first sync', site.domain, (e as Error).message));
  const check = await sitemapStatus(site);
  if (check?.state === 'done' && check.found)
    await tellGoogle(site).catch((e) =>
      console.error('[found] sending the sitemap', site.domain, (e as Error).message),
    );
}

/**
 * Back from the Google sign-in that asked for both permissions. A property this account already has is used
 * as it is; otherwise Google gives the three ways to prove the site, and they are kept for the owner (or
 * their AI) to use.
 */
export async function startFound(
  site: Site,
  tokens: GoogleTokens,
  connectedBy: string | null,
  deps: FoundDeps = {},
): Promise<'gsc' | 'found'> {
  if (!tokens.refresh_token) throw new Error('Google gave no lasting access.');
  const google = deps.google ?? fetch;
  const props = await again(() => listProperties(tokens.access_token, google), SOON);
  const property = keepPick(matchProperty(site.domain, props), await integrationFor(site.id, 'gsc'), props);
  await leaveOther(site, property);
  const account = await googleUser(tokens.access_token, google)
    .then((u) => u.email)
    .catch((e) => {
      console.error('[found] reading the Google profile', site.domain, (e as Error).message);
      return null;
    });
  const base = {
    via: 'oauth',
    properties: props.map((x) => x.siteUrl).slice(0, 100),
    account,
    connectedBy,
    initialSyncDone: false,
    lastSyncAt: 0,
    canSubmit: true,
  };
  if (property) {
    const i = await saveIntegration(site.id, 'gsc', { secret: tokens.refresh_token, config: { ...base, property } });
    cacheAccessToken(i.id, tokens.access_token, tokens.expires_in);
    await setIntegrationStatus(i.id, 'ok');
    await (deps.after ?? firstSteps)(site);
    return 'gsc';
  }
  const where = { site: await liveSite(site.domain, deps.fetcher), domain: bare(site.domain) };
  const [got, home] = await Promise.all([
    askTokens(bearer(tokens.access_token, google), where),
    (deps.fetcher ?? engineFetcher)(where.site, { timeoutMs: 8000, maxBytes: 1_500_000 }),
  ]);
  const html = home.status > 0 && home.status < 400 ? home.text : '';
  const found: Proof = {
    ...where,
    ...got,
    platform: builtWith(html, site.domain),
    askedAt: deps.now ?? Date.now(),
    verifiedBy: null,
    verifiedAt: null,
    seen: null,
  };
  const i = await saveIntegration(site.id, 'gsc', {
    secret: tokens.refresh_token,
    config: { ...base, property: null, found },
  });
  cacheAccessToken(i.id, tokens.access_token, tokens.expires_in);
  await setIntegrationStatus(i.id, 'ok');
  if (await proveWithTags(site, i, found, googleTags(html), deps)) return 'gsc';
  waiting.set(site.id, { asked: found.askedAt, looked: found.askedAt });
  return 'found';
}

/**
 * Nothing to add when Google's Analytics or Tag Manager is on the site already and belongs to the account
 * that just said yes. When it belongs to another one, Google says so, and the owner gets the line to add as
 * before.
 */
async function proveWithTags(
  site: Site,
  i: Integration,
  proof: Proof,
  tags: TagMethod[],
  deps: FoundDeps,
): Promise<boolean> {
  if (!tags.length) return false;
  try {
    const ask = await askGoogle(i, deps.google ?? fetch);
    for (const m of tags) {
      const res = await ask(`${VERIFY_API}/webResource?verificationMethod=${m}`, {
        method: 'POST',
        body: JSON.stringify({ site: { type: 'SITE', identifier: proof.site } }),
      });
      if (res.ok) {
        await proven(site, i, ask, proof, m, proof.site, deps);
        return true;
      }
      console.error(
        '[found] the Google tag on the site is not a proof',
        site.domain,
        m,
        res.status,
        googleSaid(await res.text()),
      );
    }
  } catch (e) {
    // It was only a short cut. The usual way is still open, and the owner sees that one.
    console.error('[found] proving with the tag on the site', site.domain, (e as Error).message);
  }
  return false;
}

/** Google agrees the site is theirs: into Search Console with it, as this website's property. */
async function proven(
  site: Site,
  i: Integration,
  ask: Ask,
  proof: Proof,
  method: Method | TagMethod,
  property: string,
  deps: FoundDeps,
  seen: Seen | null = proof.seen,
): Promise<void> {
  const added = await ask(`${GSC_API}/sites/${encodeURIComponent(property)}`, { method: 'PUT' });
  if (!added.ok)
    throw new Error(
      `Google agrees the site is yours, but didn't add it to Search Console (${added.status}). Press Check again.`,
    );
  const had = (i.config.properties as string[] | undefined) ?? [];
  const saved = await saveIntegration(site.id, 'gsc', {
    config: {
      property,
      properties: [...new Set([...had, property])].slice(0, 100),
      initialSyncDone: false,
      lastSyncAt: 0,
      found: { ...proof, seen, verifiedBy: method, verifiedAt: deps.now ?? Date.now() },
    },
  });
  await setIntegrationStatus(saved.id, 'ok');
  waiting.delete(site.id);
  await (deps.after ?? firstSteps)(site);
  publish(site.id, 'grow', { type: 'connect' });
}

export type CheckResult =
  | { state: 'verified'; property: string; method: Method }
  | { state: 'already'; property: string }
  | { state: 'not-asked' }
  | { state: 'not-there'; seen: Seen }
  | { state: 'google-said-no'; seen: Seen; message: string };

const SEEN_KEY = { FILE: 'file', META: 'meta', DNS_TXT: 'dns' } as const;

/**
 * Look at the live site first; only a proof that is really there is shown to Google. Then the site is added
 * to the owner's Search Console (the whole domain when DNS proved it, the address otherwise) and becomes this
 * site's property.
 */
export async function checkAndVerify(site: Site, deps: FoundDeps = {}): Promise<CheckResult> {
  const i = await integrationFor(site.id, 'gsc');
  const proof = proofOf(i);
  if (i?.has_secret && i.config.property) return { state: 'already', property: String(i.config.property) };
  if (!i?.has_secret || !proof) return { state: 'not-asked' };
  const now = deps.now ?? Date.now();
  const seen = await lookForProof(proof, { ...deps, now });
  await saveIntegration(site.id, 'gsc', { config: { found: { ...proof, seen } } });
  // The record proves the whole domain, so it goes first when it is there.
  const ready = (['DNS_TXT', 'FILE', 'META'] as const).filter((m) => seen[SEEN_KEY[m]] === 'there');
  if (!ready.length) return { state: 'not-there', seen };

  const ask = await askGoogle(i, deps.google ?? fetch);
  let method: Method | null = null;
  let said = '';
  for (const m of ready) {
    const res = await ask(`${VERIFY_API}/webResource?verificationMethod=${m}`, {
      method: 'POST',
      body: JSON.stringify({ site: identOf(proof, m) }),
    });
    if (res.ok) {
      method = m;
      break;
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403)
      throw new Error('Google says RankTape may not prove sites for this account any more. Press Add to Google again.');
    if (res.status >= 500) throw new Error(`Google didn't answer (${res.status}). Try again in a minute.`);
    said = googleSaid(text) || `Google answered ${res.status}`;
    console.error('[found] Google did not accept the proof', site.domain, m, res.status, said);
  }
  if (!method) return { state: 'google-said-no', seen, message: said };

  const property = method === 'DNS_TXT' ? `sc-domain:${proof.domain}` : proof.site;
  await proven(site, i, ask, proof, method, property, { ...deps, now }, seen);
  return { state: 'verified', property, method };
}

/** The result in the words the screen and the owner's AI use. */
export function checkWords(r: CheckResult): string {
  if (r.state === 'verified' || r.state === 'already')
    return `Done: Google knows the site is yours, and ${r.property.replace(/^sc-domain:/, '')} is in Search Console.`;
  if (r.state === 'not-asked') return 'Add the site to Google first.';
  if (r.state === 'google-said-no') return `We can see the proof, but Google said: ${r.message}`;
  const s = r.seen;
  if (s.file === 'wrong') return 'The file is there, but its words are not the ones Google gave. Copy them exactly.';
  if (s.file === 'unreachable' && s.meta === 'unreachable') return "We couldn't reach the site. Is it live?";
  return 'Not there yet. Add the file (or the DNS record), deploy, then check again.';
}

// the DNS host

/** A domain's nameservers name the place its DNS records are changed. Links go to that place's own DNS page. */
const HOSTS: Array<{ test: RegExp; name: string; url: (domain: string) => string }> = [
  {
    test: /\.ns\.cloudflare\.com$/,
    name: 'Cloudflare',
    url: () => 'https://dash.cloudflare.com/?to=/:account/:zone/dns/records',
  },
  { test: /\.vercel-dns\.com$/, name: 'Vercel', url: () => 'https://vercel.com/dashboard/domains' },
  // Netlify DNS answers from NS1's servers (dns1.p0N.nsone.net). Another NS1 customer would be sent to
  // Netlify: rare.
  { test: /\.nsone\.net$/, name: 'Netlify', url: () => 'https://app.netlify.com/' },
  {
    test: /\.registrar-servers\.com$/,
    name: 'Namecheap',
    url: (d) => `https://ap.www.namecheap.com/Domains/DomainControlPanel/${d}/advancedns`,
  },
  { test: /\.domaincontrol\.com$/, name: 'GoDaddy', url: (d) => `https://dcc.godaddy.com/manage/${d}/dns` },
  { test: /\.dns-parking\.com$/, name: 'Hostinger', url: (d) => `https://hpanel.hostinger.com/domain/${d}/dns` },
  // Google Domains moved to Squarespace and kept its nameservers.
  {
    test: /\.(googledomains|squarespacedns)\.com$/,
    name: 'Squarespace',
    url: (d) => `https://account.squarespace.com/domains/managed/${d}/dns/dns-settings`,
  },
  { test: /\.porkbun\.com$/, name: 'Porkbun', url: () => 'https://porkbun.com/account/domainsSpeedy' },
];

const nsCache = new Map<string, { at: number; host: { name: string; url: string } | null }>();

/** Where this domain's DNS is changed, when its nameservers say so. A subdomain is looked up at its parent. */
export async function dnsHost(
  domain: string,
  ns: NsLookup = resolveNs,
  now = Date.now(),
): Promise<{ name: string; url: string } | null> {
  const d = bare(domain);
  const hit = nsCache.get(d);
  if (hit && now - hit.at < 3_600_000) return hit.host;
  let servers: string[] = [];
  for (const name of [d, d.split('.').slice(1).join('.')]) {
    if (!name.includes('.')) break;
    try {
      servers = await ns(name);
      if (servers.length) break;
    } catch (e) {
      if (!NO_RECORD.has((e as { code?: string }).code ?? '')) {
        console.error('[found] nameservers', name, (e as Error).message);
        return null;
      }
    }
  }
  const seen = servers.map((s) => s.toLowerCase().replace(/\.$/, ''));
  const h = HOSTS.find((x) => seen.some((s) => x.test.test(s)));
  const host = h ? { name: h.name, url: h.url(d) } : null;
  if (nsCache.size > 5000) nsCache.clear();
  nsCache.set(d, { at: now, host });
  return host;
}

// no sitemap? make one

type Known = 'ok' | 'broken' | 'moved' | 'hidden';
interface Candidate {
  path: string;
  views: number;
  known?: { state: Known; at: number };
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function sitemapXml(origin: string, paths: string[]): string {
  const o = new URL(origin).origin;
  const locs = paths
    .map((p) => parse(new URL(p, o).href))
    .filter((u): u is URL => Boolean(u && u.origin === o))
    .slice(0, MAX_URLS)
    .map((u) => `  <url><loc>${xmlEscape(u.href)}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locs.join('\n')}\n</urlset>\n`;
}

/**
 * Pages real people opened on the site in the last 90 days, most opened first. Only opened pages count
 * (counted.ts).
 */
async function openedPages(site: Site): Promise<Array<{ path: string; views: number }>> {
  const rows = await query<{ path: string; views: number | string }>(
    `SELECT path, count() AS views FROM ${EVENTS}
     WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts > now() - INTERVAL 90 DAY AND hostname IN {hosts:Array(String)}
     GROUP BY path ORDER BY count() DESC LIMIT 60000`,
    { site: site.id, hosts: ownHostnames(site) },
  );
  return rows.map((r) => ({ path: r.path, views: Number(r.views) }));
}

/** What the latest finished site check saw, page by page. */
async function auditedPages(siteId: string): Promise<Array<{ path: string; state: Known; at: number }>> {
  const a = await db.get<{ id: string; finished_at: number | null }>(
    "SELECT id, finished_at FROM audits WHERE site_id = ? AND status = 'done' ORDER BY started_at DESC LIMIT 1",
    siteId,
  );
  if (!a) return [];
  const rows = await db.all<{ url: string; status: number; final_url: string | null }>(
    'SELECT url, status, final_url FROM audit_pages WHERE audit_id = ? LIMIT 60000',
    a.id,
  );
  const out: Array<{ path: string; state: Known; at: number }> = [];
  for (const r of rows) {
    const u = parse(r.url);
    if (!u) continue;
    const f = r.final_url ? parse(r.final_url) : u;
    const code = Number(r.status);
    const state: Known =
      code !== 200 ? 'broken' : !f || f.host !== u.host || keyOf(f.pathname) !== keyOf(u.pathname) ? 'moved' : 'ok';
    out.push({ path: u.pathname, state, at: Number(a.finished_at ?? 0) });
  }
  return out;
}

/** Pages we opened ourselves for a sitemap, kept a day: building it again doesn't open them again. */
const opened = new Map<string, Map<string, { state: Known; at: number }>>();
const DAY = 86_400_000;

export interface BuiltSitemap {
  origin: string;
  /** where it goes on the site */
  url: string;
  xml: string;
  count: number;
  /** pages that were left out, and why */
  left: { broken: number; moved: number; hidden: number; unchecked: number; over: number };
  robotsLine: string;
  builtAt: number;
}

const built = new Map<string, BuiltSitemap>();
const BUILT_MS = 10 * 60_000;
export const cachedSitemap = (siteId: string, now = Date.now()): BuiltSitemap | null => {
  const b = built.get(siteId);
  return b && now - b.builtAt < BUILT_MS ? b : null;
};

/**
 * A sitemap from pages RankTape knows are real: opened by visitors in the last 90 days, or found by the
 * sitemap or site check, home page first. A page goes in only if it answered 200 (not moved, not hidden) the
 * last time anything opened it; pages nothing has opened yet are opened now, a few at a time, until the
 * deadline.
 */
export async function buildSitemap(
  site: Site,
  deps: {
    opened?: (site: Site) => Promise<Array<{ path: string; views: number }>>;
    fetcher?: Fetcher;
    now?: number;
    deadlineMs?: number;
    origin?: string;
  } = {},
): Promise<BuiltSitemap> {
  const now = deps.now ?? Date.now();
  const fetcher = deps.fetcher ?? engineFetcher;
  const origin = new URL(deps.origin ?? (await liveSite(site.domain, fetcher))).origin;
  const [visited, check, audited] = await Promise.all([
    (deps.opened ?? openedPages)(site),
    sitemapStatus(site),
    auditedPages(site.id),
  ]);

  const pages = new Map<string, Candidate>();
  const add = (raw: string, views: number, known?: { state: Known; at: number }) => {
    const path = cleanPath(raw);
    if (!path) return;
    const key = keyOf(path);
    const had = pages.get(key);
    if (!had) return void pages.set(key, { path, views, known });
    had.views += views;
    if (known && (!had.known || known.at > had.known.at)) had.known = known;
  };
  add('/', 0);
  for (const v of visited) add(v.path, v.views);
  for (const p of check?.pages ?? [])
    if (p.state !== 'waiting') add(p.path, 0, { state: p.state, at: check?.finishedAt ?? 0 });
  for (const a of audited) add(a.path, 0, { state: a.state, at: a.at });

  let mine = opened.get(site.id);
  if (!mine) opened.set(site.id, (mine = new Map()));
  for (const [k, v] of mine) if (now - v.at > DAY) mine.delete(k);
  const stateOf = (key: string, c: Candidate) => {
    const own = mine!.get(key);
    return own && (!c.known || own.at >= c.known.at) ? own.state : c.known?.state;
  };
  const byViews = (a: Candidate, b: Candidate) =>
    a.path === '/' ? -1 : b.path === '/' ? 1 : b.views - a.views || a.path.localeCompare(b.path);
  const unchecked = [...pages.entries()]
    .filter(([k, c]) => !stateOf(k, c))
    .sort((a, b) => byViews(a[1], b[1]))
    .slice(0, MAX_OPEN);
  const stop = Date.now() + (deps.deadlineMs ?? 15_000);
  await pool(unchecked, 8, async ([key, c]) => {
    if (Date.now() > stop) return;
    const r = await openPage(origin + c.path, fetcher);
    mine!.set(key, { state: r.state as Known, at: Date.now() });
  });

  const left = { broken: 0, moved: 0, hidden: 0, unchecked: 0, over: 0 };
  const keep: Candidate[] = [];
  for (const [k, c] of pages) {
    const s = stateOf(k, c);
    if (s === 'ok') keep.push(c);
    else if (s) left[s]++;
    else left.unchecked++;
  }
  keep.sort(byViews);
  left.over = Math.max(0, keep.length - MAX_URLS);
  const paths = keep.slice(0, MAX_URLS).map((c) => c.path);
  const url = `${origin}/sitemap.xml`;
  const b: BuiltSitemap = {
    origin,
    url,
    xml: sitemapXml(origin, paths),
    count: paths.length,
    left,
    robotsLine: `Sitemap: ${url}`,
    builtAt: now,
  };
  if (built.size > 2000) built.clear();
  built.set(site.id, b);
  return b;
}

// once the sitemap is live

/**
 * Is a sitemap answering on the live site now? A site that shows its home page for every address doesn't
 * count.
 */
export async function sitemapLive(
  site: Site,
  fetcher: Fetcher = engineFetcher,
): Promise<{ live: boolean; url: string; robots: boolean; why: string | null }> {
  const origin = new URL(await liveSite(site.domain, fetcher)).origin;
  const url = `${origin}/sitemap.xml`;
  const [res, robots] = await Promise.all([
    fetcher(url, { timeoutMs: 10_000, maxBytes: 200_000 }),
    fetcher(`${origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 200_000 }),
  ]);
  const live = res.status === 200 && /<(urlset|sitemapindex)[\s>]/i.test(res.text.slice(0, 20_000));
  const points = robots.status === 200 && /^\s*sitemap:\s*\S+/im.test(robots.text);
  const why = live
    ? null
    : res.status === 0
      ? `We couldn't reach ${origin}.`
      : res.status === 200
        ? 'Something answers there, but it is not a sitemap yet.'
        : `It answers ${res.status}: not deployed yet.`;
  return { live, url, robots: points, why };
}

/** Sites whose new sitemap goes to Google and IndexNow once the check that reads it is done. */
const sendAfterCheck = new Set<string>();

/** Google (when the site is in Search Console with sending allowed) and IndexNow, each once. */
async function sendSitemap(site: Site): Promise<{ google: boolean; bing: boolean }> {
  const out = { google: false, bing: false };
  const g = await gscState(site);
  if (g.property && g.canSubmit) {
    try {
      await tellGoogle(site);
      out.google = true;
    } catch (e) {
      console.error('[found] sending the sitemap to Google', site.domain, (e as Error).message);
    }
  }
  if ((await indexnow.status(site)).verified) {
    try {
      await tellBing(site);
      out.bing = true;
    } catch (e) {
      console.error('[found] telling IndexNow', site.domain, (e as Error).message);
    }
  }
  return out;
}

onSitemapChecked(async (site, check) => {
  if (!check.found || !sendAfterCheck.has(site.id)) return;
  sendAfterCheck.delete(site.id);
  await sendSitemap(site);
});

/** The owner's AI says the sitemap is deployed: see it, read it in the Pages check, then send it. */
export async function whenSitemapLive(
  site: Site,
  deps: { fetcher?: Fetcher; start?: (site: Site) => Promise<unknown> } = {},
) {
  const r = await sitemapLive(site, deps.fetcher);
  if (r.live) {
    sendAfterCheck.add(site.id);
    await (deps.start ?? readSoon)(site);
  }
  return r;
}

/**
 * Read the new list now, within the Pages check's own limit: each check also asks Google about up to 150
 * pages, out of 2,000 a day. Past the limit, the hourly watch notices the new list by itself, and the sitemap
 * is sent after that.
 */
async function readSoon(site: Site): Promise<void> {
  if (limits.growSitemap.take(site.id)) await startSitemapCheck(site);
}

const willSend = (siteId: string): boolean => sendAfterCheck.has(siteId);

// the four steps

export type StepId = 'sitemap' | 'google' | 'proof' | 'bing';
export type StepState = 'done' | 'next' | 'waiting';
export interface Step {
  id: StepId;
  state: StepState;
  line: string;
}

export interface TrackInput {
  domain: string;
  sitemap: {
    checked: boolean;
    running: boolean;
    failed?: boolean;
    found: boolean;
    total: number;
    sentToGoogle: boolean;
  };
  /** the map RankTape keeps for the site (map.ts), so a site needs no sitemap of its own */
  map?: { pages: number; sent: boolean } | null;
  google: { available: boolean; asked: boolean; property: string | null };
  bing: { indexnow: boolean; said: boolean };
}

export function trackOf(t: TrackInput): Step[] {
  const n = t.sitemap.total;
  const count = (k: number) => (k === 1 ? '1 page' : `${k.toLocaleString('en-US')} pages`);
  const pages = count(n);
  const proven = Boolean(t.google.property);
  return [
    t.sitemap.found
      ? {
          id: 'sitemap',
          state: 'done',
          line: !n
            ? 'Your sitemap is live.'
            : t.sitemap.sentToGoogle
              ? `Google has your list of ${pages}.`
              : `Your sitemap lists ${pages}.`,
        }
      : t.map?.pages
        ? {
            id: 'sitemap',
            state: 'done',
            line: t.map.sent
              ? `Google has our map of your ${count(t.map.pages)}.`
              : `We keep it for you: ${count(t.map.pages)}. No file to add.`,
          }
        : {
            id: 'sitemap',
            state: 'next',
            line: t.sitemap.running
              ? 'Looking for your sitemap.'
              : !t.sitemap.checked
                ? 'First we look for your sitemap.'
                : t.sitemap.failed
                  ? "We couldn't read your site. Check again."
                  : 'No sitemap yet. We make one from your real pages.',
          },
    proven || t.google.asked
      ? {
          id: 'google',
          state: 'done',
          line: proven ? `${t.domain} is in Search Console.` : 'Added. Google now wants proof.',
        }
      : t.google.available
        ? { id: 'google', state: 'next', line: 'Add your site to Google Search Console.' }
        : { id: 'google', state: 'waiting', line: "Google sign-in isn't switched on here yet." },
    proven
      ? { id: 'proof', state: 'done', line: 'Google knows the site is yours.' }
      : t.google.asked
        ? { id: 'proof', state: 'next', line: 'One line on your site. We watch for it.' }
        : { id: 'proof', state: 'waiting', line: 'Comes right after Google.' },
    t.bing.said || t.bing.indexnow
      ? { id: 'bing', state: 'done', line: t.bing.said ? 'Bing has your site.' : 'Bing hears about every new page.' }
      : proven
        ? { id: 'bing', state: 'next', line: 'Copy it from Google to Bing in three steps.' }
        : { id: 'bing', state: 'waiting', line: 'Once Google knows the site is yours.' },
  ];
}

interface FoundProofView {
  /** the one line, and where it goes in what this site is built with */
  way: ProofWay | null;
  file: { name: string; path: string; url: string; contents: string } | null;
  meta: string | null;
  dns: { name: string; type: 'TXT'; value: string; host: { name: string; url: string } | null } | null;
  seen: Seen | null;
}

/**
 * The track for one site. The proof itself (file, tag, record) only for admins, who are the ones who can add
 * it.
 */
export async function foundStatus(site: Site, opts: { admin: boolean; ns?: NsLookup }) {
  const [i, check, bingNow, kept] = await Promise.all([
    integrationFor(site.id, 'gsc'),
    sitemapStatus(site),
    indexnow.status(site),
    db.get<{ count: number; sent_at: number | null }>(
      'SELECT count, sent_at FROM site_maps WHERE site_id = ? AND built_at IS NOT NULL',
      site.id,
    ),
  ]);
  const map = kept?.count ? { pages: Number(kept.count), sent: kept.sent_at !== null } : null;
  const proof = proofOf(i);
  const property = i?.has_secret ? ((i.config.property as string | null | undefined) ?? null) : null;
  const asked = Boolean(i?.has_secret && proof && (proof.file || proof.meta || proof.dns));
  const steps = trackOf({
    domain: site.domain,
    sitemap: {
      checked: Boolean(check),
      running: check?.state === 'running',
      failed: check?.state === 'failed' || Boolean(check?.shut && !check.found),
      found: Boolean(check?.found),
      total: check?.total ?? 0,
      sentToGoogle: Boolean(check?.google.sitemap?.submitted),
    },
    map,
    google: { available: googleEnabled(), asked, property },
    bing: { indexnow: Boolean(bingNow.verified), said: Boolean(i?.config.bingSaidAt) },
  });
  let shown: FoundProofView | null = null;
  if (opts.admin && proof && asked && !property) {
    const local = site.domain.endsWith('.local');
    shown = {
      way: proof.meta ? proofWay(proof.platform, proof.meta, proof.domain) : null,
      file: proof.file
        ? {
            name: proof.file,
            path: `public/${proof.file}`,
            url: proof.site + proof.file,
            contents: fileContents(proof.file),
          }
        : null,
      meta: proof.meta ? metaTag(proof.meta) : null,
      dns: proof.dns
        ? {
            name: proof.domain,
            type: 'TXT',
            value: proof.dns,
            host: local ? null : await dnsHost(proof.domain, opts.ns),
          }
        : null,
      seen: proof.seen,
    };
  }
  const origin = proof?.site ? new URL(proof.site).origin : `https://${site.domain}`;
  return {
    steps,
    next: steps.find((s) => s.state === 'next')?.id ?? null,
    can_add: googleEnabled(),
    property,
    map,
    sitemap: {
      found: Boolean(check?.found),
      total: check?.total ?? 0,
      url: check?.sources[0] ?? null,
      robots_line: `Sitemap: ${origin}/sitemap.xml`,
      sending: willSend(site.id),
    },
    proof: shown,
    bing: {
      indexnow: Boolean(bingNow.verified),
      said: Boolean(i?.config.bingSaidAt),
      start: BING_START,
      steps: BING_STEPS(site.domain),
    },
  };
}

export type FoundStatus = Awaited<ReturnType<typeof foundStatus>>;

/** The owner says the site is on Bing. Kept with the Google connection, which Bing's import reads from. */
export async function saidBing(site: Site, now = Date.now()): Promise<void> {
  const i = await integrationFor(site.id, 'gsc');
  if (!i?.has_secret || !i.config.property)
    throw new Error('Bing imports the site from Google, so Google comes first.');
  await saveIntegration(site.id, 'gsc', { config: { bingSaidAt: now } });
}
