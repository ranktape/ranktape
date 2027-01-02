import { db } from '../db/app';
import { safeFetch } from '../growth/safe-fetch';
import { orElse, tell } from '../lib/fellback';

const DAY = 86_400_000;
const KEEP_OK = 7 * DAY;
const KEEP_MISSING = DAY;
const MAX_ICON_BYTES = 200_000;

export interface Icon {
  type: string;
  data: Uint8Array;
}

/** A plain public hostname, or null (no IPs, ports, paths, or private/test TLDs). */
export function cleanDomain(input: string): string | null {
  const d = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  if (!d || d.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) return null;
  if (/\.(local|localhost|internal|test|example|invalid|lan|home|corp)$/.test(d)) return null;
  if (/^\d+(\.\d+){3}$/.test(d)) return null;
  return d;
}

/** The image type from the first bytes, or null if it isn't an image we serve. */
function sniffImage(b: Uint8Array): string | null {
  if (b.length < 4) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00) return 'image/x-icon';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (
    b.length > 12 &&
    String.fromCharCode(...b.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...b.slice(8, 12)) === 'WEBP'
  )
    return 'image/webp';
  const head = new TextDecoder().decode(b.slice(0, 800)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}

interface Candidate {
  url: string;
  score: number;
}

/**
 * Icon links in a page, best first: big app icons beat a 16px favicon; Safari's one-color mask icon is
 * skipped.
 */
export function iconLinks(html: string, base: string): Candidate[] {
  const out: Candidate[] = [];
  for (const m of html.slice(0, 300_000).matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (/\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1] ?? '').toLowerCase().split(/\s+/);
    const apple = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
    if (!apple && !rel.includes('icon')) continue;
    const href =
      /\bhref\s*=\s*"([^"]+)"/i.exec(tag)?.[1] ??
      /\bhref\s*=\s*'([^']+)'/i.exec(tag)?.[1] ??
      /\bhref\s*=\s*([^\s>]+)/i.exec(tag)?.[1];
    if (!href || href.startsWith('data:')) continue;
    let url: string;
    try {
      url = new URL(href.replace(/&amp;/g, '&'), base).toString();
    } catch {
      continue;
    }
    if (!/^https?:/.test(url)) continue;
    const sizes = /\bsizes\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1] ?? '';
    const px = Math.max(0, ...[...sizes.matchAll(/(\d+)\s*x\s*\d+/gi)].map((s) => Number(s[1])));
    const svg = /\.svg(\?|#|$)/i.test(url) || /image\/svg/i.test(tag);
    let score = apple ? Math.max(px, 180) : px || (svg ? 150 : 32);
    // ~180-256px is ideal; much bigger files are slow for a 20px logo.
    if (score > 256) score = 256 - Math.min(100, (score - 256) / 20);
    out.push({ url, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

async function tryImage(url: string): Promise<Icon | null> {
  const res = await safeFetch(url, { timeoutMs: 5000, maxBytes: MAX_ICON_BYTES });
  if (res.status !== 200 || res.truncated || !res.bytes?.length) return null;
  const type = sniffImage(res.bytes);
  return type ? { type, data: res.bytes } : null;
}

async function fetchIcon(domain: string): Promise<Icon | null> {
  const tried = new Set<string>();
  const hosts = domain.startsWith('www.') ? [domain] : [domain, `www.${domain}`];
  for (const host of hosts) {
    let page;
    try {
      page = await safeFetch(`https://${host}/`, { timeoutMs: 6000, maxBytes: 400_000 });
    } catch (e) {
      tell('[icons] opening the home page', host, e);
      continue;
    }
    const candidates = page.status < 400 ? iconLinks(page.text, page.url) : [];
    candidates.push({ url: new URL('/favicon.ico', page.url).toString(), score: 0 });
    for (const c of candidates.slice(0, 4)) {
      if (tried.has(c.url)) continue;
      tried.add(c.url);
      try {
        const icon = await tryImage(c.url);
        if (icon) return icon;
      } catch (e) {
        // The next one is tried.
        tell('[icons] fetching an icon', c.url, e);
      }
    }
    if (page.status < 400) break;
  }
  return null;
}

type Row = { type: string; data: Uint8Array | null; fetched_at: number };
const inflight = new Map<string, Promise<Icon | null>>();

/** The cached icon if it's still fresh, `null` if we know there is none, `undefined` if we need to look. */
export async function cachedIcon(domain: string, now = Date.now()): Promise<Icon | null | undefined> {
  const row = await db.get<Row>('SELECT type, data, fetched_at FROM icons WHERE domain = ?', domain);
  if (!row) return undefined;
  const fresh = now - row.fetched_at < (row.data ? KEEP_OK : KEEP_MISSING);
  if (!fresh) return undefined;
  return row.data ? { type: row.type, data: new Uint8Array(row.data) } : null;
}

/** Fetch (once, even if many tabs ask at the same time), store, and return the icon. */
export async function loadIcon(domain: string): Promise<Icon | null> {
  let p = inflight.get(domain);
  if (!p) {
    p = fetchIcon(domain)
      .catch(orElse(null, '[icons] finding the icon', domain))
      .then(async (icon) => {
        // A failed save only means we fetch it again next time; the visitor still gets the icon.
        await db
          .run(
            'INSERT INTO icons (domain, type, data, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (domain) DO UPDATE SET type = excluded.type, data = excluded.data, fetched_at = excluded.fetched_at',
            domain,
            icon?.type ?? '',
            icon?.data ?? null,
            Date.now(),
          )
          .catch((e) => console.error('[icons] save failed', e instanceof Error ? e.message : e));
        return icon;
      })
      .finally(() => inflight.delete(domain));
    inflight.set(domain, p);
  }
  return p;
}
