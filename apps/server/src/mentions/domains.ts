import { Resolver } from 'node:dns/promises';
import { db, type Site } from '../db/app';
import { decodeEntities, isPublicDomain, siteHost, stripTags } from '../attribution/posts';
import { BOT_INFO_URL, safeFetch } from '../growth/safe-fetch';
import { siteNames } from './mentions';
import { hostLine, workLine } from './line';

const DAY = 86_400_000;
const FRESH_MS = 7 * DAY;
const RETRY_MS = DAY;
const AT_ONCE = 6;
const MOST_WAITING = 20_000;
const REGISTRY_GAP_MS = 1_000;
const UA = `RankTapeNameCheck/1.0 (+${BOT_INFO_URL})`;

export const ENDINGS = [
  'com',
  'net',
  'org',
  'io',
  'ai',
  'app',
  'dev',
  'co',
  'xyz',
  'me',
  'so',
  'sh',
  'gg',
  'tv',
  'cc',
  'info',
  'biz',
  'pro',
  'site',
  'online',
  'store',
  'shop',
  'tech',
  'cloud',
  'page',
  'link',
  'live',
  'space',
  'website',
  'studio',
  'tools',
  'software',
  'digital',
  'agency',
  'design',
  'run',
  'build',
  'chat',
  'fun',
  'in',
  'co.in',
  'uk',
  'co.uk',
  'de',
  'fr',
  'es',
  'it',
  'nl',
  'eu',
  'ca',
  'us',
  'au',
  'com.au',
  'jp',
  'br',
  'ch',
  'se',
  'sg',
  'ae',
] as const;
const BEFORE = ['get', 'try', 'use', 'join', 'go'];
const AFTER = ['app', 'hq', 'ai', 'io', '-app'];

const PARKING_NS = [
  'sedoparking.com',
  'parkingcrew.net',
  'bodis.com',
  'above.com',
  'dan.com',
  'afternic.com',
  'hugedomains.com',
  'uniregistrymarket.link',
  'parklogic.com',
  'smartname.com',
  'domainmarket.com',
  'atom.com',
];
const MARKETS = [
  'dan.com',
  'afternic.com',
  'sedo.com',
  'hugedomains.com',
  'atom.com',
  'squadhelp.com',
  'brandbucket.com',
  'undeveloped.com',
  'domainmarket.com',
  'buydomains.com',
  'efty.com',
];
const FOR_SALE =
  /\b(?:this|the) domain(?: name)? (?:is|may be|might be) for sale\b|\bbuy this domain\b|\bmake (?:us )?an offer\b|\bdomain is available for (?:purchase|sale)\b|\binquire about this domain\b|\bparked free\b|\bthis domain (?:has been|is) (?:registered|parked)\b/i;

export type Registered = 'yes' | 'no' | 'unknown';

interface DomainCheck {
  domain: string;
  registered: Registered;
  created_at: number | null;
  registrar: string;
  ns: string;
  record: boolean;
  http: number;
  final_host: string;
  title: string;
  sale: boolean;
  scripts: string;
  checked_at: number;
  free_at?: number | null;
}

type DomainKind = 'yours' | 'script' | 'sale' | 'live' | 'empty' | 'free' | 'unknown' | 'checking';

interface DomainNet {
  ns(domain: string): Promise<string[] | null>;
  rdap(url: string): Promise<Record<string, unknown> | 'free' | null>;
  bootstrap(): Promise<{ services: Array<[string[], string[]]> } | null>;
  page(url: string): Promise<{ status: number; url: string; text: string } | null>;
}

const resolver = new Resolver({ timeout: 3000, tries: 2 });

const realNet: DomainNet = {
  async ns(domain) {
    try {
      return (await resolver.resolveNs(domain)).map((n) => n.toLowerCase());
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return [];
      return null;
    }
  },
  async rdap(url) {
    try {
      const r = await safeFetch(url, {
        timeoutMs: 8_000,
        maxBytes: 400_000,
        headers: { 'User-Agent': UA, Accept: 'application/rdap+json, application/json' },
      });
      if (r.status === 404) return 'free';
      if (r.status !== 200) return null;
      return JSON.parse(r.text) as Record<string, unknown>;
    } catch (e) {
      console.warn('[domains] registry did not answer', new URL(url).hostname, (e as Error).message);
      return null;
    }
  },
  async bootstrap() {
    try {
      const r = await safeFetch('https://data.iana.org/rdap/dns.json', {
        timeoutMs: 10_000,
        maxBytes: 1_000_000,
        headers: { 'User-Agent': UA },
      });
      return r.status === 200 ? (JSON.parse(r.text) as { services: Array<[string[], string[]]> }) : null;
    } catch (e) {
      console.warn('[domains] IANA list of registries:', (e as Error).message);
      return null;
    }
  },
  async page(url) {
    try {
      const r = await safeFetch(url, {
        timeoutMs: 8_000,
        maxBytes: 300_000,
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      });
      return { status: r.status, url: r.url, text: r.text };
    } catch {
      return null;
    }
  },
};

let net: DomainNet = realNet;
export function setDomainNet(n: DomainNet | null): void {
  net = n ?? realNet;
  servers = null;
}

let servers: { at: number; byEnding: Map<string, string> } | null = null;

async function registryFor(domain: string, now: number): Promise<string | null> {
  if (!servers || now - servers.at > DAY) {
    const list = await net.bootstrap();
    if (list)
      servers = {
        at: now,
        byEnding: new Map(
          list.services.flatMap(([endings, urls]) =>
            endings.map(
              (e) => [e.toLowerCase(), urls.find((u) => u.startsWith('https://')) ?? urls[0]!] as [string, string],
            ),
          ),
        ),
      };
    else if (!servers) return null;
  }
  const last = domain.slice(domain.lastIndexOf('.') + 1);
  const base = servers!.byEnding.get(last);
  return base ? `${base.replace(/\/?$/, '/')}domain/${domain}` : null;
}

const inLine = hostLine(() => REGISTRY_GAP_MS);

function readRecord(rec: Record<string, unknown>): { created_at: number | null; registrar: string } {
  const events = Array.isArray(rec.events) ? (rec.events as Array<{ eventAction?: string; eventDate?: string }>) : [];
  const made = events.find((e) => e.eventAction === 'registration')?.eventDate;
  const at = made ? Date.parse(made) : NaN;
  let registrar = '';
  for (const e of Array.isArray(rec.entities)
    ? (rec.entities as Array<{ roles?: string[]; vcardArray?: unknown[] }>)
    : []) {
    if (!e.roles?.includes('registrar')) continue;
    const card = Array.isArray(e.vcardArray?.[1]) ? (e.vcardArray![1] as unknown[][]) : [];
    const fn = card.find((f) => f[0] === 'fn')?.[3];
    if (typeof fn === 'string') registrar = fn.slice(0, 120);
  }
  return { created_at: Number.isFinite(at) ? at : null, registrar };
}

export function readPage(html: string): { title: string; sale: boolean; scripts: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const text = stripTags(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')).slice(0, 20_000);
  const scripts = [...html.slice(0, 300_000).matchAll(/<script\b[^>]*\bdata-site\s*=\s*["']?([a-z0-9.-]{3,80})/gi)].map(
    (m) => m[1]!.toLowerCase().replace(/^www\./, ''),
  );
  return {
    title,
    sale: FOR_SALE.test(text) || FOR_SALE.test(title),
    scripts: [...new Set(scripts)].slice(0, 3).join(','),
  };
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const onList = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));

export async function checkDomain(domain: string, now = Date.now()): Promise<DomainCheck> {
  const row: DomainCheck = {
    domain,
    registered: 'unknown',
    created_at: null,
    registrar: '',
    ns: '',
    record: false,
    http: 0,
    final_host: '',
    title: '',
    sale: false,
    scripts: '',
    checked_at: now,
  };
  const ns = await net.ns(domain);
  if (ns?.length) {
    row.registered = 'yes';
    row.ns = ns.slice(0, 4).join(',').slice(0, 300);
  } else if (ns && !ns.length) row.registered = 'no';
  if (row.registered !== 'no') {
    const url = await registryFor(domain, now);
    if (url) {
      const rec = await inLine(new URL(url).hostname, () => net.rdap(url));
      if (rec === 'free') {
        if (row.registered === 'unknown') row.registered = 'no';
      } else if (rec) {
        row.registered = 'yes';
        row.record = true;
        Object.assign(row, readRecord(rec));
      }
    }
  }
  if (row.registered !== 'yes') return row;
  const page = (await net.page(`https://${domain}/`)) ?? (await net.page(`http://${domain}/`));
  if (page) {
    row.http = page.status;
    row.final_host = hostOf(page.url);
    Object.assign(row, readPage(page.text));
  }
  if (row.ns.split(',').some((n) => onList(n, PARKING_NS)) || onList(row.final_host, MARKETS)) row.sale = true;
  return row;
}

async function save(r: DomainCheck): Promise<void> {
  await db.run(
    `INSERT INTO domain_checks (domain, registered, created_at, registrar, ns, record, http, final_host, title, sale, scripts, checked_at, free_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (domain) DO UPDATE SET registered = excluded.registered, created_at = excluded.created_at, registrar = excluded.registrar, ns = excluded.ns, record = excluded.record,
       http = excluded.http, final_host = excluded.final_host, title = excluded.title, sale = excluded.sale, scripts = excluded.scripts, checked_at = excluded.checked_at,
       free_at = COALESCE(excluded.free_at, domain_checks.free_at)`,
    r.domain,
    r.registered,
    r.created_at,
    r.registrar,
    r.ns,
    r.record,
    r.http,
    r.final_host,
    r.title,
    r.sale,
    r.scripts,
    r.checked_at,
    r.registered === 'no' ? r.checked_at : null,
  );
}

const line = workLine({
  atOnce: AT_ONCE,
  most: MOST_WAITING,
  tag: 'domains',
  run: async (domain) => save(await checkDomain(domain)),
});
const want = line.want;
export const drainDomains = line.drain;

export function labelsOf(name: string): string[] {
  const plain = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  if (/[^a-z0-9\s.\-_]/.test(plain)) return [];
  const words = plain.split(/[\s.\-_]+/).filter(Boolean);
  const joined = words.join('');
  const out = [joined, words.length > 1 ? words.join('-') : ''].filter(
    (l) => l.length >= 3 && l.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l),
  );
  return [...new Set(out)];
}

export function candidates(names: string[]): Array<{ domain: string; label: string; ending: string; around: boolean }> {
  const out = new Map<string, { domain: string; label: string; ending: string; around: boolean }>();
  const labels = names.flatMap(labelsOf).slice(0, 3);
  const [main] = labels;
  for (const label of labels) {
    for (const ending of label.includes('-') ? ['com'] : ENDINGS)
      out.set(`${label}.${ending}`, { domain: `${label}.${ending}`, label, ending, around: false });
  }
  if (main && !main.includes('-')) {
    for (const b of BEFORE)
      out.set(`${b}${main}.com`, { domain: `${b}${main}.com`, label: main, ending: 'com', around: true });
    for (const a of AFTER)
      out.set(`${main}${a}.com`, { domain: `${main}${a}.com`, label: main, ending: 'com', around: true });
  }
  return [...out.values()];
}

export interface DomainRow {
  domain: string;
  ending: string;
  around: boolean;
  kind: DomainKind;
  created_at: number | null;
  registrar: string;
  record: boolean;
  title: string;
  fresh: boolean;
  mark: 'mine' | 'hide' | null;
}

interface DomainsView {
  status: 'private' | 'no_name' | 'busy' | 'checking' | 'done';
  label: string | null;
  rows: DomainRow[];
  hidden: number;
  checked: number;
  total: number;
  taken: number;
  sale: number;
  free: number;
}

const NEW_MS = 14 * DAY;

export function isNew(c: Pick<DomainCheck, 'registered' | 'created_at' | 'free_at'>, now: number): boolean {
  if (c.registered !== 'yes') return false;
  const since = c.created_at ?? c.free_at ?? null;
  return since !== null && now - since < NEW_MS;
}

export interface NewName {
  domain: string;
  created_at: number | null;
  free_at: number | null;
  kind: DomainKind;
}

const readRow = (c: DomainCheck): DomainCheck => ({
  ...c,
  created_at: c.created_at === null ? null : Number(c.created_at),
  checked_at: Number(c.checked_at),
  http: Number(c.http),
  free_at: c.free_at === null || c.free_at === undefined ? null : Number(c.free_at),
});

export async function newNames(site: Site, now = Date.now()): Promise<NewName[]> {
  if (!isPublicDomain(site.domain)) return [];
  const list = candidates((await siteNames(site)).map((n) => n.name).slice(0, 2)).map((c) => c.domain);
  if (!list.length) return [];
  const load = async () =>
    (await db.all<DomainCheck>('SELECT * FROM domain_checks WHERE domain = ANY(?::text[])', list)).map(readRow);
  const known = await load();
  const had = new Set(known.map((c) => c.domain));
  want(list.filter((d) => !had.has(d)));

  const old = known.filter((c) => now - c.checked_at > 20 * 3_600_000);
  const free = old.filter((c) => c.registered === 'no').map((c) => c.domain);
  const still: string[] = [];
  const again = old.filter((c) => isNew(c, now)).map((c) => c.domain);
  for (let i = 0; i < free.length; i += 10) {
    const ten = free.slice(i, i + 10);
    const servers = await Promise.all(ten.map((d) => net.ns(d)));
    ten.forEach((d, j) => (servers[j]?.length ? again.push(d) : servers[j] && still.push(d)));
  }
  if (still.length)
    await db.run(
      "UPDATE domain_checks SET checked_at = ?, free_at = ? WHERE domain = ANY(?::text[]) AND registered = 'no'",
      now,
      now,
      still,
    );
  for (const d of again.slice(0, 20)) await save(await checkDomain(d, now));

  const marks = new Map(
    (
      await db.all<{ domain: string; mark: 'mine' | 'hide' }>(
        'SELECT domain, mark FROM site_domains WHERE site_id = ?',
        site.id,
      )
    ).map((m) => [m.domain, m.mark]),
  );
  return (await load())
    .filter((c) => isNew(c, now) && !marks.has(c.domain))
    .map((c) => ({
      domain: c.domain,
      created_at: c.created_at,
      free_at: c.free_at ?? null,
      kind: kindFor(c, site, null),
    }))
    .filter((c) => c.kind !== 'yours')
    .sort(
      (a, b) => (b.created_at ?? b.free_at ?? 0) - (a.created_at ?? a.free_at ?? 0) || a.domain.localeCompare(b.domain),
    );
}

export function kindFor(
  c: DomainCheck | undefined,
  site: Pick<Site, 'id' | 'domain'> & { settings?: Site['settings'] },
  mark: 'mine' | 'hide' | null,
): DomainKind {
  if (mark === 'mine') return 'yours';
  if (!c) return 'checking';
  if (c.registered === 'no') return 'free';
  if (c.registered === 'unknown') return 'unknown';
  const own = siteHost(site.domain);
  const names = [own, ...(site.settings?.movedFrom ?? [])];
  if (names.includes(c.domain) || c.final_host === own) return 'yours';
  if (c.scripts.split(',').some((s) => names.includes(s) || s === site.id.toLowerCase())) return 'script';
  if (c.sale) return 'sale';
  if (c.http >= 200 && c.http < 400) return 'live';
  return 'empty';
}

export async function domainsView(site: Site, now = Date.now()): Promise<DomainsView> {
  const empty = { label: null, rows: [], hidden: 0, checked: 0, total: 0, taken: 0, sale: 0, free: 0 };
  if (!isPublicDomain(site.domain)) return { status: 'private', ...empty };
  const names = (await siteNames(site)).map((n) => n.name).slice(0, 2);
  const list = candidates(names);
  if (!list.length) return { status: 'no_name', ...empty };
  const domains = list.map((c) => c.domain);
  const [checks, marks] = await Promise.all([
    db.all<DomainCheck>('SELECT * FROM domain_checks WHERE domain = ANY(?::text[])', domains),
    db.all<{ domain: string; mark: 'mine' | 'hide' }>(
      'SELECT domain, mark FROM site_domains WHERE site_id = ?',
      site.id,
    ),
  ]);
  const byDomain = new Map(checks.map((c) => [c.domain, readRow(c)]));
  const markOf = new Map(marks.map((m) => [m.domain, m.mark]));
  const stale = list.filter((c) => {
    const had = byDomain.get(c.domain);
    return !had || now - had.checked_at > (had.registered === 'unknown' ? RETRY_MS : FRESH_MS);
  });
  const room = stale.length ? want(stale.map((c) => c.domain)) : true;
  const rows: DomainRow[] = list.map((c) => {
    const had = byDomain.get(c.domain);
    const mark = markOf.get(c.domain) ?? null;
    return {
      domain: c.domain,
      ending: c.ending,
      around: c.around,
      kind: kindFor(had, site, mark),
      created_at: had?.created_at ?? null,
      registrar: had?.registrar ?? '',
      record: had?.record ?? false,
      fresh: Boolean(had && isNew(had, now)),
      title: had?.title ?? '',
      mark,
    };
  });
  const shown = rows.filter((r) => r.mark !== 'hide');
  const checking = rows.some((r) => r.kind === 'checking');
  return {
    status: !room ? 'busy' : checking ? 'checking' : 'done',
    label: list[0]!.label,
    rows: shown,
    hidden: rows.length - shown.length,
    checked: rows.filter((r) => r.kind !== 'checking').length,
    total: rows.length,
    taken: shown.filter((r) => ['yours', 'script', 'sale', 'live', 'empty'].includes(r.kind)).length,
    sale: shown.filter((r) => r.kind === 'sale').length,
    free: shown.filter((r) => r.kind === 'free').length,
  };
}

export async function siteDomains(site: Site): Promise<string[]> {
  return candidates((await siteNames(site)).map((n) => n.name).slice(0, 2)).map((c) => c.domain);
}

export async function markDomain(
  siteId: string,
  domain: string,
  mark: 'mine' | 'hide' | null,
  now = Date.now(),
): Promise<void> {
  if (mark === null) await db.run('DELETE FROM site_domains WHERE site_id = ? AND domain = ?', siteId, domain);
  else
    await db.run(
      'INSERT INTO site_domains (site_id, domain, mark, at) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, domain) DO UPDATE SET mark = excluded.mark, at = excluded.at',
      siteId,
      domain,
      mark,
      now,
    );
}
