import { OPENED_PAGE } from '../analytics/counted';
import { watchArea } from '../areas/areas';
import { config } from '../config';
import type { Ask } from '../connect/composio';
import { db, getSite, ownHostnames, ownHosts, type Site } from '../db/app';
import { chTime, EVENTS, GSC, insertRows, PAGE_FACTS, query } from '../db/clickhouse';
import { engineFetcher } from '../grow/fetcher';
import { sitemapStatus } from '../grow/sitemap';
import { onNewPage } from '../growth/indexnow';
import { askGoogle, beforeDisconnect } from '../gsc/gsc';
import { randomToken } from '../lib/crypto';
import { orElse } from '../lib/fellback';
import { googleEnabled } from '../lib/google';
import { gently } from '../lib/gently';
import { busy } from '../lib/load';
import { publish } from '../live/live';
import { integrationFor } from '../revenue/integrations';
import { liveSite, metaContent, metaTag } from './getfound';
import { gateOf, gatePrompt, gateView, measuring, type GateView, type Judged, type PageFacts } from './gate';
import { askView, type AskView } from './asks';
import { answerOf, STOPS, take, toAsk, WAITS, type Inspected, type Move } from './life';
import {
  lookAround,
  mapped,
  mapXml,
  PEOPLE_NEEDED,
  type MapPage,
  type RoundDeps,
  type Stage,
  type Told,
} from './pages';
import { keyOf } from './paths';

/**
 * No sitemap needed. Every website gets a map of its pages that keeps itself (pages.ts), and the map lives
 * here, at an address of its own, so nothing has to be added to the website.
 *
 * Google takes a site's map from another address when the same person owns both in Search Console. They own
 * their website there already. The map's own little address is made theirs too, by itself: Google gives a tag
 * for it, the tag goes on the map's page here, Google comes and sees it. It is a page about their website and
 * nothing else, so owning it opens nothing of ours and nothing of anyone else's.
 *
 * After that the map goes to Google again whenever a page joins or leaves it, and Google is asked, page by
 * page, what it did with each one (life.ts).
 */

const DAY = 86_400_000;
const HOUR = 3_600_000;
const GSC_API = 'https://www.googleapis.com/webmasters/v3';
const VERIFY_API = 'https://www.googleapis.com/siteVerification/v1';
const INSPECT_API = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
/**
 * Google takes 2,000 questions a day for one property. Other parts of RankTape ask too, and so may the
 * owner's own tools.
 */
const QUESTIONS_A_DAY = 800;
const QUESTIONS_A_ROUND = 200;

export type Trouble = 'permission' | 'not_owner' | 'no_tag' | 'not_proven' | 'not_sent';

interface MapRow {
  site_id: string;
  key: string;
  origin: string;
  pages: string;
  count: number;
  print: string;
  built_at: number | null;
  changed_at: number | null;
  stale_at: number | null;
  tag: string | null;
  proven_at: number | null;
  sent_at: number | null;
  read_at: number | null;
  trouble: Trouble | null;
  tried_at: number | null;
  gate: string | null;
  asked_day: string;
  asked: number;
}

const mapHome = (key: string): string => `${config.mapUrl}/map/${key}/`;
export const mapFile = (key: string): string => `${mapHome(key)}sitemap.xml`;

const rowOf = (siteId: string) => db.get<MapRow>('SELECT * FROM site_maps WHERE site_id = ?', siteId);
async function ensure(siteId: string): Promise<MapRow> {
  await db.run(
    'INSERT INTO site_maps (site_id, key) VALUES (?, ?) ON CONFLICT (site_id) DO NOTHING',
    siteId,
    randomToken(12),
  );
  return (await rowOf(siteId))!;
}
const pagesOf = (r: Pick<MapRow, 'pages'>): MapPage[] => JSON.parse(r.pages) as MapPage[];

// what is known

const bare = (host: string) =>
  host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/:\d+$/, '');

/** Different people who opened each page, last 90 days. */
const PEOPLE_SQL = `
SELECT path AS m_path, uniq(visitor_id) AS m_people FROM ${EVENTS}
WHERE site_id = {site:String} AND ${OPENED_PAGE} AND status < 400 AND ts > now() - INTERVAL 90 DAY AND hostname IN {hosts:Array(String)}
GROUP BY m_path HAVING m_people >= ${PEOPLE_NEEDED} ORDER BY m_people DESC LIMIT 20000`;
/** Pages Google showed to someone, last 90 days. */
export const SHOWN_SQL = `
SELECT page AS m_page FROM ${GSC} WHERE site_id = {site:String} AND date > today() - 90
GROUP BY m_page HAVING sum(impressions) > 0 ORDER BY sum(impressions) DESC LIMIT 20000`;

type AskHouse = <T>(sql: string, params: Record<string, unknown>) => Promise<T[]>;

async function tellAll(site: Site, now: number, house: AskHouse): Promise<Told> {
  const hosts = ownHosts(site);
  const [people, shown, check] = await Promise.all([
    house<{ m_path: string; m_people: number | string }>(PEOPLE_SQL, {
      site: site.id,
      hosts: ownHostnames(site),
    }).catch(
      orElse([] as Array<{ m_path: string; m_people: number | string }>, '[map] pages people opened', site.domain),
    ),
    house<{ m_page: string }>(SHOWN_SQL, { site: site.id }).catch(
      orElse([] as Array<{ m_page: string }>, '[map] pages Google showed', site.domain),
    ),
    sitemapStatus(site),
  ]);
  const fresh = await db.all<{ path: string }>(
    'SELECT path FROM site_urls WHERE site_id = ? AND first_seen > ? ORDER BY first_seen DESC LIMIT 50',
    site.id,
    now - 3 * DAY,
  );
  return {
    people: people.map((r) => ({ path: r.m_path, people: Number(r.m_people) })),
    // Kept as "example.com/pricing": only this very site's pages, not a blog on another of its names.
    google: shown.flatMap(({ m_page: p }) => {
      const h = hosts.find((d) => p === d || p.startsWith(`${d}/`));
      return h ? [p.slice(h.length) || '/'] : [];
    }),
    list: (check?.pages ?? []).map((p) => p.path),
    fresh: fresh.map((r) => r.path),
  };
}

// keeping it

interface MapDeps extends Partial<Pick<RoundDeps, 'fetcher' | 'now' | 'most' | 'deadlineMs'>> {
  house?: AskHouse;
  keepFacts?: (siteId: string, facts: PageFacts[], now: number) => Promise<void>;
  google?: typeof fetch;
  origin?: string;
}

const going = new Set<string>();

/** One look around the website, and the map written down again. Returns whether a page joined or left it. */
export async function keepMap(
  site: Site,
  deps: MapDeps = {},
): Promise<{ count: number; changed: boolean; down: boolean } | null> {
  if (going.has(site.id)) return null;
  going.add(site.id);
  try {
    const now = deps.now ?? Date.now();
    const fetcher = deps.fetcher ?? engineFetcher;
    const row = await ensure(site.id);
    const [told, origin] = await Promise.all([
      tellAll(site, now, deps.house ?? query),
      deps.origin ?? liveSite(site.domain, fetcher),
    ]);
    const host = bare(new URL(origin).host);
    const r = await lookAround(origin, pagesOf(row), told, {
      fetcher,
      now,
      most: deps.most,
      deadlineMs: deps.deadlineMs,
      isTheirApp: (path) => watchArea(site, host, path) !== null,
    });
    if (r.down) {
      // Its turn is over all the same: a site that is down is looked at again in an hour, not every minute.
      await db.run('UPDATE site_maps SET built_at = ?, stale_at = NULL WHERE site_id = ?', now - DAY + HOUR, site.id);
      return { count: row.count, changed: false, down: true };
    }
    const inIt = mapped(r.pages);
    const print = Bun.hash(mapXml(origin, r.pages)).toString(36);
    const changed = print !== row.print;
    await db.run(
      'UPDATE site_maps SET origin = ?, pages = ?, count = ?, print = ?, built_at = ?, stale_at = NULL, changed_at = CASE WHEN ? THEN ?::bigint ELSE changed_at END WHERE site_id = ?',
      new URL(origin).origin,
      JSON.stringify(r.pages),
      inIt.length,
      print,
      now,
      changed,
      now,
      site.id,
    );
    if (r.facts.length)
      await (deps.keepFacts ?? saveFacts)(site.id, r.facts, now).catch(
        orElse(undefined, '[map] what its pages say was not kept', site.domain),
      );
    xmls.delete(row.key);
    publish(site.id, 'grow', { type: 'map' });
    return { count: inIt.length, changed, down: false };
  } finally {
    going.delete(site.id);
  }
}

/** A page nobody had opened before: the map looks again soon. Called once per new page. */
export const newPage = (siteId: string, now = Date.now()): Promise<unknown> =>
  db.run('UPDATE site_maps SET stale_at = COALESCE(stale_at, ?) WHERE site_id = ?', now, siteId);
onNewPage.push(
  (siteId) =>
    void newPage(siteId).catch((e) => console.error('[map] a new page was not noted', siteId, (e as Error).message)),
);

// giving it to Google

export type Handed = 'sent' | 'same' | 'own_list' | 'no_google' | 'empty' | Trouble;

const put = (ask: Ask, url: string) => ask(url, { method: 'PUT' });
const refused = (status: number) => status === 401 || status === 403;

/** The website's own list is whole: every page of our map is on it. Then Google needs nothing from us. */
async function ownListIsWhole(site: Site, pages: MapPage[]): Promise<boolean> {
  const check = await sitemapStatus(site);
  if (!check?.found || check.state !== 'done') return false;
  // A list longer than what we read of it is a big site's own machine: not second-guessed.
  if (check.total > check.pages.length) return true;
  const listed = new Set(check.pages.map((p) => keyOf(p.path)));
  return pages.every((p) => listed.has(keyOf(p.path)));
}

/** Make the map's address theirs in Search Console, once, and send the map whenever it changed. */
export async function handOver(site: Site, deps: Pick<MapDeps, 'google' | 'now'> = {}): Promise<Handed> {
  const now = deps.now ?? Date.now();
  const row = await rowOf(site.id);
  if (!row?.count) return 'empty';
  const i = await integrationFor(site.id, 'gsc');
  const property = i?.config.property as string | null | undefined;
  if (!i?.has_secret || !property || !i.config.canSubmit) return 'no_google';
  if (await ownListIsWhole(site, mapped(pagesOf(row)))) return 'own_list';
  if (row.sent_at !== null && Number(row.sent_at) >= Number(row.changed_at ?? 0)) return 'same';

  const ask = await askGoogle(i, deps.google ?? fetch);
  const stop = async (trouble: Trouble, said = ''): Promise<Trouble> => {
    console.error('[map] not handed to Google', site.domain, trouble, said.slice(0, 200));
    await db.run('UPDATE site_maps SET trouble = ?, tried_at = ? WHERE site_id = ?', trouble, now, site.id);
    return trouble;
  };
  const home = mapHome(row.key);
  if (row.proven_at === null) {
    // Google takes a map from elsewhere only from someone who owns the website itself, not from a guest of
    // it.
    const mine = await ask(`${GSC_API}/sites/${encodeURIComponent(property)}`);
    if (!mine.ok) return stop(refused(mine.status) ? 'permission' : 'not_sent', `property ${mine.status}`);
    if (((await mine.json()) as { permissionLevel?: string }).permissionLevel !== 'siteOwner') return stop('not_owner');
    const where = { type: 'SITE', identifier: home };
    if (!row.tag) {
      const t = await ask(`${VERIFY_API}/token`, {
        method: 'POST',
        body: JSON.stringify({ verificationMethod: 'META', site: where }),
      });
      if (!t.ok) return stop(refused(t.status) ? 'permission' : 'no_tag', `token ${t.status}`);
      const tag = metaContent(String(((await t.json()) as { token?: unknown }).token ?? ''));
      if (!tag) return stop('no_tag', 'an odd token');
      // On our page before Google is asked to look.
      await db.run('UPDATE site_maps SET tag = ? WHERE site_id = ?', tag, site.id);
    }
    const proved = await ask(`${VERIFY_API}/webResource?verificationMethod=META`, {
      method: 'POST',
      body: JSON.stringify({ site: where }),
    });
    if (!proved.ok)
      return stop(refused(proved.status) ? 'permission' : 'not_proven', `${proved.status} ${await proved.text()}`);
    const added = await put(ask, `${GSC_API}/sites/${encodeURIComponent(home)}`);
    if (!added.ok) return stop('not_proven', `added ${added.status}`);
    await db.run('UPDATE site_maps SET proven_at = ? WHERE site_id = ?', now, site.id);
  }
  const sent = await put(
    ask,
    `${GSC_API}/sites/${encodeURIComponent(home)}/sitemaps/${encodeURIComponent(mapFile(row.key))}`,
  );
  if (!sent.ok) return stop(refused(sent.status) ? 'permission' : 'not_sent', `sent ${sent.status}`);
  await db.run('UPDATE site_maps SET sent_at = ?, trouble = NULL, tried_at = ? WHERE site_id = ?', now, now, site.id);
  publish(site.id, 'grow', { type: 'map' });
  return 'sent';
}

/** They disconnect Google, or delete the site: our map's address leaves their Search Console again. */
export async function takeBack(siteId: string, google: typeof fetch = fetch): Promise<void> {
  const row = await rowOf(siteId);
  if (!row || row.proven_at === null) return;
  // Our page stops saying it is theirs whatever Google answers, and without that tag Google forgets it too.
  await db.run(
    'UPDATE site_maps SET tag = NULL, proven_at = NULL, sent_at = NULL, read_at = NULL, trouble = NULL WHERE site_id = ?',
    siteId,
  );
  const i = await integrationFor(siteId, 'gsc');
  if (!i?.has_secret) return;
  const res = await (
    await askGoogle(i, google)
  )(`${GSC_API}/sites/${encodeURIComponent(mapHome(row.key))}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`Google answered ${res.status}`);
}

beforeDisconnect.push((siteId) => takeBack(siteId));

/** Has Google come for it? */
async function hasRead(row: MapRow, ask: Ask): Promise<void> {
  const res = await ask(
    `${GSC_API}/sites/${encodeURIComponent(mapHome(row.key))}/sitemaps/${encodeURIComponent(mapFile(row.key))}`,
  );
  if (!res.ok) throw new Error(`Google answered ${res.status} about the map`);
  const at = Date.parse(((await res.json()) as { lastDownloaded?: string }).lastDownloaded ?? '');
  if (Number.isFinite(at) && at !== Number(row.read_at ?? 0))
    await db.run('UPDATE site_maps SET read_at = ? WHERE site_id = ?', at, row.site_id);
}

// asking Google about each page

/** Ask about the pages whose turn it is, write the answers down, and every move from one place to another. */
export async function askAbout(
  site: Site,
  deps: Pick<MapDeps, 'google' | 'now'> & { most?: number } = {},
): Promise<{ asked: number; moves: Move[] }> {
  const now = deps.now ?? Date.now();
  const none = { asked: 0, moves: [] as Move[] };
  const row = await rowOf(site.id);
  const i = await integrationFor(site.id, 'gsc');
  const property = i?.config.property as string | null | undefined;
  if (!row?.origin || !i?.has_secret || !property) return none;
  const today = new Date(now).toISOString().slice(0, 10);
  const used = row.asked_day === today ? row.asked : 0;
  const pages = pagesOf(row);
  const turn = toAsk(pages, now, Math.min(deps.most ?? QUESTIONS_A_ROUND, QUESTIONS_A_DAY - used));
  const ask = await askGoogle(i, deps.google ?? fetch);
  if (row.sent_at !== null) await hasRead(row, ask).catch(orElse(undefined, '[map] has Google read it', site.domain));
  if (!turn.length) return none;

  const moves: Move[] = [];
  let asked = 0;
  let enough = false;
  // Five at a time, and none after Google says it is too much for today.
  for (let at = 0; at < turn.length && !enough; at += 5)
    await Promise.all(
      turn.slice(at, at + 5).map(async (p) => {
        const url = new URL(p.path, row.origin).href;
        const res = await ask(INSPECT_API, {
          method: 'POST',
          body: JSON.stringify({ inspectionUrl: url, siteUrl: property, languageCode: 'en-US' }),
        });
        asked++;
        if (res.status === 429 || refused(res.status)) return void (enough = true);
        if (!res.ok) return void console.error('[map] Google did not say', site.domain, res.status);
        const r = ((await res.json()) as { inspectionResult?: { indexStatusResult?: Inspected } }).inspectionResult
          ?.indexStatusResult;
        if (!r) return;
        const m = take(p, answerOf(url, r), now);
        if (m) moves.push(m);
      }),
    );
  // The map may have been drawn again meanwhile: only Google's words are written onto it, page by page.
  const said = new Map(turn.filter((p) => p.google?.asked === now).map((p) => [keyOf(p.path), p.google]));
  await db.tx(async () => {
    const latest = await db.get<Pick<MapRow, 'pages'>>(
      'SELECT pages FROM site_maps WHERE site_id = ? FOR UPDATE',
      site.id,
    );
    const all = pagesOf(latest!).map((p) => (said.has(keyOf(p.path)) ? { ...p, google: said.get(keyOf(p.path)) } : p));
    await db.run(
      'UPDATE site_maps SET pages = ?, asked_day = ?, asked = ? WHERE site_id = ?',
      JSON.stringify(all),
      today,
      used + asked,
      site.id,
    );
    for (const m of moves)
      await db.run(
        'INSERT INTO page_moves (site_id, path, was, stage, why, seen_before, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        site.id,
        m.path,
        m.was,
        m.now,
        m.why,
        m.from,
        m.at,
      );
  });
  if (moves.length) publish(site.id, 'grow', { type: 'map' });
  return { asked, moves };
}

// what gets a page in

const saveFacts = (siteId: string, facts: PageFacts[], now: number): Promise<void> =>
  insertRows(
    PAGE_FACTS,
    facts.map((f) => ({ site_id: siteId, at: chTime(now), ...f })),
  );

const FACTS_SQL = `SELECT path AS f_path, words, runs, links, about FROM ${PAGE_FACTS} FINAL WHERE site_id = {site:String} ORDER BY path LIMIT 3000`;

/** A page Google knows and hasn't read may just be new. After this long it was put aside. */
const PUT_ASIDE = 14 * DAY;
/**
 * Kept, or put aside? null: Google hasn't made up its mind, or something else stops the page, which is said
 * on its own.
 */
function verdictOn(p: MapPage, now: number): boolean | null {
  const g = p.google;
  if (p.is !== 'ok' || !g) return null;
  if (g.stage === 'kept') return true;
  if (g.stage === 'read' || (g.stage === 'stopped' && g.said === STOPS.double.says)) return false;
  return g.stage === 'known' && now - p.since > PUT_ASIDE ? false : null;
}

/**
 * What parts the pages Google kept from the rest, worked out from their last look and Google's last word, and
 * kept.
 */
export async function keepGate(site: Site, deps: Pick<MapDeps, 'house' | 'now'> = {}): Promise<GateView | null> {
  const now = deps.now ?? Date.now();
  const row = await rowOf(site.id);
  if (!row) return null;
  const said = new Map(pagesOf(row).map((p) => [keyOf(p.path), verdictOn(p, now)]));
  let view: GateView | null = null;
  // Nothing to read when Google hasn't said enough to compare.
  if ([...said.values()].includes(true) && [...said.values()].includes(false)) {
    const rows = await (deps.house ?? query)<{
      f_path: string;
      words: number;
      runs: number[];
      links: string[];
      about: string[];
    }>(FACTS_SQL, { site: site.id });
    const facts = rows.map(
      (r): PageFacts => ({
        path: r.f_path,
        words: Number(r.words),
        runs: r.runs.map(Number),
        links: r.links,
        about: r.about,
      }),
    );
    const judged = [...(await gently(measuring(facts)))].flatMap(([key, m]): Judged[] => {
      const kept = said.get(key) ?? null;
      // The home page is linked from everywhere and always kept: it would speak for every line drawn.
      return kept === null || key === '/' ? [] : [{ ...m, kept }];
    });
    view = gateView(gateOf(judged), judged, facts);
  }
  await db.run('UPDATE site_maps SET gate = ? WHERE site_id = ?', view && JSON.stringify(view), site.id);
  return view;
}

// what the map's address answers

const xmls = new Map<string, { at: number; xml: string }>();
const XML_KEPT = 10 * 60_000;
const KEY = /^[A-Za-z0-9_-]{12,40}$/;

/** The map itself, for whoever asks: a list of pages that open for anyone. */
export async function xmlFor(key: string, now = Date.now()): Promise<string | null> {
  if (!KEY.test(key)) return null;
  const hit = xmls.get(key);
  if (hit && now - hit.at < XML_KEPT) return hit.xml;
  const row = await db.get<MapRow & { gone: number | null }>(
    'SELECT m.*, s.deleted_at AS gone FROM site_maps m JOIN sites s ON s.id = m.site_id WHERE m.key = ?',
    key,
  );
  if (!row?.count || row.gone !== null) return null;
  const xml = mapXml(row.origin, pagesOf(row));
  if (xmls.size > 500) xmls.clear();
  xmls.set(key, { at: now, xml });
  return xml;
}

const text = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The page Google looks at to see whose map this is. A person who comes by reads what it is. */
export async function homeFor(key: string): Promise<string | null> {
  if (!KEY.test(key)) return null;
  const row = await db.get<{ tag: string | null; count: number; domain: string; gone: number | null }>(
    'SELECT m.tag, m.count, s.domain, s.deleted_at AS gone FROM site_maps m JOIN sites s ON s.id = m.site_id WHERE m.key = ?',
    key,
  );
  if (!row || row.gone !== null) return null;
  const d = text(row.domain);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>The page map of ${d}</title>${row.tag ? metaTag(text(row.tag)) : ''}<style>body{margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;background:#f4f5f4;color:#141c1a;font:17px/1.5 system-ui,sans-serif}h1{margin:0 0 6px;font-size:28px;letter-spacing:-.02em}p{margin:0;color:#5b6663}a{color:inherit}</style></head><body><main><h1>The page map of ${d}</h1><p>${row.count === 1 ? '1 page' : `${row.count.toLocaleString('en-US')} pages`}, kept up to date for search engines by <a href="https://ranktape.com/">RankTape</a>. <a href="sitemap.xml">Open the map</a></p></main></body></html>`;
}

// for the owner's screen

const TROUBLE: Record<Trouble, string> = {
  permission: 'Google wants your yes once more.',
  not_owner: 'Only an owner of the site in Search Console can do this. You are a guest there.',
  no_tag: "Google didn't answer. We try again tomorrow.",
  not_proven: "Google hasn't seen our page yet. We try again tomorrow.",
  not_sent: "Google didn't take it. We try again tomorrow.",
};

interface MapView {
  count: number;
  /** pages found and not in it, by why */
  out: number;
  url: string | null;
  at: number | null;
  /** `can`: signing in to Google is switched on here */
  google: {
    state: 'sent' | 'own_list' | 'trouble' | 'waiting' | 'no_google';
    can: boolean;
    read: number | null;
    says: string;
  };
  /** how many of its pages are where, once Google was asked about them */
  stages: Record<Stage, number> & { unasked: number };
  /** `from`: the stop it left this week, so a screen can show it arrive */
  pages: Array<{ path: string; stage: Stage | null; from: Stage | null; people: number; since: number }>;
  /** what holds pages back, the most pages first */
  held: Array<{ says: string; fix: string; stage: Stage; pages: string[]; n: number }>;
  /** pages that left Google in the last 30 days, with the release that came in between, if one did */
  left: Array<{
    path: string;
    at: number;
    from: number;
    why: string;
    fix: string;
    release: { says: string; at: number } | null;
  }>;
  joined: number;
  /** the pages worth a "Request indexing", and what came of the last ones; null until Google is connected */
  ask: AskView | null;
  /** what the pages Google kept have that the others don't; null while that isn't clear */
  gate: (GateView & { job: string }) | null;
}

/**
 * Of the pages on the map that Google was asked about, how many it has in its results. null: none was asked
 * about yet.
 */
export async function inGoogle(siteId: string): Promise<{ listed: number; of: number } | null> {
  const row = await rowOf(siteId);
  const asked = row ? mapped(pagesOf(row)).filter((p) => p.google) : [];
  return asked.length ? { listed: asked.filter((p) => p.google!.stage === 'kept').length, of: asked.length } : null;
}

export async function mapView(site: Site, now = Date.now()): Promise<MapView | null> {
  const row = await rowOf(site.id);
  if (!row || row.built_at === null || !row.origin) return null;
  const [i, moves] = await Promise.all([
    integrationFor(site.id, 'gsc'),
    db.all<{ path: string; was: string; stage: Stage; why: string; seen_before: number; at: number }>(
      'SELECT path, was, stage, why, seen_before, at FROM page_moves WHERE site_id = ? AND at > ? ORDER BY at DESC, id DESC LIMIT 2000',
      site.id,
      now - 30 * DAY,
    ),
  ]);
  const all = pagesOf(row);
  const inIt = mapped(all);
  const connected = Boolean(i?.has_secret && i.config.property);
  const own = connected && (await ownListIsWhole(site, inIt));
  const stages = { unknown: 0, known: 0, read: 0, kept: 0, stopped: 0, unasked: 0 };
  for (const p of inIt) stages[p.google?.stage ?? 'unasked']++;

  // Left and not come back: a page's newest move decides.
  const newest = new Map<string, (typeof moves)[number]>();
  for (const m of moves) if (!newest.has(m.path)) newest.set(m.path, m);
  const gone = [...newest.values()].filter((m) => m.was === 'kept').slice(0, 20);

  const fixOf = (why: string) =>
    [...Object.values(STOPS), ...Object.values(WAITS)].find((x) => x.says === why)?.fix ?? '';
  // Told once: a page that left is not in this list too.
  const told = new Set(gone.map((m) => m.path));
  const held = new Map<string, MapView['held'][number]>();
  for (const p of inIt) {
    const g = p.google;
    if (!g || g.stage === 'kept' || g.stage === 'unknown' || told.has(p.path)) continue;
    const what =
      g.stage === 'stopped' ? (Object.values(STOPS).find((s) => s.says === g.said) ?? STOPS.double) : WAITS[g.stage];
    const one = held.get(what.says) ?? { ...what, stage: g.stage, pages: [], n: 0 };
    one.n++;
    if (one.pages.length < 40) one.pages.push(p.path);
    held.set(what.says, one);
  }

  const releases = gone.length
    ? await db.all<{ message: string; at: number }>(
        'SELECT message, at FROM deploys WHERE site_id = ? AND at > ? ORDER BY at DESC LIMIT 200',
        site.id,
        now - 45 * DAY,
      )
    : [];
  const between = (from: number, at: number) => {
    // The first release after it was last seen in Google: whatever changed, changed from there on.
    const r = releases.filter((x) => Number(x.at) > from && Number(x.at) <= at).at(-1);
    return r ? { says: r.message.split('\n')[0]!.slice(0, 90), at: Number(r.at) } : null;
  };
  const gate = row.gate ? (JSON.parse(row.gate) as GateView) : null;
  const read = row.read_at === null ? null : Number(row.read_at);
  const says: Omit<MapView['google'], 'can'> = own
    ? { state: 'own_list', read: null, says: "Your own sitemap has every page. Google doesn't need ours." }
    : !connected
      ? {
          state: 'no_google',
          read: null,
          says: googleEnabled()
            ? 'Connect Google once, and they go there by themselves.'
            : "Google sign-in isn't switched on here yet.",
        }
      : row.trouble
        ? { state: 'trouble', read, says: TROUBLE[row.trouble] }
        : row.sent_at !== null
          ? {
              state: 'sent',
              read,
              says: read ? 'Google reads our map of them.' : 'Sent. Google comes for it in a day or two.',
            }
          : {
              state: 'waiting',
              read: null,
              says: i?.config.canSubmit ? 'On its way to Google.' : 'Google wants your yes once more.',
            };
  return {
    count: row.count,
    out: all.length - inIt.length,
    url: mapFile(row.key),
    at: Number(row.built_at),
    google: { ...says, can: googleEnabled() },
    stages,
    pages: inIt.slice(0, 1500).map((p) => {
      const m = newest.get(p.path);
      return {
        path: p.path,
        stage: p.google?.stage ?? null,
        from: m && m.was !== 'new' && now - Number(m.at) < 7 * DAY ? (m.was as Stage) : null,
        people: p.people,
        since: p.since,
      };
    }),
    held: [...held.values()].sort((a, b) => Number(b.stage === 'stopped') - Number(a.stage === 'stopped') || b.n - a.n),
    left: gone.map((m) => ({
      path: m.path,
      at: Number(m.at),
      from: Number(m.seen_before),
      why: m.why,
      fix: fixOf(m.why),
      release: between(Number(m.seen_before), Number(m.at)),
    })),
    ask: connected ? await askView(site, inIt, String(i!.config.property), row.origin, now) : null,
    gate: gate && { ...gate, job: gatePrompt(site.domain, gate) },
    joined: [...newest.values()].filter((m) => m.stage === 'kept' && m.was !== 'new' && now - Number(m.at) < 7 * DAY)
      .length,
  };
}

// the round

/** One website's turn: look around, hand over what changed, ask Google about a few pages. */
export async function turn(site: Site, deps: MapDeps = {}): Promise<void> {
  const r = await keepMap(site, deps);
  if (!r || r.down) return;
  const row = await rowOf(site.id);
  const now = deps.now ?? Date.now();
  // What went wrong yesterday is tried again today, not every ten minutes.
  if (!row?.trouble || now - Number(row.tried_at ?? 0) > DAY - HOUR)
    await handOver(site, deps).catch(orElse('not_sent' as const, '[map] handing it to Google', site.domain));
  await askAbout(site, deps).catch(orElse({ asked: 0, moves: [] }, '[map] asking Google', site.domain));
  await keepGate(site, deps).catch(orElse(null, '[map] what gets a page in', site.domain));
}

/**
 * The websites whose turn it is: never looked at, a page nobody had opened before in the last while, or a day
 * since the last look.
 */
const A_MINUTE = 40;
export async function keepMaps(now = Date.now(), deps: MapDeps & { tired?: () => boolean } = {}): Promise<number> {
  const due = await db.all<{ id: string }>(
    `SELECT s.id FROM sites s LEFT JOIN site_maps m ON m.site_id = s.id
     WHERE s.deleted_at IS NULL AND (m.built_at IS NULL OR m.built_at < ? OR (m.stale_at IS NOT NULL AND m.built_at < ?))
     ORDER BY m.built_at NULLS FIRST LIMIT ?`,
    now - DAY,
    now - 10 * 60_000,
    A_MINUTE,
  );
  let n = 0;
  const one = async (id: string) => {
    // Its turn is not used up: it is still the first in line when the server has room again.
    if ((deps.tired ?? busy)()) return;
    const site = getSite(id);
    if (!site || /\.(local|localhost|test|example|invalid)$/.test(site.domain)) {
      await ensure(id);
      await db.run('UPDATE site_maps SET built_at = ?, stale_at = NULL WHERE site_id = ?', now, id);
      return;
    }
    n++;
    await turn(site, { ...deps, now });
  };
  for (let at = 0; at < due.length; at += 8)
    await Promise.all(
      due
        .slice(at, at + 8)
        .map((d) => one(d.id).catch((e) => console.error('[map] a turn failed', d.id, (e as Error).message))),
    );
  return n;
}

export async function purgeMoves(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM page_moves WHERE at < ?', now - 400 * DAY);
}

export function startMaps(): () => void {
  let on = false;
  const t = setInterval(() => {
    if (on || busy()) return;
    on = true;
    void keepMaps()
      .catch((e) => console.error('[map] round failed', (e as Error).message))
      .finally(() => {
        on = false;
      });
  }, 60_000);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}
