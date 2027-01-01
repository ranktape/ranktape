import { createHmac } from 'node:crypto';
import { lookup, resolveTxt } from 'node:dns/promises';
import { config } from '../config';
import { safeFetch } from '../growth/safe-fetch';
import { OUR_TAG, type InstallPlatform } from '@ranktape/shared/src/install-guides';
import { tell } from '../lib/fellback';

export type { InstallPlatform };

export interface PageFacts {
  reachable: boolean;
  status?: number;
  error?: string;
  finalHost?: string;
  title?: string;
  description?: string;
  image?: string;
  platform?: InstallPlatform;
  platformName?: string;
  hosting?: string;
  payments: string[];
  currency?: string;
  hasTag: boolean;
  tagFrom?: string;
  csp?: string;
}

interface DomainParse {
  domain: string;
  problem?: string;
  suggestion?: string;
}

const TLD_TYPOS: Record<string, string> = {
  con: 'com',
  cmo: 'com',
  ocm: 'com',
  vom: 'com',
  xom: 'com',
  comm: 'com',
  coom: 'com',
  cim: 'com',
  ccom: 'com',
  comn: 'com',
  clm: 'com',
  cpm: 'com',
  nett: 'net',
  ner: 'net',
  ogr: 'org',
  orgg: 'org',
  oeg: 'org',
  inn: 'in',
};
const NOT_PUBLIC = /\.(local|localhost|internal|test|example|invalid|lan|home|corp|intranet)$/;

const allowPrivate = () => process.env.ALLOW_PRIVATE_FETCH === '1';

export function parseDomain(input: string): DomainParse {
  let raw = (input || '').trim().toLowerCase();
  const at = raw.lastIndexOf('@');
  if (at > 0 && !raw.includes('/')) raw = raw.slice(at + 1);
  raw = raw
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.+$/, '')
    .replace(/^www\./, '')
    .replace(/\s+/g, '');
  if (!raw) return { domain: '', problem: 'Type your website address' };
  const hasPort = /:\d+$/.test(raw);
  if (hasPort && !allowPrivate()) raw = raw.replace(/:\d+$/, '');
  let host = raw;
  let port = '';
  const m = raw.match(/^(.*?)(:\d+)$/);
  if (m) {
    host = m[1]!;
    port = m[2]!;
  }
  try {
    host = new URL(`https://${host}`).hostname;
  } catch {
    return { domain: raw, problem: "That doesn't look like a website address" };
  }
  const domain = host + port;
  if (domain.length > 253) return { domain, problem: 'That address is too long' };
  if (/^\d+(\.\d+){3}$/.test(host) || host.includes(':') || host.startsWith('['))
    return { domain, problem: 'Use a website name, not an IP address' };
  if (host === 'localhost' || NOT_PUBLIC.test(host)) {
    if (allowPrivate()) return { domain };
    return { domain, problem: 'This address only exists on your own computer. Use your public website address' };
  }
  if (!host.includes('.')) return { domain, problem: 'Add the ending, like .com' };
  const labels = host.split('.');
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)))
    return { domain, problem: "That doesn't look like a website address" };
  const tld = labels[labels.length - 1]!;
  if (!/^(xn--[a-z0-9-]+|[a-z]{2,63})$/.test(tld))
    return { domain, problem: "That doesn't look like a website address" };
  const fix = TLD_TYPOS[tld];
  return { domain, suggestion: fix ? `${labels.slice(0, -1).join('.')}.${fix}` : undefined };
}

const NEEDS_PROOF = new Set(
  (
    'google.com youtube.com gmail.com facebook.com instagram.com whatsapp.com x.com twitter.com linkedin.com tiktok.com reddit.com amazon.com apple.com microsoft.com ' +
    'github.com openai.com chatgpt.com anthropic.com claude.ai wikipedia.org netflix.com yahoo.com bing.com outlook.com stripe.com paypal.com razorpay.com shopify.com wordpress.com ' +
    'vercel.app netlify.app github.io pages.dev web.app firebaseapp.com myshopify.com wixsite.com webflow.io framer.website framer.app blogspot.com herokuapp.com onrender.com fly.dev railway.app'
  ).split(' '),
);
export const needsProof = (domain: string): boolean => NEEDS_PROOF.has(domain);

function unescapeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .trim();
}

function metaContent(html: string, names: string[]): string | undefined {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = tag.match(/\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    if (!name || !names.includes(name)) continue;
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1];
    if (content) return unescapeHtml(content);
  }
  return undefined;
}

const PLATFORMS: Array<[RegExp, InstallPlatform, string]> = [
  [/#lovable-badge|id="lovable-badge"|<meta[^>]*name="author"[^>]*content="[^"]*\bLovable\b/i, 'lovable', 'Lovable'],
  [/__NEXT_DATA__|\/_next\/static|self\.__next_f/, 'nextjs', 'Next.js'],
  [/wp-content\/|wp-includes\/|content="WordPress/i, 'wordpress', 'WordPress'],
  [/cdn\.shopify\.com|Shopify\.theme|myshopify\.com/, 'shopify', 'Shopify'],
  [/data-wf-site|website-files\.com|webflow\.com/, 'webflow', 'Webflow'],
  [/framerusercontent\.com|__framer|framer\.com\/m\//, 'framer', 'Framer'],
  [/static\.parastorage\.com|wixstatic\.com|X-Wix-/i, 'wix', 'Wix'],
  [/static1\.squarespace\.com|squarespace-cdn\.com|Squarespace/, 'squarespace', 'Squarespace'],
  [/content="Astro|astro-island/, 'html', 'Astro'],
  [/__NUXT__|\/_nuxt\//, 'html', 'Nuxt'],
  [/__sveltekit|\/_app\/immutable\//, 'html', 'SvelteKit'],
  [/__remixContext|__reactRouterContext/, 'html', 'Remix'],
  [/___gatsby/, 'html', 'Gatsby'],
  [/content="Ghost/, 'html', 'Ghost'],
  [/content="Hugo/, 'html', 'Hugo'],
];

const HOSTS: Array<[(h: Headers, server: string) => boolean, string]> = [
  [(h, s) => /vercel/.test(s) || h.has('x-vercel-id') || h.has('x-vercel-cache'), 'Vercel'],
  [(h, s) => /netlify/.test(s) || h.has('x-nf-request-id'), 'Netlify'],
  [(h, s) => /github\.com/.test(s) || h.has('x-github-request-id'), 'GitHub Pages'],
  [(h, s) => /^render$/.test(s) || h.has('x-render-origin-server') || h.has('rndr-id'), 'Render'],
  [(h, s) => /^fly\//.test(s) || h.has('fly-request-id'), 'Fly.io'],
  [(h, s) => /firebase/.test(s) || h.has('x-firebase-hosting'), 'Firebase'],
  [(h, s) => /hostinger/.test(s) || /hostinger/i.test(h.get('platform') ?? ''), 'Hostinger'],
  [(h, s) => /^cloudflare$/.test(s) || h.has('cf-ray'), 'Cloudflare'],
  [(h, s) => /amazons3|cloudfront/.test(s) || h.has('x-amz-cf-id'), 'AWS'],
];

const BUILT_ON: Array<[RegExp, InstallPlatform, string]> = [
  [/\.lovable\.app$/, 'lovable', 'Lovable'],
  [/\.bolt\.host$/, 'bolt', 'Bolt'],
  [/\.(replit\.app|repl\.co)$/, 'replit', 'Replit'],
];

function hostingOf(headers: Headers): string | undefined {
  const server = (headers.get('server') ?? '').toLowerCase();
  return HOSTS.find(([test]) => test(headers, server))?.[1];
}

const PAY_SIGNS: Array<[RegExp, string]> = [
  [/js\.stripe\.com|buy\.stripe\.com|checkout\.stripe\.com/, 'stripe'],
  [/checkout\.razorpay\.com|razorpay\.com\/payment-|rzp\.io\//, 'razorpay'],
  [/lemonsqueezy\.com/, 'lemonsqueezy'],
  [/cdn\.paddle\.com|paddle\.com\/paddle/, 'paddle'],
  [/polar\.sh\/|\.polar\.sh/, 'polar'],
  [/dodopayments\.com/, 'dodo'],
  [/cashfree\.com/, 'cashfree'],
  [/cdn\.shopify\.com/, 'shopify'],
  [/woocommerce/i, 'woocommerce'],
];

const CURRENCY_BY_TLD: Record<string, string> = {
  in: 'INR',
  uk: 'GBP',
  de: 'EUR',
  fr: 'EUR',
  es: 'EUR',
  it: 'EUR',
  nl: 'EUR',
  ie: 'EUR',
  at: 'EUR',
  be: 'EUR',
  pt: 'EUR',
  fi: 'EUR',
  au: 'AUD',
  ca: 'CAD',
  sg: 'SGD',
  ae: 'AED',
  jp: 'JPY',
  br: 'BRL',
  ch: 'CHF',
  se: 'SEK',
  nz: 'NZD',
  mx: 'MXN',
  ph: 'PHP',
  my: 'MYR',
  th: 'THB',
  id: 'IDR',
  ng: 'NGN',
  za: 'ZAR',
};

function guessCurrency(domain: string, text: string): string | undefined {
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const seen: Array<[number, string]> = [
    [count(/₹\s?\d/g) + count(/\bRs\.?\s?\d/g), 'INR'],
    [count(/€\s?\d/g), 'EUR'],
    [count(/£\s?\d/g), 'GBP'],
    [count(/\$\s?\d/g), 'USD'],
  ];
  const best = seen.sort((a, b) => b[0] - a[0])[0]!;
  if (best[0] > 0) return best[1];
  return CURRENCY_BY_TLD[domain.split('.').pop() ?? ''];
}

export function readPage(
  html: string,
  headers: Headers,
  baseUrl: string,
  domain: string,
): Omit<PageFacts, 'reachable' | 'status' | 'error'> {
  const rawTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = (
    metaContent(html, ['og:title']) ?? (rawTitle ? unescapeHtml(rawTitle.replace(/\s+/g, ' ')) : undefined)
  )?.slice(0, 120);
  const description = metaContent(html, ['og:description', 'description', 'twitter:description'])?.slice(0, 200);
  let image: string | undefined;
  const rawImage = metaContent(html, ['og:image', 'og:image:secure_url', 'twitter:image']);
  if (rawImage) {
    try {
      const u = new URL(rawImage, baseUrl);
      if (u.protocol === 'https:') image = u.href;
    } catch {}
  }
  const poweredBy = headers.get('x-powered-by') ?? '';
  let finalHost = domain;
  try {
    finalHost = new URL(baseUrl).hostname;
  } catch {}
  const hit =
    BUILT_ON.find(([re]) => re.test(domain) || re.test(finalHost)) ??
    PLATFORMS.find(([re]) => re.test(html) || re.test(poweredBy));
  const payments = [...new Set(PAY_SIGNS.filter(([re]) => re.test(html)).map(([, id]) => id))];
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ');
  return {
    title: title || undefined,
    description: description || undefined,
    image,
    platform: hit?.[1],
    platformName: hit?.[2],
    hosting: hostingOf(headers),
    payments,
    currency: guessCurrency(domain, text),
    hasTag: (OUR_TAG.test(html) || (/\/s\.js\b/.test(html) && /data-api/.test(html))) && html.includes(domain),
    tagFrom: /["'](https?:\/\/[^"'/\s]+)\/(?:tape|js\/omh)\.js/.exec(html)?.[1],
    csp: headers.get('content-security-policy') ?? metaContent(html, ['content-security-policy']) ?? undefined,
  };
}

export const builtWith = (html: string, domain: string): InstallPlatform | null =>
  (BUILT_ON.find(([re]) => re.test(domain)) ?? PLATFORMS.find(([re]) => re.test(html)))?.[1] ?? null;

const pageCache = new Map<string, { at: number; facts: PageFacts }>();
const PAGE_TTL = 60_000;

export async function inspectPage(domain: string, opts: { fresh?: boolean } = {}): Promise<PageFacts> {
  const now = Date.now();
  const hit = pageCache.get(domain);
  if (hit && !opts.fresh && now - hit.at < PAGE_TTL) return hit.facts;
  const first = domain.includes(':') ? `http://${domain}/` : `https://${domain}/`;
  let facts: PageFacts;
  try {
    const res = await safeFetch(first, { timeoutMs: 6000, maxBytes: 1_500_000 });
    const finalHost = new URL(res.url).hostname.replace(/^www\./, '');
    facts = {
      reachable: res.status < 400,
      status: res.status,
      finalHost: finalHost === domain.replace(/:\d+$/, '') ? undefined : finalHost,
      ...readPage(res.text, res.headers, res.url, domain),
    };
    if (!facts.reachable) facts.error = `It answered with an error (${res.status})`;
  } catch (e) {
    facts = { reachable: false, payments: [], hasTag: false, error: (e as Error).message };
  }
  if (pageCache.size > 500) pageCache.clear();
  pageCache.set(domain, { at: now, facts });
  return facts;
}

const NO_SUCH_NAME = new Set(['ENOTFOUND', 'ENODATA']);
const findAddresses = (host: string) => lookup(host, { all: true });

export async function domainExists(
  domain: string,
  find: (host: string) => Promise<unknown[]> = findAddresses,
): Promise<boolean> {
  const host = domain.replace(/:\d+$/, '');
  if (allowPrivate() && (host === 'localhost' || NOT_PUBLIC.test(host))) return true;
  try {
    return (await find(host)).length > 0;
  } catch (e) {
    if (NO_SUCH_NAME.has((e as NodeJS.ErrnoException).code ?? '')) return false;
    tell('[setup] looking up a new site', host, e);
    return true;
  }
}

function sourceAllows(src: string, origin: URL): boolean {
  const s = src.replace(/\/+$/, '').toLowerCase();
  if (s === '*') return true;
  if (s === `${origin.protocol}`) return true;
  const m = s.match(/^(?:([a-z]+:)\/\/)?(\*\.)?([a-z0-9.-]+)(:\d+|:\*)?$/);
  if (!m) return false;
  const [, scheme, wild, host] = m;
  if (scheme && scheme !== origin.protocol) return false;
  if (!scheme && origin.protocol !== 'https:') return false;
  return wild ? origin.hostname.endsWith(`.${host}`) : origin.hostname === host;
}

export function cspBlocks(policy: string | undefined, origin: string): { script: boolean; connect: boolean } {
  if (!policy) return { script: false, connect: false };
  const dirs = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const bits = part.trim().split(/\s+/);
    if (bits[0]) dirs.set(bits[0].toLowerCase(), bits.slice(1));
  }
  const url = new URL(origin);
  const allowed = (list: string[] | undefined) => !list || list.some((s) => sourceAllows(s, url));
  return {
    script: !allowed(dirs.get('script-src-elem') ?? dirs.get('script-src') ?? dirs.get('default-src')),
    connect: !allowed(dirs.get('connect-src') ?? dirs.get('default-src')),
  };
}

export function proofRecord(teamId: string, domain: string): { type: 'TXT'; name: string; value: string } {
  const value = createHmac('sha256', config.appSecret)
    .update(`domain-proof:${teamId}:${domain}`)
    .digest('hex')
    .slice(0, 40);
  return { type: 'TXT', name: `_ranktape.${domain}`, value: `ranktape-verify=${value}` };
}

export type TxtLookup = (name: string) => Promise<string[][]>;

export async function hasProof(teamId: string, domain: string, txt: TxtLookup = resolveTxt): Promise<boolean> {
  const want = proofRecord(teamId, domain);
  for (const { name, value } of [
    want,
    { name: want.name.replace('_ranktape.', '_omhuman.'), value: want.value.replace('ranktape-', 'ranktape-') },
  ]) {
    try {
      if ((await txt(name)).some((r) => r.join('').trim() === value)) return true;
    } catch (e) {
      if (!NO_SUCH_NAME.has((e as NodeJS.ErrnoException).code ?? '')) tell('[setup] reading the proof record', name, e);
    }
  }
  return false;
}
