import { Resolver } from 'node:dns/promises';
import { config } from '../config';
import { db, type Site } from '../db/app';
import { isPublicDomain, siteHost } from '../attribution/posts';
import { BOT_INFO_URL, safeFetch } from '../growth/safe-fetch';
import { siteNames } from './mentions';
import { labelsOf, readPage } from './domains';
import { hostLine, workLine } from './line';
import { hiddenSources } from './hidden';

/**
 * Your name on platforms: is the site's name taken on GitHub, npm, Bluesky, YouTube and the hosts AI builders
 * publish on (name.vercel.app…), and is the account there yours?
 *
 * Only places that answer clearly are asked, each through its own public door (an API where there is one),
 * and each proves itself every day: an account we know exists must come back "taken" and a made-up name
 * "free". A place that fails its own test says "couldn't tell" until it passes again; it never guesses.
 * Places behind a login (Instagram, TikTok, LinkedIn, X without a paid key) are never guessed either: the
 * card gives the exact link to open.
 *
 * "Yours" needs proof: the account links to the site (a GitHub profile's website, a package's homepage, a
 * Mastodon link), the Bluesky handle is the site's own domain, or the page there sends people to the site or
 * runs its script.
 *
 * What a name is on a platform doesn't depend on who asks, so each answer is kept once for everyone
 * (handle_checks) for a week; checks run only when someone opens the card, one question at a time per
 * platform with a pause.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A clear answer is good for a week; "couldn't tell" is tried again after 6 hours. */
const FRESH_MS = 7 * DAY;
const RETRY_MS = 6 * HOUR;
const AT_ONCE = 6;
const MOST_WAITING = 20_000;
const UA = `RankTapeNameCheck/1.0 (+${BOT_INFO_URL})`;

type HandleState = 'taken' | 'free' | 'unknown';

interface HandleCheck {
  platform: string;
  name: string;
  state: HandleState;
  /** the account's own title (display name, package summary, page title) */
  title: string;
  /** the sites it links to, comma-separated */
  links: string;
  created_at: number | null;
  checked_at: number;
}

type HandleKind = 'yours' | 'taken' | 'free' | 'unknown' | 'link' | 'checking';

// the network, swappable in tests

export interface Answer {
  status: number;
  url: string;
  text: string;
}
interface HandleNet {
  get(url: string, opts?: { headers?: Record<string, string>; maxBytes?: number }): Promise<Answer | null>;
  /** true: the name exists in DNS; false: it doesn't; null: DNS didn't answer clearly */
  resolves(host: string): Promise<boolean | null>;
}

const resolver = new Resolver({ timeout: 3000, tries: 2 });

const realNet: HandleNet = {
  async get(url, opts = {}) {
    try {
      const r = await safeFetch(url, {
        timeoutMs: 8_000,
        maxBytes: opts.maxBytes ?? 300_000,
        headers: { 'User-Agent': UA, Accept: 'application/json, text/html;q=0.9, */*;q=0.5', ...opts.headers },
      });
      return { status: r.status, url: r.url, text: r.text };
    } catch (e) {
      console.warn('[handles] no answer from', new URL(url).hostname, (e as Error).message);
      return null;
    }
  },
  async resolves(host) {
    try {
      return (await resolver.resolve4(host)).length > 0;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return false;
      console.warn('[handles] DNS did not answer for', host, code);
      return null;
    }
  },
};

let net: HandleNet = realNet;
let gapForTests: number | null = null;
/** Tests answer for the network, with a shorter pause between questions. */
export function setHandleNet(n: HandleNet | null, gapMs: number | null = null): void {
  net = n ?? realNet;
  gapForTests = n ? gapMs : null;
  health.clear();
}

// the platforms

/** What a platform said about a name; null when it didn't answer clearly. */
export type Read = { state: 'taken' | 'free'; title?: string; links?: string[]; created_at?: number | null } | null;

export interface Platform {
  id: string;
  label: string;
  /** its own address, for the icon */
  home: string;
  group: 'code' | 'social' | 'host';
  /** where people see the name there */
  page: (name: string) => string;
  /** a name the platform allows */
  fits: (name: string) => boolean;
  /** asked and read by us; a platform without it is only linked */
  check?: (name: string, net: HandleNet) => Promise<Read>;
  /** an account that exists there, for the daily self-test */
  known?: string;
  /** pause between two questions to it */
  gapMs?: () => number;
}

const json = (text: string): Record<string, any> | null => {
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    // A long answer cut at our size limit: the status already said what we need.
    return null;
  }
};
const time = (v: unknown): number | null =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;

/** An API that answers 200 for a name in use and 404 for a free one. */
async function byStatus(
  url: string,
  read: (j: Record<string, any>) => Omit<NonNullable<Read>, 'state'>,
  opts?: { headers?: Record<string, string>; maxBytes?: number },
): Promise<Read> {
  const a = await net.get(url, opts);
  if (!a) return null;
  if (a.status === 404) return { state: 'free' };
  if (a.status !== 200) return null;
  const j = json(a.text);
  return { state: 'taken', ...(j ? read(j) : {}) };
}

const hostOf = (u: string): string => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

/**
 * A host that gives each name its own address (name.vercel.app): someone's page there, or the host's "not
 * found".
 */
async function byPage(url: string, missing: (a: Answer) => boolean): Promise<Read> {
  const a = await net.get(url, { maxBytes: 200_000 });
  if (!a) return null;
  // Only the host's own "not found", at the address asked: a name it sends elsewhere is in use, even when
  // that other address says "not found" (api.netlify.app goes to Netlify's own API, which answers 404).
  if (missing(a) && hostOf(a.url) === hostOf(url)) return { state: 'free' };
  if (a.status >= 500) return null;
  const page = readPage(a.text);
  return { state: 'taken', title: page.title, links: [a.url, ...page.scripts.split(',')] };
}

/** A host whose free names don't exist in DNS. */
async function byDns(host: string): Promise<Read> {
  const r = await net.resolves(host);
  if (r === null) return null;
  if (!r) return { state: 'free' };
  const a = await net.get(`https://${host}/`, { maxBytes: 200_000 });
  const page = a && a.status < 500 ? readPage(a.text) : null;
  return { state: 'taken', title: page?.title ?? '', links: a ? [a.url, ...(page?.scripts.split(',') ?? [])] : [] };
}

const label63 = (n: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(n);
const ghHeaders = (): Record<string, string> => ({
  Accept: 'application/vnd.github+json',
  ...(config.githubToken ? { Authorization: `Bearer ${config.githubToken}` } : {}),
});

export const PLATFORMS: Platform[] = [
  {
    id: 'github',
    label: 'GitHub',
    home: 'github.com',
    group: 'code',
    page: (n) => `https://github.com/${n}`,
    fits: (n) => /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(n),
    known: 'torvalds',
    // 60 an hour without a token, 5,000 with one (docs.github.com, rate limits).
    gapMs: () => (config.githubToken ? 1_000 : 61_000),
    check: (n) =>
      byStatus(
        `https://api.github.com/users/${n}`,
        (j) => ({ title: j.name || j.login || '', links: [j.blog], created_at: time(j.created_at) }),
        { headers: ghHeaders() },
      ),
  },
  {
    id: 'npm',
    label: 'npm',
    home: 'npmjs.com',
    group: 'code',
    page: (n) => `https://www.npmjs.com/package/${n}`,
    fits: (n) => /^[a-z0-9][a-z0-9._-]{0,213}$/.test(n),
    known: 'react',
    check: (n) =>
      byStatus(`https://registry.npmjs.org/${n}/latest`, (j) => ({
        title: j.description || '',
        links: [j.homepage, typeof j.repository === 'string' ? j.repository : j.repository?.url],
      })),
  },
  {
    id: 'pypi',
    label: 'PyPI',
    home: 'pypi.org',
    group: 'code',
    page: (n) => `https://pypi.org/project/${n}/`,
    fits: (n) => /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(n),
    known: 'requests',
    check: (n) =>
      byStatus(
        `https://pypi.org/pypi/${n}/json`,
        (j) => ({
          title: j.info?.summary || '',
          links: [j.info?.home_page, ...Object.values(j.info?.project_urls ?? {})],
        }),
        { maxBytes: 400_000 },
      ),
  },
  {
    id: 'crates',
    label: 'crates.io',
    home: 'crates.io',
    group: 'code',
    page: (n) => `https://crates.io/crates/${n}`,
    fits: (n) => /^[a-z][a-z0-9_-]{0,63}$/.test(n),
    known: 'serde',
    check: (n) =>
      byStatus(`https://crates.io/api/v1/crates/${n}?include=`, (j) => ({
        title: j.crate?.description || '',
        links: [j.crate?.homepage, j.crate?.repository, j.crate?.documentation],
        created_at: time(j.crate?.created_at),
      })),
  },
  {
    id: 'docker',
    label: 'Docker Hub',
    home: 'hub.docker.com',
    group: 'code',
    page: (n) => `https://hub.docker.com/u/${n}`,
    fits: (n) => /^[a-z0-9]{4,30}$/.test(n),
    known: 'nginx',
    // A team answers here too: the address moves to /v2/orgs/ (followed).
    check: (n) =>
      byStatus(`https://hub.docker.com/v2/users/${n}/`, (j) => ({
        title: j.full_name || j.orgname || j.username || '',
        links: [j.profile_url],
        created_at: time(j.date_joined),
      })),
  },
  {
    id: 'huggingface',
    label: 'Hugging Face',
    home: 'huggingface.co',
    group: 'code',
    page: (n) => `https://huggingface.co/${n}`,
    fits: (n) => /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/.test(n),
    known: 'huggingface',
    async check(n) {
      const read = (j: Record<string, any>) => ({ title: j.fullname || '' });
      const user = await byStatus(`https://huggingface.co/api/users/${n}/overview`, read);
      // People and teams are kept apart: a name is free only when neither has it.
      return user?.state === 'free' ? byStatus(`https://huggingface.co/api/organizations/${n}/overview`, read) : user;
    },
  },
  {
    id: 'bluesky',
    label: 'Bluesky',
    home: 'bsky.app',
    group: 'social',
    page: (n) => `https://bsky.app/profile/${n.includes('.') ? n : `${n}.bsky.social`}`,
    // A bsky.social name has 3 to 18 characters; a domain of its own is checked as it is.
    fits: (n) => (n.includes('.') ? isPublicDomain(n) : /^[a-z0-9](?:[a-z0-9-]{1,16}[a-z0-9])$/.test(n)),
    known: 'atproto',
    async check(n) {
      const handle = n.includes('.') ? n : `${n}.bsky.social`;
      const a = await net.get(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`);
      if (!a) return null;
      if (a.status === 400 && /unable to resolve handle/i.test(a.text)) return { state: 'free' };
      const did = a.status === 200 ? json(a.text)?.did : null;
      if (typeof did !== 'string') return null;
      const p = await net.get(
        `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      );
      const j = p?.status === 200 ? json(p.text) : null;
      return { state: 'taken', title: j?.displayName || '', links: [j?.description], created_at: time(j?.createdAt) };
    },
  },
  {
    id: 'mastodon',
    label: 'Mastodon',
    home: 'mastodon.social',
    group: 'social',
    page: (n) => `https://mastodon.social/@${n}`,
    fits: (n) => /^[a-z0-9_]{1,30}$/.test(n),
    known: 'Gargron',
    check: (n) =>
      byStatus(`https://mastodon.social/api/v1/accounts/lookup?acct=${n}`, (j) => ({
        title: j.display_name || j.username || '',
        links: [j.note, ...(j.fields ?? []).map((f: { value?: string }) => f.value)],
        created_at: time(j.created_at),
      })),
  },
  {
    id: 'youtube',
    label: 'YouTube',
    home: 'youtube.com',
    group: 'social',
    page: (n) => `https://www.youtube.com/@${n}`,
    fits: (n) => /^[a-z0-9._-]{3,30}$/.test(n),
    known: 'YouTube',
    async check(n) {
      // The page of a channel is megabytes long: its start says enough.
      const a = await net.get(`https://www.youtube.com/@${n}`, { maxBytes: 80_000 });
      if (!a) return null;
      if (a.status === 404) return { state: 'free' };
      if (a.status !== 200) return null;
      return { state: 'taken', title: readPage(a.text).title.replace(/\s*-\s*YouTube$/, '') };
    },
  },
  {
    id: 'x',
    label: 'X',
    home: 'x.com',
    group: 'social',
    page: (n) => `https://x.com/${n}`,
    fits: (n) => /^[a-z0-9_]{1,15}$/.test(n),
  },
  {
    id: 'instagram',
    label: 'Instagram',
    home: 'instagram.com',
    group: 'social',
    page: (n) => `https://www.instagram.com/${n}/`,
    fits: (n) => /^[a-z0-9._]{1,30}$/.test(n),
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    home: 'tiktok.com',
    group: 'social',
    page: (n) => `https://www.tiktok.com/@${n}`,
    fits: (n) => /^[a-z0-9._]{2,24}$/.test(n),
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    home: 'linkedin.com',
    group: 'social',
    page: (n) => `https://www.linkedin.com/company/${n}`,
    fits: label63,
  },
  {
    id: 'reddit',
    label: 'Reddit',
    home: 'reddit.com',
    group: 'social',
    page: (n) => `https://www.reddit.com/r/${n}`,
    fits: (n) => /^[a-z0-9_]{3,21}$/.test(n),
  },
  {
    id: 'producthunt',
    label: 'Product Hunt',
    home: 'producthunt.com',
    group: 'social',
    page: (n) => `https://www.producthunt.com/products/${n}`,
    fits: label63,
  },
  {
    id: 'vercel',
    label: 'Vercel',
    home: 'vercel.com',
    group: 'host',
    page: (n) => `https://${n}.vercel.app`,
    fits: label63,
    known: 'vercel',
    check: (n) => byPage(`https://${n}.vercel.app/`, (a) => a.status === 404),
  },
  {
    id: 'netlify',
    label: 'Netlify',
    home: 'netlify.com',
    group: 'host',
    page: (n) => `https://${n}.netlify.app`,
    fits: label63,
    known: 'docs',
    check: (n) => byPage(`https://${n}.netlify.app/`, (a) => a.status === 404),
  },
  {
    id: 'lovable',
    label: 'Lovable',
    home: 'lovable.dev',
    group: 'host',
    page: (n) => `https://${n}.lovable.app`,
    fits: label63,
    known: 'docs',
    // An unfinished project also answers 404, with its own title: only "Project not found" is free.
    check: (n) =>
      byPage(
        `https://${n}.lovable.app/`,
        (a) => a.status === 404 && /<title>\s*Project not found\s*<\/title>/i.test(a.text),
      ),
  },
  {
    id: 'framer',
    label: 'Framer',
    home: 'framer.com',
    group: 'host',
    page: (n) => `https://${n}.framer.website`,
    fits: label63,
    known: 'community',
    check: (n) => byPage(`https://${n}.framer.website/`, (a) => a.status === 404),
  },
  {
    id: 'fly',
    label: 'Fly.io',
    home: 'fly.io',
    group: 'host',
    page: (n) => `https://${n}.fly.dev`,
    fits: label63,
    known: 'plausible',
    check: (n) => byDns(`${n}.fly.dev`),
  },
  {
    id: 'pages',
    label: 'Cloudflare Pages',
    home: 'pages.cloudflare.com',
    group: 'host',
    page: (n) => `https://${n}.pages.dev`,
    fits: label63,
    known: 'hono',
    check: (n) => byDns(`${n}.pages.dev`),
  },
];
const BY_ID = new Map(PLATFORMS.map((p) => [p.id, p]));

// each platform proves itself

/** One question at a time to each platform, with its pause. */
const inLine = hostLine((id) => gapForTests ?? BY_ID.get(id)?.gapMs?.() ?? 1_000);
const ask = (p: Platform, name: string): Promise<Read> => inLine(p.id, () => p.check!(name, net));

/**
 * One question to one platform, in its line with its pause, without the daily self-test or the shared store:
 * for the weekly accuracy job (accuracy.ts), which needs each platform's own answer, right or wrong. null: no
 * clear answer.
 */
export async function askHandle(platform: string, name: string): Promise<Read> {
  const p = BY_ID.get(platform);
  if (!p?.check || !p.fits(name)) return null;
  return ask(p, name).catch(
    (e) => (console.warn('[handles] accuracy question failed', platform, name, (e as Error).message), null),
  );
}

const health = new Map<string, { ok: boolean; at: number; pending?: Promise<boolean> }>();

/**
 * Today's self-test: the known account comes back taken and a made-up name free. Passing holds a day, failing
 * an hour.
 */
export async function healthy(p: Platform, now = Date.now()): Promise<boolean> {
  const h = health.get(p.id);
  if (h?.pending) return h.pending;
  if (h && now - h.at < (h.ok ? DAY : HOUR)) return h.ok;
  const pending = (async () => {
    const madeUp = `zq${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const known = await ask(p, p.known!);
    const free = await ask(p, madeUp);
    const ok = known?.state === 'taken' && free?.state === 'free';
    if (!ok)
      console.warn(
        `[handles] ${p.id} failed its own test: ${p.known} came back ${known?.state ?? 'with no answer'}, a made-up name ${free?.state ?? 'with no answer'}`,
      );
    health.set(p.id, { ok, at: Date.now() });
    return ok;
  })();
  health.set(p.id, { ok: h?.ok ?? false, at: h?.at ?? 0, pending });
  return pending;
}

/** Hosts the account links to, from its links and texts ("https://www.example.com/x", "example.com"). */
export function hostsIn(values: unknown[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (typeof v !== 'string') continue;
    // A host after "https://" or standing on its own: never a piece of a path (github.com/a/b.git) or an
    // email.
    for (const m of v
      .toLowerCase()
      .matchAll(/(?:https?:\/\/|(?<![\w.@/-]))((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?![a-z0-9-])/g))
      out.add(m[1]!.replace(/^www\./, ''));
  }
  return [...out].slice(0, 12);
}

/** Asks one platform about one name. Never throws: "couldn't tell" is an answer. */
export async function checkHandle(platform: string, name: string, now = Date.now()): Promise<HandleCheck> {
  const row: HandleCheck = {
    platform,
    name,
    state: 'unknown',
    title: '',
    links: '',
    created_at: null,
    checked_at: now,
  };
  const p = BY_ID.get(platform);
  if (!p?.check || !p.fits(name)) return row;
  if (!(await healthy(p, now))) return row;
  const r = await ask(p, name).catch(
    (e) => (console.warn('[handles] check failed', platform, name, (e as Error).message), null),
  );
  if (!r) return row;
  row.state = r.state;
  if (r.state === 'taken') {
    row.title = (r.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    row.links = hostsIn(r.links ?? []).join(',');
    row.created_at = r.created_at ?? null;
  }
  return row;
}

// the line of names to check

async function save(r: HandleCheck): Promise<void> {
  await db.run(
    `INSERT INTO handle_checks (platform, name, state, title, links, created_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (platform, name) DO UPDATE SET state = excluded.state, title = excluded.title, links = excluded.links, created_at = excluded.created_at, checked_at = excluded.checked_at`,
    r.platform,
    r.name,
    r.state,
    r.title,
    r.links,
    r.created_at,
    r.checked_at,
  );
}

const keyOf = (platform: string, name: string) => `${platform} ${name}`;
const line = workLine({
  atOnce: AT_ONCE,
  most: MOST_WAITING,
  tag: 'handles',
  run: async (key) => {
    const [platform, name] = key.split(' ') as [string, string];
    await save(await checkHandle(platform, name));
  },
});
/** Tests: wait until the line is empty. */
export const drainHandles = line.drain;

// one site's card

export interface HandleRow {
  platform: string;
  label: string;
  home: string;
  group: Platform['group'];
  name: string;
  url: string;
  kind: HandleKind;
  title: string;
  created_at: number | null;
  mark: 'mine' | 'hide' | null;
}

interface HandlesView {
  status: 'private' | 'no_name' | 'busy' | 'checking' | 'done';
  name: string | null;
  rows: HandleRow[];
  hidden: number;
  checked: number;
  total: number;
  yours: number;
  taken: number;
  free: number;
}

/**
 * The names a site's card looks at: each name once on every platform it fits, and the site's own domain on
 * Bluesky.
 */
export function handleList(names: string[], domain: string): Array<{ platform: Platform; name: string }> {
  const labels = [...new Set(names.map((n) => labelsOf(n)[0]).filter((l): l is string => !!l))].slice(0, 2);
  const out = labels.flatMap((name) => PLATFORMS.filter((p) => p.fits(name)).map((platform) => ({ platform, name })));
  const host = siteHost(domain);
  if (isPublicDomain(host)) out.push({ platform: BY_ID.get('bluesky')!, name: host });
  return out;
}

const NONE: ReadonlySet<string> = new Set();

/** What one name on one platform is to this site. */
export function kindFor(
  p: Platform,
  name: string,
  c: HandleCheck | undefined,
  domain: string,
  mark: 'mine' | 'hide' | null,
  hidden: ReadonlySet<string> = NONE,
): HandleKind {
  if (mark === 'mine') return 'yours';
  // Not asked, or under 95% right this week (accuracy.ts): only the link, to check by hand.
  if (!p.check || hidden.has(p.id)) return 'link';
  if (!c) return 'checking';
  if (c.state !== 'taken') return c.state;
  const host = siteHost(domain);
  // A Bluesky handle that is the site's domain can only be set by whoever controls that domain.
  if (p.id === 'bluesky' && name === host) return 'yours';
  if (c.links.split(',').some((h) => h === host || h.endsWith(`.${host}`))) return 'yours';
  return 'taken';
}

export async function handlesView(site: Site, now = Date.now()): Promise<HandlesView> {
  const empty = { name: null, rows: [], hidden: 0, checked: 0, total: 0, yours: 0, taken: 0, free: 0 };
  if (!isPublicDomain(site.domain)) return { status: 'private', ...empty };
  const list = handleList(
    (await siteNames(site)).map((n) => n.name),
    site.domain,
  );
  if (!list.length) return { status: 'no_name', ...empty };
  const hidden = await hiddenSources(now);
  const asked = list.filter((l) => l.platform.check && !hidden.has(l.platform.id));
  const [checks, marks] = await Promise.all([
    // By name (indexed): a few names, each on every platform; the rows of names not asked here are left out
    // below.
    asked.length
      ? db.all<HandleCheck>('SELECT * FROM handle_checks WHERE name = ANY(?::text[])', [
          ...new Set(asked.map((l) => l.name)),
        ])
      : Promise.resolve([] as HandleCheck[]),
    db.all<{ platform: string; name: string; mark: 'mine' | 'hide' }>(
      'SELECT platform, name, mark FROM site_handles WHERE site_id = ?',
      site.id,
    ),
  ]);
  const had = new Map(
    checks.map((c) => [
      keyOf(c.platform, c.name),
      { ...c, created_at: c.created_at === null ? null : Number(c.created_at), checked_at: Number(c.checked_at) },
    ]),
  );
  const markOf = new Map(marks.map((m) => [keyOf(m.platform, m.name), m.mark]));
  const stale = asked.filter((l) => {
    const c = had.get(keyOf(l.platform.id, l.name));
    return !c || now - c.checked_at > (c.state === 'unknown' ? RETRY_MS : FRESH_MS);
  });
  const room = stale.length ? line.want(stale.map((l) => keyOf(l.platform.id, l.name))) : true;
  const rows: HandleRow[] = list.map(({ platform: p, name }) => {
    const c = had.get(keyOf(p.id, name));
    const mark = markOf.get(keyOf(p.id, name)) ?? null;
    return {
      platform: p.id,
      label: p.label,
      home: p.home,
      group: p.group,
      name,
      url: p.page(name),
      kind: kindFor(p, name, c, site.domain, mark, hidden),
      title: c?.title ?? '',
      created_at: c?.created_at ?? null,
      mark,
    };
  });
  const shown = rows.filter((r) => r.mark !== 'hide');
  const checking = rows.some((r) => r.kind === 'checking');
  return {
    status: !room ? 'busy' : checking ? 'checking' : 'done',
    name: list[0]!.name,
    rows: shown,
    hidden: rows.length - shown.length,
    checked: rows.filter((r) => r.kind !== 'checking' && r.kind !== 'link').length,
    total: rows.filter((r) => r.kind !== 'link').length,
    yours: shown.filter((r) => r.kind === 'yours').length,
    taken: shown.filter((r) => r.kind === 'taken').length,
    free: shown.filter((r) => r.kind === 'free').length,
  };
}

/** Every platform and name this site's card shows: the only ones a mark may name. */
export async function siteHandles(site: Site): Promise<Array<{ platform: string; name: string }>> {
  return handleList(
    (await siteNames(site)).map((n) => n.name),
    site.domain,
  ).map((l) => ({ platform: l.platform.id, name: l.name }));
}

export async function markHandle(
  siteId: string,
  platform: string,
  name: string,
  mark: 'mine' | 'hide' | null,
  now = Date.now(),
): Promise<void> {
  if (mark === null)
    await db.run('DELETE FROM site_handles WHERE site_id = ? AND platform = ? AND name = ?', siteId, platform, name);
  else
    await db.run(
      'INSERT INTO site_handles (site_id, platform, name, mark, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (site_id, platform, name) DO UPDATE SET mark = excluded.mark, at = excluded.at',
      siteId,
      platform,
      name,
      mark,
      now,
    );
}
