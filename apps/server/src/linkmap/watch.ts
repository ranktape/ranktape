import {
  NEXT_FIRST,
  type DomainView,
  type FoundLink,
  type Giver,
  type KeptDomain,
  type Makers,
  type NextLink,
  type OneLink,
} from '@ranktape/shared';
import { parsePage, readMentions, type Fetcher } from '@ranktape/engine';
import { mapJob, pitchOf, type Recommend, type RecommendState } from '@ranktape/engine/traffic';
import { OPENED_PAGE } from '../analytics/counted';
import { NET_REVENUE } from '../analytics/money';
import type { Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { engineFetcher } from '../grow/fetcher';
import { rivalsOf } from '../grow/racing';
import { library, whoIs, type EarnedLink } from '../grow/traffic';
import { orElse } from '../lib/fellback';
import { localDateKey } from '../api/period';
import { publish } from '../live/live';
import { mentionsOf } from '../mentions/store';
import { defineJob, enqueue, jobOf, type Job } from '../ops/queue';
import { getSite } from '../db/app';
import { DAMPING, theBook, type Book } from './book';
import { after, factsOf, knownNames, madeOf, moved, shareOf, shares } from './domain';
import { oneLink } from './any';
import { askMap, type KeptLinkMap } from './linkmap';
import { mapName } from './open';
import { tellLinks } from './tell';

/**
 * A domain's strength, kept fresh every day. The map of the web is renewed about once a month; a link that
 * came yesterday isn't on it. We hear of new ones ourselves: somebody comes from a website the map doesn't
 * know as one of theirs, a post names their address, the owner shows us a page. Each is opened and the link
 * looked for, and only one we have seen is counted, by the same arithmetic the map uses. So the number moves
 * the day a link does, and the next map checks us.
 */

const DAY = 86_400_000;
const GIVERS = 30;
const KEEP_FOUND = 200;
/** Pages opened for one website in a day. */
const LOOKS_A_DAY = 8;
/** A link seen once is looked at again after a week. */
const AGAIN_MS = 7 * DAY;
const RIVALS = 8;
const NEXT = 24;
/**
 * Inboxes, chats, editors, short addresses and phone apps (com.linkedin.android): somebody came from there,
 * but there is no page of theirs to look at. A short address opens the owner's own page, which of course
 * links to itself.
 */
const NOT_A_PAGE =
  /^com\.|(^|\.)(t\.co|lnkd\.in|bit\.ly|buff\.ly|ow\.ly|tinyurl\.com|is\.gd|rebrand\.ly|dub\.sh|l\.facebook\.com|lm\.facebook\.com|l\.instagram\.com|l\.threads\.(net|com)|out\.reddit\.com)$|(^|\.)(mail|webmail|email|outlook|teams|slack|zoom|discord|telegram|whatsapp|messenger|notion|docs|drive|calendar|office|sharepoint|atlassian|trello|asana|linear|figma|translate|webcache|localhost|ngrok|accounts?|login|auth|sso)\.|(^|\.)(lovable\.dev|lovable\.app|bolt\.new|replit\.com|v0\.app|v0\.dev|vercel\.com|netlify\.com|webflow\.com|framer\.com|cursor\.com|claude\.ai|stripe\.com|dodopayments\.com|polar\.sh|paypal\.com|canva\.com)$|^\d+\.\d+\.\d+\.\d+$/i;

export interface Came {
  host: string;
  /** the page they came from, when their browser said it */
  path: string;
  people: number;
  money: number;
  /** a social network: only a post we know the address of can be looked at */
  social: boolean;
}

/** Websites somebody came from in 28 days, with the people and the money that came from each. */
export async function whoSent(site: Site): Promise<Came[] | null> {
  const rows = await query<{ w_host: string; w_path: string; w_people: number; w_money: number; w_site: number }>(
    `SELECT referrer_host AS w_host, topKIf(1)(referrer_path, referrer_path NOT IN ('', '/'))[1] AS w_path,
            uniqExactIf(visitor_id, ${OPENED_PAGE}) AS w_people, ${NET_REVENUE} AS w_money, max(channel = 'referral') AS w_site
     FROM ${EVENTS} WHERE site_id = {site:String} AND ts > now() - INTERVAL 28 DAY AND channel IN ('referral', 'organic_social') AND referrer_host != ''
     GROUP BY referrer_host HAVING w_people > 0 ORDER BY w_people DESC LIMIT 300`,
    { site: site.id },
  ).catch(orElse(null, '[domain] who sent people', site.domain));
  return (
    rows?.map((r) => ({
      host: r.w_host.replace(/^www\./, ''),
      path: r.w_path || '',
      people: Number(r.w_people),
      money: Math.round(Number(r.w_money) * 100) / 100,
      social: !Number(r.w_site),
    })) ?? null
  );
}

/** Is the link on this page? Null: we couldn't tell (closed to us, too slow), which is never read as "gone". */
export async function lookAt(url: string, domain: string, fetcher: Fetcher): Promise<'there' | 'gone' | null> {
  const res = await fetcher(url, { timeoutMs: 12_000, maxBytes: 1_200_000 });
  // Sent on to another website (a parked domain, a short address, the owner's own page): this isn't theirs
  // any more.
  if (mapName(hostOf(res.url || url)) !== mapName(hostOf(url))) return null;
  if (res.status === 404 || res.status === 410) return 'gone';
  if (res.status !== 200) return null;
  const f = parsePage(res.text, url, {
    status: 200,
    ms: res.ms,
    xRobots: '',
    contentType: '',
    finalUrl: res.url,
    depth: 0,
  });
  return readMentions(
    '',
    f.links.map((l) => l.href),
    [],
    domain,
    [],
  ).linksYou
    ? 'there'
    : 'gone';
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** Everything that may be a new link, one for each website, the surest address first. */
function candidates(
  came: Came[],
  posts: Array<{ url: string }>,
  yours: EarnedLink[],
  known: Map<string, FoundLink>,
  own: string,
  now: number,
): FoundLink[] {
  const out = new Map<string, FoundLink>();
  const add = (host: string, url: string | null, how: FoundLink['how'], state: FoundLink['state']) => {
    const name = mapName(host);
    if (!name.includes('.') || name === own || NOT_A_PAGE.test(host)) return;
    const had = known.get(name) ?? out.get(name);
    if (!had) return void out.set(name, { host: name, url, how, state, at: now, looked: null, place: null, share: 0 });
    // The page itself beats "somewhere on that website".
    out.set(name, {
      ...had,
      url: had.url ?? url,
      ...(had.state === 'came' && state === 'there' ? { state, how } : {}),
    });
  };
  for (const l of yours) if (l.live) add(hostOf(l.url), l.url, 'yours', 'there');
  // The post came from the platform itself, with our address in it.
  for (const p of posts) add(hostOf(p.url), p.url, 'post', 'there');
  for (const c of came)
    if (c.path || !c.social) add(c.host, c.path ? `https://${c.host}${c.path}` : null, 'visit', 'came');
  // A copy: what we kept last time is compared with today's, to tell what came and went (tell.ts).
  for (const [name, f] of known) if (!out.has(name)) out.set(name, { ...f });
  return [...out.values()];
}

/** Who makes it strong today: what the map says, and among them the links that came after it. */
function withNew(base: KeptDomain['base'], least: number, found: FoundLink[]): Makers {
  const before = (base.score - least) / DAMPING;
  const all = before + found.reduce((a, f) => a + f.share, 0);
  if (all <= 0 || all === before)
    return { from: base.from, rest: { ...base.rest, many: base.rest.many + found.length } };
  const round = (x: number) => Math.round(1000 * x) / 10;
  const counted = found.filter((f) => f.share > 0);
  return {
    from: [
      ...base.from.map((g) => ({ ...g, part: round(((g.part / 100) * before) / all) })),
      ...counted.map(
        (f): Giver => ({ host: f.host, place: f.place!, gives: 0, part: round(f.share / all), since: f.at }),
      ),
    ]
      .sort((a, b) => b.part - a.part)
      .slice(0, GIVERS),
    rest: {
      part: round(((base.rest.part / 100) * before) / all),
      many: base.rest.many + found.length - counted.length,
    },
  };
}

/** What the owner said about each place: done, not for me, my AI has it. */
type States = Record<string, { state: RecommendState }>;
const stateOf = (states: States, host: string): RecommendState => states[`map:${host}`]?.state ?? 'open';
const aside = (states: States, host: string): boolean => ['done', 'skip'].includes(stateOf(states, host));

/**
 * Who to ask for a link next: those that link to a rival and not here, in the order worth asking (domain.ts,
 * bestFirst).
 */
export function nextLinks(
  book: Book,
  d: Pick<KeptDomain, 'host' | 'base' | 'found'>,
  map: KeptLinkMap | null,
  states: States = {},
): NextLink[] {
  return nextOf(book, d, map, states).next;
}

function nextOf(
  book: Book,
  d: Pick<KeptDomain, 'host' | 'base' | 'found'>,
  map: KeptLinkMap | null,
  states: States,
): Pick<DomainView, 'next' | 'together'> {
  if (map?.own !== d.host) return { next: [], together: null };
  const there = d.found.filter((f) => f.state === 'there');
  const linking = new Set(there.map((f) => f.host));
  const more = there.map((f) => f.share);
  const next = map.places
    .filter((p) => !p.gone && !p.paid && !p.quiet && !linking.has(mapName(p.host)) && !aside(states, p.host))
    .slice(0, NEXT)
    .map((p) => ({
      share: shareOf(book, p.rank, p.gives),
      host: p.host,
      ...(p.name ? { name: p.name } : {}),
      ...(p.line ? { line: p.line } : {}),
      ...(p.page ? { page: { url: p.page.url, title: p.page.title } } : {}),
      place: p.rank,
      rivals: p.rivals.map((h) => map.names[h] ?? h),
      // The map said where each stands and how many it links to when it was read (answer.ts).
      then: after(book, d.base.score, [...more, shareOf(book, p.rank, p.gives)]),
    }));
  const first = next.slice(0, NEXT_FIRST);
  return {
    next: next.map(({ share: _, ...n }) => n),
    together:
      first.length > 1
        ? { ...after(book, d.base.score, [...more, ...first.map((n) => n.share)]), many: first.length }
        : null,
  };
}

/**
 * One website's strength, worked out again with what is known today. Null when this server has no book yet.
 * `day`: the local day its news belongs to (YYYY-MM-DD): the one just judged when the night sends it, else
 * today.
 */
export async function workDomain(
  site: Site,
  o: { now?: number; fetcher?: Fetcher; book?: Book | null; day?: string } = {},
): Promise<KeptDomain | null> {
  const now = o.now ?? Date.now();
  const book = o.book === undefined ? theBook() : o.book;
  const had = await library.read<KeptDomain | null>(site.id, 'domain', null);
  if (!book) return had;
  const fetcher = o.fetcher ?? engineFetcher;
  const own = mapName(site.domain);
  // The map stands still for a month, and so does what it said about this website and its rivals: read once,
  // not every day.
  const same = had && had.map === book.meta.map && had.host === own ? had : null;
  const [made, came, mentions, yours, rivals, map, states, who] = await Promise.all([
    same ? { facts: { ...same.base }, from: same.base.from, rest: same.base.rest } : madeOf(book, own, GIVERS),
    whoSent(site),
    mentionsOf(site.id),
    library.read<EarnedLink[]>(site.id, 'links', []),
    rivalsOf(site),
    library.read<KeptLinkMap | null>(site.id, 'linkmap', null),
    library.read<States>(site.id, 'states', {}),
    whoIs(site),
  ]);

  // links younger than the map
  const known = new Map((had?.found ?? []).map((f) => [f.host, f]));
  let found = candidates(
    came ?? [],
    mentions.filter((m) => m.strength === 'link' && !m.hidden),
    yours,
    known,
    own,
    now,
  );
  // One the map has by now is in the numbers already. Only those we haven't asked it about yet.
  const fresh = same ? found.filter((f) => !known.has(f.host)) : found;
  if (fresh.length) {
    const id = await book.find(own);
    const onMap = new Set(id === null ? [] : (await book.links(id)).kept.map((l) => l.id));
    const there = new Set<string>();
    for (const f of fresh) if (onMap.has((await book.find(f.host)) ?? -1)) there.add(f.host);
    found = found.filter((f) => !there.has(f.host));
    const worth = await shares(
      book,
      fresh.filter((f) => !there.has(f.host)).map((f) => f.host),
    );
    for (const f of fresh) {
      f.place = worth.get(f.host)?.place ?? null;
      f.share = worth.get(f.host)?.share ?? 0;
      if (worth.get(f.host)?.quiet) f.quiet = true;
    }
  }
  // The front page is worth one look when only the website is known: many links stand there.
  const due = found
    .filter((f) => f.how !== 'post' && (f.looked === null || now - f.looked > AGAIN_MS))
    .sort((a, b) => (a.looked ?? 0) - (b.looked ?? 0))
    .slice(0, LOOKS_A_DAY);
  await Promise.all(
    due.map(async (f) => {
      const url = f.url ?? `https://${f.host}/`;
      const is = await lookAt(url, site.domain, fetcher).catch(
        orElse(null, '[domain] opening a page that may link here', site.domain),
      );
      f.looked = now;
      if (is === 'there') Object.assign(f, { state: 'there', url });
      // Only a link we have seen can be gone. "Not on the front page" says nothing about the rest of the
      // website.
      else if (is === 'gone' && f.state === 'there') f.state = 'gone';
    }),
  );
  const there = found.filter((f) => f.state === 'there');
  const base: KeptDomain['base'] = {
    place: made.facts.place,
    strength: made.facts.strength,
    links: made.facts.links,
    score: made.facts.score,
    from: made.from,
    rest: made.rest,
  };
  const more = there.map((f) => f.share);
  const links = base.links + there.length;
  // A link from a website the map hasn't met is a link, and adds nothing we could count.
  const counted = more.some((s) => s > 0);
  const stands = counted ? after(book, base.score, more) : { place: base.place, strength: base.strength };
  const now_: KeptDomain['now'] = { ...stands, links, ...withNew(base, book.meta.base, there) };

  // the maps before
  const newer = had && had.map !== book.meta.map ? had : null;
  const past = newer
    ? [
        {
          map: newer.map,
          at: newer.at,
          place: newer.base.place,
          strength: newer.base.strength,
          links: newer.base.links,
        },
        ...newer.past,
      ].slice(0, 24)
    : (had?.past ?? []);
  const last = past[0];
  const move =
    last?.place && last.strength !== null && base.strength !== null
      ? moved({ place: last.place, strength: last.strength }, { strength: base.strength })
      : null;

  // every place it has had: a day is added only when it moved
  const before = had?.host === own ? (had.places ?? [{ at: had.at, place: had.now.place }]) : [];
  const places =
    before.at(-1)?.place === stands.place ? before : [...before, { at: now, place: stands.place }].slice(-400);

  // beside the rivals, and what to get next
  const beside = await Promise.all(
    rivals
      .filter((r) => mapName(r.host) !== own)
      .slice(0, RIVALS)
      .map(async (r) => {
        const f = same?.rivals.find((x) => x.host === r.host) ?? (await factsOf(book, r.host));
        return { host: r.host, name: r.name, place: f.place, strength: f.strength, links: f.links };
      }),
  );
  const sent: KeptDomain['sent'] = came ? {} : (had?.sent ?? {});
  for (const c of came ?? []) {
    const k = mapName(c.host);
    sent[k] = {
      people: (sent[k]?.people ?? 0) + c.people,
      money: Math.round(((sent[k]?.money ?? 0) + c.money) * 100) / 100,
    };
  }
  const doc: KeptDomain = {
    v: 1,
    at: now,
    host: own,
    map: book.meta.map,
    of: book.meta.sites,
    base,
    now: now_,
    // Gone ones stay a while: that they went is news. The rest by how much they bring.
    found: found
      .filter((f) => f.state !== 'gone' || now - (f.looked ?? f.at) < 60 * DAY)
      .sort((a, b) => b.at - a.at || b.share - a.share)
      .slice(0, KEEP_FOUND),
    past,
    places,
    move,
    rivals: beside,
    next: [],
    sent,
    pitch: pitchOf(who.brand, who.about, site.domain),
  };
  Object.assign(doc, nextOf(book, doc, map, states), { known: await knownNames(book) });
  await library.write(site.id, 'domain', doc);
  publish(site.id, 'grow', { type: 'domain' });
  await tellLinks(site, had, doc, o.day ?? localDateKey(new Date(now), site.timezone || 'UTC'), now).catch(
    orElse(0, '[domain] telling what came and went', site.domain),
  );
  // New rivals, or a newer map: who links to them is asked again too.
  await askMap(site, now).catch(orElse(false, '[domain] asking who links to the rivals', site.domain));
  return doc;
}

export const domainKept = (siteId: string): Promise<KeptDomain | null> =>
  library.read<KeptDomain | null>(siteId, 'domain', null);

const counts = (found: FoundLink[]) => found.filter((f) => f.state === 'there' && f.share > 0).map((f) => f.share);

/** Where it would stand without the links that came after `since`. Null where that can't be worked out. */
export function placeWithout(d: KeptDomain, since: number): number | null {
  const older = counts(d.found.filter((f) => f.at <= since));
  if (!older.length) return d.base.place;
  const book = theBook();
  return book?.meta.map === d.map ? after(book, d.base.score, older).place : null;
}

/** The place it had a week ago. Null until it has been watched for a week: the first look is no gain. */
export const weekAgo = (d: KeptDomain, now = Date.now()): number | null =>
  d.places?.filter((p) => p.at <= now - 7 * DAY).at(-1)?.place ?? null;

export async function linkFrom(
  site: Site,
  host: string,
): Promise<{ there: boolean; from: number | null; to: number | null }> {
  const d = await domainKept(site.id);
  const name = mapName(host);
  const book = theBook();
  const seen = d?.found.find((f) => f.host === name);
  if (d && seen?.state === 'there') {
    const others = counts(d.found.filter((f) => f !== seen));
    const from = !seen.share
      ? null
      : !others.length
        ? d.base.place
        : book?.meta.map === d.map
          ? after(book, d.base.score, others).place
          : null;
    return { there: true, from, to: from && d.now.place };
  }
  const none = { from: null, to: null };
  if (d?.base.from.some((g) => g.host === name)) return { there: true, ...none };
  const [own, id] = book ? await Promise.all([book.find(mapName(site.domain)), book.find(name)]) : [null, null];
  return {
    there: Boolean(book && own !== null && id !== null && (await book.links(own)).kept.some((l) => l.id === id)),
    ...none,
  };
}

/**
 * What one more link would do to this domain as it stands today: somebody offers one, or the owner wonders.
 * Null without a map.
 */
export async function oneMore(site: Site, from: string): Promise<OneLink | null> {
  const book = theBook();
  if (!book || site.domain.endsWith('.local')) return null;
  const d = await domainKept(site.id);
  return oneLink(
    book,
    mapName(site.domain),
    from,
    d?.host === mapName(site.domain) && d.map === book.meta.map ? d.found : [],
  );
}

/** A place with the job made of it: what to press, and words to start from. */
export type NextJob = NextLink & { item: Recommend };

/** What the screen shows. Missing or behind the map: worked out now, because somebody looks. */
export async function domainView(site: Site, now = Date.now()): Promise<DomainView<NextJob>> {
  const book = theBook(now);
  const [kept, map, rivals, states] = await Promise.all([
    domainKept(site.id),
    library.read<KeptLinkMap | null>(site.id, 'linkmap', null),
    rivalsOf(site),
    library.read<States>(site.id, 'states', {}),
  ]);
  const noRivals = rivals.length === 0;
  const jobs = (next: NextLink[], pitch: string): NextJob[] =>
    next.map((n) => ({ ...n, item: mapJob(n, pitch, stateOf(states, n.host)) }));
  if (!book || site.domain.endsWith('.local')) {
    // One the night crew found selling its places since then is out, as on the Links screen.
    const sells = new Set((map?.places ?? []).filter((p) => p.paid || p.gone).map((p) => p.host));
    const next = (kept?.next ?? []).filter((n) => !aside(states, n.host) && !sells.has(n.host));
    return {
      state: kept ? 'ready' : book ? 'none' : 'off',
      domain: kept,
      week: kept && weekAgo(kept, now),
      next: jobs(next, kept?.pitch ?? site.domain),
      together: next.length === kept?.next.length ? (kept?.together ?? null) : null,
      noRivals,
      looking: false,
    };
  }
  // The address was changed: what is kept is about another website.
  const doc = kept?.host === mapName(site.domain) ? kept : null;
  let looking = false;
  if (!doc || doc.map !== book.meta.map) {
    const id = `domain:${site.id}:look`;
    const last = await jobOf(id);
    if (!(last?.state === 'failed' && now - last.updatedAt < 10 * 60_000))
      await enqueue('domain', { id, siteId: site.id }, now);
  } else looking = await askMap(site, now);
  const { next, together } = doc ? nextOf(book, doc, map, states) : { next: [], together: null };
  return {
    state: doc ? 'ready' : 'working',
    domain: doc,
    week: doc && weekAgo(doc, now),
    next: jobs(next, doc?.pitch ?? site.domain),
    together,
    noRivals,
    looking,
  };
}

// Sent once a day by night/send.ts (sendDomain), and by whoever opens the screen (domainView).
defineJob('domain', {
  run: async (job: Job<{ day?: unknown }>) => {
    const site = job.siteId ? getSite(job.siteId) : null;
    const day = String(job.payload?.day ?? '');
    if (site && !site.domain.endsWith('.local')) await workDomain(site, /^\d{4}-\d{2}-\d{2}$/.test(day) ? { day } : {});
  },
  concurrency: 2,
  leaseMs: 60_000,
  maxTries: 2,
  timeoutMs: 3 * 60_000,
});
