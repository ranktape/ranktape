import type { Site } from '../db/app';
import { forgetNameSearches, wantNames, type FinderState, type FinderStatus } from '../attribution/finder';
import { lookupsFor, saveLookup, type Lookup } from '../attribution/store';
import { isPublicDomain, siteHost, stripTags, decodeEntities } from '../attribution/posts';
import { latestTest } from '../grow/store';
import { BOT_INFO_URL, safeFetch } from '../growth/safe-fetch';
import { onItsOwn, SpendCapped } from '../spend/spend';
import { dataforseoOn, googleResults, type SerpItem } from '../suppliers/dataforseo';
import { COMMON_HITS, findName, keeps, namesFor } from './match';
import { mentionsOf, nameRows, saveRows, setOwnerNames, type Mention } from './store';

/**
 * Who says your name: every public post, repository, answer and page we can find that says the site's name,
 * each with its exact link and the sentence that says it. Nothing is shown that its own text doesn't prove
 * (match.ts).
 *
 * Free sources (Hacker News, Reddit, Bluesky, GitHub, Stack Overflow) go through the post finder's one polite
 * worker, only when someone opens the card, at most every 12 hours per site and source.
 */

const DAY = 86_400_000;
const GOOGLE_TTL = 7 * DAY;
const GOOGLE_ID = 'name:google';
/** Pages opened per Google search, to read the sentence when Google's own text doesn't show the name. */
const OPEN_PAGES = 8;
/** Google searches running at once, for the whole server. */
const GOOGLE_AT_ONCE = 2;
const UA = `RankTapeMentionFinder/1.0 (+${BOT_INFO_URL})`;

interface SiteName {
  name: string;
  /** the owner typed it (else we read it from the site) */
  owner: boolean;
  /** an everyday word: only links and names written with a capital count */
  common: boolean;
}

/** The names a site is searched by, and which of them are everyday words. */
export async function siteNames(site: Site): Promise<SiteName[]> {
  const rows = await nameRows(site.id);
  const owner = rows.filter((r) => r.owner).map((r) => r.name);
  const brand = owner.length
    ? null
    : ((await latestTest(site.id).catch((e) => (console.warn('[mentions] latest test:', (e as Error).message), null)))
        ?.report.brand?.name ?? null);
  const names = namesFor({ owner, brand, siteName: site.name, domain: siteHost(site.domain) });
  const hits = new Map(rows.map((r) => [r.name, r.hits]));
  return names.map((name) => ({ name, owner: owner.includes(name), common: (hits.get(name) ?? -1) > COMMON_HITS }));
}

/** The owner's own names (none: back to ours). Every name search starts again with them. */
export async function changeNames(siteId: string, names: string[]): Promise<void> {
  await setOwnerNames(siteId, names);
  forgetNameSearches(siteId);
}

export interface SourceState extends FinderState {
  source: string;
  found: number;
}

interface MentionsView {
  names: SiteName[];
  /** newest first, without the ones the owner hid or that only say an everyday word */
  items: Mention[];
  hidden: Mention[];
  /** said an everyday-word name in lower case: maybe not about you */
  unsure: number;
  sources: SourceState[];
  google: { status: FinderStatus | 'off'; checked_at: number; refreshing: boolean; error: string };
}

const isOwn = (url: string, host: string) => {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return h === host || h.endsWith(`.${host}`);
  } catch {
    return true;
  }
};

/**
 * What the card shows, and the searches it starts when they are stale. Never waits for the network: searches
 * report `refreshing` and the screen asks again.
 */
export async function mentionsView(site: Site, now = Date.now()): Promise<MentionsView> {
  const names = await siteNames(site);
  const host = siteHost(site.domain);
  const list = names.map((n) => n.name);
  const [states, rows, lookups] = await Promise.all([
    wantNames(site, list, now),
    mentionsOf(site.id),
    lookupsFor(site.id),
  ]);
  const google = googleState(
    site,
    list,
    lookups.find((l) => l.provider === GOOGLE_ID),
    now,
  );

  const common = new Map(names.map((n) => [n.name, n.common]));
  const items: Mention[] = [];
  const hidden: Mention[] = [];
  let unsure = 0;
  for (const m of rows) {
    if (isOwn(m.url, host)) continue;
    if (m.strength !== 'link' && !common.has(m.name)) continue;
    if (!keeps(m.strength, common.get(m.name) ?? false)) {
      unsure++;
      continue;
    }
    (m.hidden ? hidden : items).push(m);
  }
  const count = new Map<string, number>();
  for (const m of items) count.set(m.source, (count.get(m.source) ?? 0) + 1);
  const sources = Object.entries(states).map(([source, s]) => ({ source, ...s, found: count.get(source) ?? 0 }));
  return { names, items, hidden, unsure, sources, google };
}

// Google, through DataForSEO

const googleRunning = new Set<string>();

function googleState(site: Site, names: string[], l: Lookup | undefined, now: number): MentionsView['google'] {
  const base = { checked_at: l?.checked_at ?? 0, error: l?.status === 'ok' ? '' : (l?.error ?? '') };
  if (!dataforseoOn()) return { status: 'off', refreshing: false, ...base };
  if (!isPublicDomain(site.domain)) return { status: 'private', refreshing: false, ...base };
  const status: FinderStatus = !l ? 'searching' : l.status === 'ok' ? (l.found ? 'found' : 'none') : 'error';
  if (googleRunning.has(site.id)) return { status, refreshing: true, ...base };
  if (!names.length || (l && l.next_at > now) || googleRunning.size >= GOOGLE_AT_ONCE)
    return { status, refreshing: false, ...base };
  googleRunning.add(site.id);
  void onItsOwn(() => googleScan(site, names, now)).finally(() => googleRunning.delete(site.id));
  return { status, refreshing: true, ...base };
}

type Opener = (url: string) => Promise<string | null>;

/** A page's readable text, or null when it doesn't open. Short time limit and size cap, public addresses only. */
const openPage: Opener = async (url) => {
  try {
    const r = await safeFetch(url, {
      timeoutMs: 6_000,
      maxBytes: 800_000,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
    });
    if (r.status !== 200) return null;
    return decodeEntities(stripTags(r.text.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')));
  } catch (e) {
    console.warn('[mentions] could not open', new URL(url).hostname, (e as Error).message);
    return null;
  }
};

/**
 * Google's results for each name in quotes. The site's own pages are left out here, not with "-site:" in the
 * search: DataForSEO charges five times as much for an operator, and the same plain question from any
 * customer comes from the shared pool. 30 results, since a brand's own pages often fill the first ones. A
 * result counts only when Google's own text or the page itself says the name; we open at most OPEN_PAGES
 * pages per name to read the sentence.
 */
export async function googleScan(
  site: Site,
  names: string[],
  now = Date.now(),
  open: Opener = openPage,
): Promise<{ checked: number; kept: number }> {
  const host = siteHost(site.domain);
  const found: Mention[] = [];
  let checked = 0;
  let status: Lookup['status'] = 'ok';
  let error = '';
  for (const name of names) {
    let items: SerpItem[];
    try {
      // exact: a mention is kept with its own link, never its site's front page.
      items = (
        await googleResults({ keyword: `"${name}"`, location: 2840, language: 'en', depth: 30, exact: true }, site.id)
      ).value;
    } catch (e) {
      status = 'error';
      error = e instanceof SpendCapped ? e.message : `Google search failed: ${(e as Error).message}`;
      console.warn('[mentions] google', host, error);
      break;
    }
    let opened = 0;
    for (const it of items) {
      if (it.type !== 'organic' || !/^https?:\/\//.test(it.url) || isOwn(it.url, host)) continue;
      checked++;
      let said = findName(`${it.title}. ${it.description ?? ''}`, [name], host);
      if (!said && opened < OPEN_PAGES) {
        opened++;
        const text = await open(it.url);
        said = text ? findName(text, [name], host) : null;
      }
      if (!said) continue;
      found.push({
        url: it.url.slice(0, 600),
        source: 'Google',
        kind: 'page',
        name: said.strength === 'link' ? name : said.name,
        strength: said.strength,
        title: it.title.slice(0, 300),
        quote: said.quote.slice(0, 300),
        author: it.domain.replace(/^www\./, '').slice(0, 120),
        posted_at: 0,
        found_at: now,
        hidden: false,
      });
    }
  }
  try {
    if (found.length) await saveRows(site.id, found);
    const ttl = status === 'ok' ? GOOGLE_TTL : DAY;
    await saveLookup(site.id, {
      provider: GOOGLE_ID,
      checked_at: now,
      next_at: now + ttl,
      status,
      found: found.length,
      fails: status === 'ok' ? 0 : 1,
      error,
    });
  } catch (e) {
    console.error('[mentions] could not save a Google search', (e as Error).message);
  }
  return { checked, kept: found.length };
}
