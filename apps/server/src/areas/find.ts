import { BROWSER_UA, parseRobots, type Fetcher } from '@ranktape/engine';
import { OPENED_PAGE } from '../analytics/counted';
import { EVENTS, query } from '../db/clickhouse';
import { hostAllowed, type Site } from '../db/app';
import { engineFetcher } from '../grow/fetcher';
import { rolesSeen } from '../ingest/identity';
import { siteBase } from '../links/routes';

/**
 * Find the parts of a website and the kinds of people who use it, the way a careful person would: read what
 * the site says about itself, then check it against what visitors actually did. Nothing is guessed from the
 * name of the site.
 *
 * Where each clue comes from:
 *  - robots: the site's robots.txt asks search engines to stay out of an address
 *  - links: the home page links to it (a "Log in" link, an app.example.com)
 *  - code: the website's own JavaScript names it (an app's routes live there, even when no page links to them)
 *  - door: opened as a stranger, it sends us to sign in, or refuses
 *  - visits: people opened pages there in the last 4 weeks
 *  - roles: the site's app names people's roles itself (ranktape.identify(id, { role }))
 *
 * Only words we know mean an app or a role become an area ("/admin", "/seller", "/dashboard"). Anything else
 * stays the public website, so a blog is never mistaken for a back office. The owner can add what we missed.
 */

export type Clue = 'robots' | 'links' | 'code' | 'door' | 'visits';
type AreaKind = 'signin' | 'app' | 'staff' | 'role';

export interface FoundArea {
  where: string;
  kind: AreaKind;
  /** who uses it, as we'd name them: "Admins", "Sellers", "Signed-in users" */
  role: string;
  clues: Clue[];
  /**
   * page views and different people there in the last 4 weeks (0 when the tag wasn't there, or it's not
   * watched)
   */
  views: number;
  people: number;
}

export type Model = 'saas' | 'marketplace' | 'shop' | 'content';

export interface Found {
  at: number;
  domain: string;
  /** what kind of business it looks like, and the words on the home page that say so */
  model: { kind: Model; words: string[] } | null;
  areas: FoundArea[];
  /** roles the site's own app gave its signed-in people */
  roles: Array<{ name: string; people: number }>;
  /** all page views and people in the last 4 weeks, for the share each part has */
  total: { views: number; people: number };
  /** what we could read, so the screen says what was looked at */
  read: { robots: boolean; home: boolean; scripts: number; visits: boolean };
}

// words

const SIGNIN = new Set([
  'login',
  'log-in',
  'signin',
  'sign-in',
  'signup',
  'sign-up',
  'register',
  'join',
  'auth',
  'sso',
  'forgot-password',
  'reset-password',
  'password-reset',
  'magic-link',
  'verify-email',
  'logout',
  'sign-out',
  'signout',
]);
const APP = new Set([
  'app',
  'dashboard',
  'account',
  'accounts',
  'my',
  'me',
  'settings',
  'profile',
  'workspace',
  'workspaces',
  'projects',
  'inbox',
  'billing',
  'portal',
  'console',
  'studio',
  'onboarding',
  'welcome',
  'org',
  'orgs',
  'organization',
  'organizations',
  'team',
  'teams',
  'library',
  'feed',
  'notifications',
  'messages',
  'orders',
]);
/** A first word of an address → who uses it. Staff areas first: they are the ones people most want left out. */
const ROLE_WORDS: Array<[RegExp, string, AreaKind]> = [
  [/^(super-?admin|sys-?admin|superuser|root)$/, 'Super admins', 'staff'],
  [
    /^(admin|admins|administrator|wp-admin|admin-?panel|admin-?area|admin-?portal|backoffice|back-office|backstage|cpanel|control-?panel|manage|management|cms|internal|staff|ops)$/,
    'Admins',
    'staff',
  ],
  [/^(moderator|moderators|moderation|mod)$/, 'Moderators', 'staff'],
  [
    /^(seller|sellers|merchant|merchants|vendor|vendors|supplier|suppliers|seller-?center|seller-?central|store-?admin|shop-?admin)$/,
    'Sellers',
    'role',
  ],
  [/^(buyer|buyers)$/, 'Buyers', 'role'],
  [/^(partner|partners|affiliate|affiliates|reseller|resellers|agency|agencies)$/, 'Partners', 'role'],
  [/^(creator|creators|author|authors|publisher|publishers)$/, 'Creators', 'role'],
  [/^(instructor|instructors|teacher|teachers|tutor|tutors|coach|coaches)$/, 'Teachers', 'role'],
  [/^(student|students|learner|learners)$/, 'Students', 'role'],
  [/^(host|hosts|organizer|organizers|landlord|landlords)$/, 'Hosts', 'role'],
  [/^(driver|drivers|courier|couriers|rider|riders)$/, 'Drivers', 'role'],
  [/^(doctor|doctors|clinician|clinicians|therapist|therapists|provider|providers)$/, 'Doctors', 'role'],
  [/^(patient|patients)$/, 'Patients', 'role'],
  [/^(employer|employers|recruiter|recruiters)$/, 'Employers', 'role'],
  [/^(candidate|candidates|freelancer|freelancers|talent)$/, 'Candidates', 'role'],
  [/^(member|members|customer|customers|client|clients)$/, 'Members', 'role'],
];

/** What a first word of an address (or of a host) means, or null for "part of the public website". */
export function meaning(word: string): { kind: AreaKind; role: string } | null {
  const w = word.toLowerCase();
  if (SIGNIN.has(w)) return { kind: 'signin', role: 'Signing in' };
  for (const [re, role, kind] of ROLE_WORDS) if (re.test(w)) return { kind, role };
  if (APP.has(w)) return { kind: 'app', role: 'Signed-in users' };
  return null;
}

const MODEL_WORDS: Array<[Model, RegExp]> = [
  [
    'marketplace',
    /\b(become an? (seller|vendor|host|partner|creator|driver|tutor|instructor|merchant)|sell on|start selling|list your (property|space|item|items|product|products|services?)|marketplace|buyers and sellers|for sellers|for vendors|for hosts)\b/gi,
  ],
  ['shop', /\b(add to cart|add to bag|shop now|free shipping|your cart|in stock|out of stock)\b/gi],
  [
    'saas',
    /\b(free trial|start for free|try (it )?(for )?free|get started|book a demo|per month|per seat|\/mo\b|pricing)\b/gi,
  ],
  ['content', /\b(newsletter|subscribe|latest posts|read more|latest articles)\b/gi],
];

/** The kind of business the home page reads like, with the words that say so. Null when nothing says. */
export function modelOf(html: string): Found['model'] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .slice(0, 200_000);
  let best: Found['model'] = null;
  for (const [kind, re] of MODEL_WORDS) {
    const words = [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))];
    // Shops show "cdn.shopify.com" in the page itself, not in its words.
    if (kind === 'shop' && /cdn\.shopify\.com|woocommerce/i.test(html)) words.push('a shop platform');
    if (words.length && (!best || words.length > best.words.length)) best = { kind, words: words.slice(0, 3) };
  }
  return best;
}

// reading the site

const AS_VISITOR = { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' };
const ATTR = (tag: string, attr: string) =>
  new RegExp(`<${tag}\\b[^>]*\\b${attr}\\s*=\\s*["']([^"'<>]{1,600})["']`, 'gi');

/** Links and script files a page names, as full addresses on the site's own hosts. */
export function namedIn(html: string, pageUrl: string, site: Site): { links: URL[]; scripts: URL[] } {
  const own = (raw: string): URL | null => {
    try {
      const u = new URL(raw.replace(/&amp;/g, '&'), pageUrl);
      return (u.protocol === 'https:' || u.protocol === 'http:') && hostAllowed(site, u.hostname) ? u : null;
    } catch {
      return null;
    }
  };
  const head = html.slice(0, 2_000_000);
  const links = [...head.matchAll(ATTR('a', 'href'))].map((m) => own(m[1]!)).filter((u): u is URL => u !== null);
  const scripts = [
    ...[...head.matchAll(ATTR('script', 'src'))].map((m) => m[1]!),
    ...[...head.matchAll(/<link\b[^>]*\brel\s*=\s*["']?modulepreload["']?[^>]*>/gi)].map(
      (m) => /href\s*=\s*["']([^"'<>]{1,600})["']/i.exec(m[0])?.[1] ?? '',
    ),
  ]
    .filter(Boolean)
    .map(own)
    .filter((u): u is URL => u !== null);
  return { links, scripts };
}

/** First words of the addresses a script names: "/admin/users" → "admin". Only the ones that mean something. */
export function routesIn(js: string): Set<string> {
  const out = new Set<string>();
  const add = (w: string) => meaning(w) && out.add(w.toLowerCase());
  // "/dashboard", '/admin/users', `/seller/${id}`
  for (const m of js.matchAll(/["'`]\/([a-zA-Z][\w-]{1,40})(?=[/"'`?#$])/g)) add(m[1]!);
  // React Router's relative routes: { path: "admin", children: [...] }
  for (const m of js.matchAll(/\bpath\s*:\s*["']([a-zA-Z][\w-]{1,40})["']/g)) add(m[1]!);
  return out;
}

/** The first word of a path: "/admin/users" → "admin". */
const firstWord = (path: string): string => path.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
/** The first label of a host under the site's domain: "app.example.com" → "app". Null for the domain itself. */
function subOf(host: string, site: Site): string | null {
  const bare = site.domain.replace(/:\d+$/, '').replace(/^www\./, '');
  const h = host.toLowerCase().replace(/^www\./, '');
  if (h === bare || !h.endsWith('.' + bare)) return null;
  const label = h.slice(0, -bare.length - 1);
  return label.includes('.') ? null : label;
}

/**
 * Where an address belongs, if anywhere but the public website. On an app's own host (app.example.com) the
 * host is the area, and a meaningful first word under it is a smaller area inside ("app.example.com/admin").
 * Elsewhere a meaningful first word is an area on every host ("/admin").
 */
export function placeOf(
  hostname: string,
  pathname: string,
  site: Site,
): { where: string; word: string; appHost: string | null } | null {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  const sub = subOf(host, site);
  const appHost = sub && meaning(sub) ? host : null;
  const w = firstWord(pathname);
  if (appHost)
    return w && meaning(w) ? { where: `${appHost}/${w}`, word: w, appHost } : { where: appHost, word: sub!, appHost };
  return w && meaning(w) ? { where: '/' + w, word: w, appHost: null } : null;
}

/** Visits in the last 4 weeks, by host and first word of the path. */
export const VISITS_SQL = `SELECT replaceRegexpOne(lower(hostname), '^www[.]', '') AS h, lower(arrayElement(splitByChar('/', path), 2)) AS w,
  count() AS views, uniq(visitor_id) AS people
  FROM ${EVENTS} WHERE site_id = {site:String} AND ts >= now() - INTERVAL 28 DAY AND ${OPENED_PAGE}
  GROUP BY h, w ORDER BY count() DESC LIMIT 400`;
export const TOTAL_SQL = `SELECT count() AS views, uniq(visitor_id) AS people FROM ${EVENTS} WHERE site_id = {site:String} AND ts >= now() - INTERVAL 28 DAY AND ${OPENED_PAGE}`;

interface FindDeps {
  fetcher: Fetcher;
  visits: (site: Site) => Promise<{
    rows: Array<{ h: string; w: string; views: number; people: number }>;
    total: { views: number; people: number };
  } | null>;
  roles: (siteId: string) => Promise<Array<{ name: string; people: number }>>;
}

async function readVisits(site: Site): Promise<Awaited<ReturnType<FindDeps['visits']>>> {
  try {
    const [rows, total] = await Promise.all([
      query<{ h: string; w: string; views: number; people: number }>(VISITS_SQL, { site: site.id }),
      query<{ views: number; people: number }>(TOTAL_SQL, { site: site.id }),
    ]);
    return {
      rows: rows.map((r) => ({ ...r, views: Number(r.views), people: Number(r.people) })),
      total: { views: Number(total[0]?.views ?? 0), people: Number(total[0]?.people ?? 0) },
    };
  } catch (e) {
    console.error('[watch] visits', site.id, (e as Error).message);
    return null;
  }
}

async function readRoles(siteId: string): Promise<Array<{ name: string; people: number }>> {
  try {
    return await rolesSeen(siteId);
  } catch (e) {
    console.error('[watch] roles', siteId, (e as Error).message);
    return [];
  }
}

const DEFAULT_DEPS: FindDeps = { fetcher: engineFetcher, visits: readVisits, roles: readRoles };

const MOST_SCRIPTS = 8;
const SCRIPT_BYTES = 3_000_000;
const MOST_DOORS = 6;

export async function findAreas(site: Site, deps: FindDeps = DEFAULT_DEPS, now = Date.now()): Promise<Found> {
  const { fetcher } = deps;
  const base = siteBase(site);
  const found = new Map<string, FoundArea>();
  const note = (where: string, word: string, clue: Clue) => {
    const m = meaning(word);
    if (!m) return;
    const a = found.get(where) ?? { where, kind: m.kind, role: m.role, clues: [], views: 0, people: 0 };
    if (!a.clues.includes(clue)) a.clues.push(clue);
    found.set(where, a);
  };
  const read: Found['read'] = { robots: false, home: false, scripts: 0, visits: false };

  const [robotsRes, homeRes, visits, roles] = await Promise.all([
    fetcher(base + '/robots.txt', { timeoutMs: 6000, maxBytes: 200_000, headers: AS_VISITOR }),
    fetcher(base + '/', { timeoutMs: 8000, maxBytes: 2_000_000, headers: AS_VISITOR }),
    deps.visits(site),
    deps.roles(site.id),
  ]);

  // robots.txt: "Disallow: /admin" is the site telling search engines where its back rooms are.
  if (robotsRes.status === 200 && !/<html/i.test(robotsRes.text.slice(0, 500))) {
    read.robots = true;
    for (const g of parseRobots(robotsRes.text).groups)
      for (const r of g.rules)
        if (!r.allow) {
          const w = firstWord(r.path.replace(/[*$].*$/, ''));
          if (w) note('/' + w, w, 'robots');
        }
  }

  // The home page: its links, its words, its scripts. Then the sign-in page and the app's own host, where an
  // app's code usually loads.
  let model: Found['model'] = null;
  const pages: Array<{ url: string; html: string }> = [];
  if (homeRes.status >= 200 && homeRes.status < 300 && homeRes.text) {
    read.home = true;
    model = modelOf(homeRes.text);
    pages.push({ url: homeRes.url || base + '/', html: homeRes.text });
  }
  const more: string[] = [];
  for (const p of pages.slice()) {
    for (const u of namedIn(p.html, p.url, site).links) {
      const at = placeOf(u.hostname, u.pathname, site);
      if (!at) continue;
      note(at.where, at.word, 'links');
      if (at.appHost) {
        note(at.appHost, subOf(at.appHost, site)!, 'links');
        if (more.length < 2 && !more.includes(u.origin + '/')) more.push(u.origin + '/');
      } else if (meaning(at.word)!.kind === 'signin' && more.length < 2 && !more.includes(u.origin + u.pathname))
        more.push(u.origin + u.pathname);
    }
  }
  for (const url of more) {
    const r = await fetcher(url, { timeoutMs: 6000, maxBytes: 1_000_000, headers: AS_VISITOR });
    if (r.status >= 200 && r.status < 300 && r.text) pages.push({ url: r.url || url, html: r.text });
  }

  // The site's own code names its app's addresses, even the ones no page links to.
  const scripts: URL[] = [];
  for (const p of pages)
    for (const s of namedIn(p.html, p.url, site).scripts) if (!scripts.some((x) => x.href === s.href)) scripts.push(s);
  const codeHits: Array<{ host: string; words: Set<string> } | null> = [];
  const list = scripts.slice(0, MOST_SCRIPTS);
  for (let i = 0; i < list.length; i += 4) {
    codeHits.push(
      ...(await Promise.all(
        list.slice(i, i + 4).map(async (s) => {
          const r = await fetcher(s.href, {
            timeoutMs: 8000,
            maxBytes: SCRIPT_BYTES,
            headers: { 'User-Agent': BROWSER_UA, Accept: '*/*' },
          });
          return r.status >= 200 && r.status < 300 && r.text ? { host: s.hostname, words: routesIn(r.text) } : null;
        }),
      )),
    );
  }
  for (const hit of codeHits) {
    if (!hit) continue;
    read.scripts++;
    for (const w of hit.words) {
      const at = placeOf(hit.host, '/' + w, site);
      if (at) note(at.where, at.word, 'code');
    }
  }

  // What people actually opened.
  const views = new Map<string, { views: number; people: number }>();
  const add = (where: string, v: number, p: number) => {
    const x = views.get(where) ?? { views: 0, people: 0 };
    // People can be in several rows; the most in one row is a floor, never a made-up sum.
    views.set(where, { views: x.views + v, people: Math.max(x.people, p) });
  };
  if (visits) {
    read.visits = true;
    for (const r of visits.rows) {
      const at = placeOf(r.h, '/' + r.w, site);
      if (!at) continue;
      note(at.where, at.word, 'visits');
      add(at.where, r.views, r.people);
      // A page deeper in an app's host is in the host's area too.
      if (at.appHost && at.where !== at.appHost) {
        note(at.appHost, subOf(at.appHost, site)!, 'visits');
        add(at.appHost, r.views, r.people);
      }
    }
  }
  for (const [where, v] of views) {
    const a = found.get(where);
    if (a) Object.assign(a, v);
  }

  // Open each app area as a stranger: sent to sign in, or refused, is proof it's behind a sign-in. A page
  // coming back proves nothing (an app made of one page answers every address with the same page), so it says
  // nothing.
  const doors = [...found.values()].filter((a) => a.kind !== 'signin' && a.where.startsWith('/')).slice(0, MOST_DOORS);
  await Promise.all(
    doors.map(async (a) => {
      const r = await fetcher(base + a.where, { manual: true, timeoutMs: 6000, maxBytes: 50_000, headers: AS_VISITOR });
      const to = r.headers.get('location') ?? '';
      const toSignIn = r.status >= 300 && r.status < 400 && [...SIGNIN].some((w) => to.toLowerCase().includes('/' + w));
      if (r.status === 401 || r.status === 403 || toSignIn) a.clues.push('door');
    }),
  );

  const order: AreaKind[] = ['signin', 'app', 'staff', 'role'];
  const areas = [...found.values()]
    .sort(
      (a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.views - a.views || b.clues.length - a.clues.length,
    )
    .slice(0, 24);
  return { at: now, domain: site.domain, model, areas, roles, total: visits?.total ?? { views: 0, people: 0 }, read };
}
