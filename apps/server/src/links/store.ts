import { config } from '../config';
import { db, type Site } from '../db/app';
import { randomId } from '../lib/crypto';

/** Send some visitors elsewhere: by country or device (e.g. iPhone → App Store). */
interface LinkRule {
  country?: string[];
  device?: Array<'ios' | 'android' | 'mobile' | 'desktop' | 'tablet'>;
  url: string;
}

/** A/B split between destinations; we compare them by revenue, not just clicks. */
interface LinkVariant {
  id: string;
  url: string;
  weight: number;
}

export interface Link {
  id: string;
  site_id: string;
  code: string;
  url: string;
  platform: string;
  placement: string;
  label: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
  utm_term: string;
  rules: LinkRule[];
  variants: LinkVariant[];
  tags: string[];
  notes: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
  archived_at: number | null;
}

type LinkRow = Omit<Link, 'rules' | 'variants' | 'tags'> & { rules: string; variants: string; tags: string };

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const RESERVED = new Set([
  'api',
  'l',
  'w',
  'js',
  'admin',
  'app',
  'login',
  'signup',
  'static',
  'assets',
  'oauth',
  'mcp',
  'verified',
  'favicon.ico',
  'robots.txt',
  'health',
  'go',
  'www',
]);

function parse(r: LinkRow): Link {
  return { ...r, rules: JSON.parse(r.rules), variants: JSON.parse(r.variants), tags: JSON.parse(r.tags) };
}

// in-memory indexes (redirects must be fast)
const byCode = new Map<string, Link>();
const byId = new Map<string, Link>();
/** site → "source|medium|campaign|content" → link id: matches visits that used the full UTM link */
const utmIndex = new Map<string, Map<string, string>>();

function utmKey(source: string, medium: string, campaign: string, content: string): string {
  return [source, medium, campaign, content].map((s) => (s || '').trim().toLowerCase()).join('|');
}

function index(l: Link): void {
  byCode.set(l.code, l);
  byId.set(l.id, l);
  if (!l.utm_source) return;
  let m = utmIndex.get(l.site_id);
  if (!m) utmIndex.set(l.site_id, (m = new Map()));
  m.set(utmKey(l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content), l.id);
}

/** Every link into memory (each click looks its code up). Swapped in only once the rows are read. */
export async function loadLinks(): Promise<void> {
  const rows = await db.all<LinkRow>('SELECT * FROM links ORDER BY created_at');
  byCode.clear();
  byId.clear();
  utmIndex.clear();
  for (const r of rows) index(parse(r));
}

export function linkByCode(code: string): Link | undefined {
  return byCode.get(code.toLowerCase());
}

export function getLink(id: string): Link | undefined {
  return byId.get(id);
}

export function listLinks(siteId: string, opts: { archived?: boolean } = {}): Link[] {
  return [...byId.values()]
    .filter((l) => l.site_id === siteId && (opts.archived ? true : !l.archived_at))
    .sort((a, b) => b.created_at - a.created_at);
}

export function shortUrl(l: Pick<Link, 'code'>): string {
  return `${config.shortUrl}/${l.code}`;
}

/**
 * Which tracked link (if any) started a session: the click id from our redirect is exact; otherwise we match
 * the UTM tags of links posted in full (e.g. on Reddit, which blocks short links).
 */
export function resolveSessionLink(
  siteId: string,
  clickId: string,
  utm: { source?: string; medium?: string; campaign?: string; content?: string },
): { link_id: string; click_id: string } {
  if (clickId) {
    const linkId = clickId.split('.')[0]!;
    const l = byId.get(linkId);
    if (l && l.site_id === siteId) return { link_id: l.id, click_id: clickId.slice(0, 40) };
  }
  if (utm.source) {
    const m = utmIndex.get(siteId);
    const id = m?.get(utmKey(utm.source, utm.medium ?? '', utm.campaign ?? '', utm.content ?? ''));
    if (id) return { link_id: id, click_id: '' };
  }
  return { link_id: '', click_id: '' };
}

function validUrl(u: string): string {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new Error('The destination must be a full web address (https://…).');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https links are allowed.');
  if (u.length > 2000) throw new Error('That address is too long.');
  return url.toString();
}

function newCode(): string {
  for (let i = 0; i < 20; i++) {
    const code = randomId(i < 10 ? 7 : 9, CODE_ALPHABET);
    if (!byCode.has(code) && !RESERVED.has(code)) return code;
  }
  throw new Error('Could not create a short code');
}

function checkCustomCode(code: string): string {
  const c = code.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,39}$/.test(c)) throw new Error('Short names use 3–40 letters, numbers, - or _.');
  if (RESERVED.has(c)) throw new Error('That short name is reserved. Try another.');
  if (byCode.has(c)) throw new Error('That short name is taken. Try another.');
  return c;
}

export interface LinkInput {
  url: string;
  code?: string;
  platform?: string;
  placement?: string;
  label?: string;
  rules?: LinkRule[];
  variants?: LinkVariant[];
  tags?: string[];
  notes?: string;
  expires_at?: number | null;
}

function cleanRules(rules: LinkRule[] | undefined): LinkRule[] {
  return (rules ?? []).slice(0, 20).map((r) => ({
    country: r.country
      ?.map((c) => c.toUpperCase())
      .filter((c) => /^[A-Z]{2}$/.test(c))
      .slice(0, 50),
    device: r.device?.filter((d) => ['ios', 'android', 'mobile', 'desktop', 'tablet'].includes(d)),
    url: validUrl(r.url),
  }));
}

function cleanVariants(v: LinkVariant[] | undefined): LinkVariant[] {
  const out = (v ?? []).slice(0, 5).map((x, i) => ({
    id: String.fromCharCode(97 + i),
    url: validUrl(x.url),
    weight: Math.max(0, Math.min(100, Number(x.weight) || 0)),
  }));
  if (out.length === 1) throw new Error('An A/B test needs at least two destinations.');
  return out;
}

export async function createLink(site: Site, input: LinkInput, by: string | null = null): Promise<Link> {
  const url = validUrl(input.url);
  const u = new URL(url);
  const q = u.searchParams;
  const now = Date.now();
  const link: Link = {
    id: randomId(10, 'abcdefghijklmnopqrstuvwxyz0123456789'),
    site_id: site.id,
    code: input.code ? checkCustomCode(input.code) : newCode(),
    url,
    platform: (input.platform || '').slice(0, 40),
    placement: (input.placement || '').slice(0, 120),
    label: (input.label || '').slice(0, 160) || u.hostname + u.pathname,
    utm_source: q.get('utm_source') ?? q.get('ref') ?? '',
    utm_medium: q.get('utm_medium') ?? '',
    utm_campaign: q.get('utm_campaign') ?? '',
    utm_content: q.get('utm_content') ?? '',
    utm_term: q.get('utm_term') ?? '',
    rules: cleanRules(input.rules),
    variants: cleanVariants(input.variants),
    tags: (input.tags ?? []).map((t) => String(t).slice(0, 30)).slice(0, 10),
    notes: (input.notes || '').slice(0, 1000),
    created_by: by,
    created_at: now,
    updated_at: now,
    expires_at: input.expires_at ?? null,
    archived_at: null,
  };
  await db.run(
    `INSERT INTO links (id, site_id, code, url, platform, placement, label, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
      rules, variants, tags, notes, created_by, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    link.id,
    link.site_id,
    link.code,
    link.url,
    link.platform,
    link.placement,
    link.label,
    link.utm_source,
    link.utm_medium,
    link.utm_campaign,
    link.utm_content,
    link.utm_term,
    JSON.stringify(link.rules),
    JSON.stringify(link.variants),
    JSON.stringify(link.tags),
    link.notes,
    link.created_by,
    link.created_at,
    link.updated_at,
    link.expires_at,
  );
  index(link);
  return link;
}

export async function updateLink(id: string, patch: Partial<LinkInput> & { archived?: boolean }): Promise<Link> {
  const l = byId.get(id);
  if (!l) throw new Error('Link not found');
  const next: Link = { ...l };
  if (patch.url !== undefined) {
    next.url = validUrl(patch.url);
    const q = new URL(next.url).searchParams;
    next.utm_source = q.get('utm_source') ?? q.get('ref') ?? '';
    next.utm_medium = q.get('utm_medium') ?? '';
    next.utm_campaign = q.get('utm_campaign') ?? '';
    next.utm_content = q.get('utm_content') ?? '';
    next.utm_term = q.get('utm_term') ?? '';
  }
  if (patch.code !== undefined && patch.code.toLowerCase() !== l.code) next.code = checkCustomCode(patch.code);
  if (patch.label !== undefined) next.label = patch.label.slice(0, 160);
  if (patch.platform !== undefined) next.platform = patch.platform.slice(0, 40);
  if (patch.placement !== undefined) next.placement = patch.placement.slice(0, 120);
  if (patch.rules !== undefined) next.rules = cleanRules(patch.rules);
  if (patch.variants !== undefined) next.variants = cleanVariants(patch.variants);
  if (patch.tags !== undefined) next.tags = patch.tags.map((t) => String(t).slice(0, 30)).slice(0, 10);
  if (patch.notes !== undefined) next.notes = patch.notes.slice(0, 1000);
  if (patch.expires_at !== undefined) next.expires_at = patch.expires_at;
  if (patch.archived !== undefined) next.archived_at = patch.archived ? Date.now() : null;
  next.updated_at = Date.now();
  await db.run(
    `UPDATE links SET code = ?, url = ?, platform = ?, placement = ?, label = ?, utm_source = ?, utm_medium = ?, utm_campaign = ?, utm_content = ?,
      utm_term = ?, rules = ?, variants = ?, tags = ?, notes = ?, updated_at = ?, expires_at = ?, archived_at = ? WHERE id = ?`,
    next.code,
    next.url,
    next.platform,
    next.placement,
    next.label,
    next.utm_source,
    next.utm_medium,
    next.utm_campaign,
    next.utm_content,
    next.utm_term,
    JSON.stringify(next.rules),
    JSON.stringify(next.variants),
    JSON.stringify(next.tags),
    next.notes,
    next.updated_at,
    next.expires_at,
    next.archived_at,
    id,
  );
  await loadLinks();
  return byId.get(id)!;
}

export async function deleteLink(id: string): Promise<void> {
  await db.run('DELETE FROM links WHERE id = ?', id);
  await loadLinks();
}
