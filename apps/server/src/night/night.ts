import { HOLE } from '@ranktape/shared';
import type { Fetcher } from '@ranktape/engine';
import type { Recommend } from '@ranktape/engine/traffic';
import { db, getSite, type Site } from '../db/app';
import { engineFetcher } from '../grow/fetcher';
import type { ProductProfile } from '../grow/profile';
import { rivalsOf } from '../grow/racing';
import { library, ONE_PRESS, setItem, trafficView } from '../grow/traffic';
import { gscState } from '../gsc/gsc';
import { googleEnabled } from '../lib/google';
import type { KeptLinkMap } from '../linkmap/linkmap';
import { domainKept } from '../linkmap/watch';
import { publish } from '../live/live';
import { orElse } from '../lib/fellback';
import { newNames, type NewName } from '../mentions/domains';
import { noticedIn } from '../notice/notice';
import { defineJob, type Job } from '../ops/queue';
import { lookTonight } from '../rewind/mine';
import { findPage, readPlace, type PageFound, type Rival } from './find';
import { guard, list, message, order, plainTitle, type Candidate, type Check, type Kind, type Past } from './pick';

/**
 * The night crew: while the owner sleeps, five small jobs in a row, and one thing to decide in the morning.
 * The scout gathers what is open, the analyst looks at yesterday, the maker prepares the likeliest things,
 * the guard may stop any of them, and the reporter keeps the first that passes.
 *
 * Whatever a page on the web says, the most it can do is not be chosen.
 */

export interface Offer {
  id: string;
  kind: Kind;
  title: string;
  why: string;
  how: string;
  who: Candidate['who'];
  host?: string;
  /** the exact page, when the maker found it */
  page?: { url: string; title: string };
  /** a search that finds it, when it didn't */
  href?: string;
  contact?: string;
  rivals?: string[];
  words?: string;
  /** the message still has the hole only the owner can fill */
  needsLine: boolean;
  effort?: string;
  sign?: string;
  /**
   * where a link from there would bring this domain among all websites, from where it stands; `from` null: no
   * place yet
   */
  move?: { from: number | null; to: number };
  checks: Check[];
}

interface CrewLine {
  who: 'scout' | 'analyst' | 'maker' | 'guard' | 'reporter';
  /** the number on its stop, when it has one */
  n: number | null;
  did: string;
}

export interface Night {
  /** the day it is ready for, in the site's own time zone */
  day: string;
  at: number;
  crew: CrewLine[];
  offer: Offer | null;
  stopped: Array<{ title: string; why: string }>;
  /**
   * names like the site's that somebody registered in the last two weeks; `first`: this is the morning it is
   * news
   */
  names?: Array<NewName & { first: boolean }>;
  answer: { what: 'done' | 'ai' | 'no'; at: number } | null;
}

interface Kept {
  nights: Night[];
  /** what the product does that the others don't, in the owner's words */
  line?: string;
}

const KEEP = 60;
/** Things the maker prepares in one night. The guard may stop some, so it doesn't stop at the first. */
const PREPARED = 6;
const DAY = 86_400_000;
/** New names said in one morning; Sources has them all. */
const MOST_NAMES = 5;

const read = (siteId: string) => library.read<Kept>(siteId, 'night', { nights: [] });

function candidatesOf(v: Awaited<ReturnType<typeof trafficView>>): Candidate[] {
  const nth = new Map<string, number>();
  const next = (k: string) => {
    const n = nth.get(k) ?? 0;
    nth.set(k, n + 1);
    return n;
  };
  const plan = v.plan
    .filter((p) => p.state === 'open')
    .map(
      (p): Candidate => ({
        id: `plan:${p.id}`,
        kind: 'plan',
        title: p.title,
        why: p.why,
        how: p.prompt,
        who: p.who,
        nth: next('plan'),
        effort: p.effort,
        sign: p.sign,
      }),
    );
  const world = v.recommend
    .filter((r) => r.state === 'open')
    .map(
      (r: Recommend): Candidate => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        why: r.why,
        how: r.how,
        who: 'you',
        nth: next(r.kind),
        host: r.kind === 'map' ? r.id.slice(4) : r.href ? new URL(r.href).hostname.replace(/^www\./, '') : undefined,
        href: r.href,
        rivals: r.rivals,
        draft: r.draft,
        ai: /AI answer/.test(r.why),
        ...(r.act
          ? {
              act: r.act,
              title: `${r.act} on ${r.where}`,
              why: `${r.why.replace(/\.$/, '')}, and not to you.`,
              effort: r.act.startsWith('Publish') ? 'A day, with your AI' : '20 min',
            }
          : {}),
      }),
    );
  return [...plan, ...world];
}

/** Opens what there is to open about one thing. Undefined: this kind has no page. */
async function prepare(
  c: Candidate,
  you: { domain: string; names: string[]; about: string[] },
  rivals: Rival[],
  fetcher: Fetcher,
): Promise<PageFound | null | undefined> {
  // A marketplace or a directory has a door, not an editor: there is no page to look for and nobody to write
  // to.
  if (c.act) return undefined;
  if (c.kind === 'map')
    return (
      (await findPage(
        c.host!,
        you,
        rivals.filter((r) => !c.rivals || c.rivals.includes(r.name)),
        fetcher,
      )) ?? undefined
    );
  if ((c.kind === 'list' || c.kind === 'mention') && c.href) return readPlace(c.href, you, rivals, fetcher);
  return undefined;
}

/** One night for one site. */
export async function workNight(
  site: Site,
  day: string,
  now = Date.now(),
  fetcher: Fetcher = engineFetcher,
): Promise<Night> {
  await lookTonight(site, now).catch(orElse(undefined, '[night] what the rivals had at this age', site.domain));
  const [v, rivals, kept, profile, noticed, taken, domain] = await Promise.all([
    trafficView(site),
    rivalsOf(site),
    read(site.id),
    library.read<ProductProfile | null>(site.id, 'profile', null),
    noticedIn(site.id, dayBefore(day), dayBefore(day), 1),
    newNames(site, now).catch(orElse([] as NewName[], '[night] names somebody just registered', site.domain)),
    domainKept(site.id),
  ]);
  const all = candidatesOf(v);
  const past: Past[] = kept.nights
    .filter((n) => n.day < day && n.offer)
    .map((n) => ({ day: n.day, id: n.offer!.id, kind: n.offer!.kind, answer: n.answer?.what ?? null }));
  const you = {
    domain: site.domain,
    names: [v.brand],
    about: `${v.category} ${v.about}`
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3),
  };

  let offer: Offer | null = null;
  let spare: Offer | null = null;
  let opened = 0;
  let prepared = 0;
  const stopped: Night['stopped'] = [];
  const won: string[] = [];
  const pages = new Map<string, PageFound>();
  for (const c of order(all, past, day).slice(0, PREPARED)) {
    let page: PageFound | null | undefined;
    try {
      page = await prepare(c, you, rivals, fetcher);
    } catch (e) {
      console.warn(`[night] ${site.domain}: ${c.host ?? c.id} could not be read: ${(e as Error).message}`);
      page = null;
    }
    prepared++;
    if (page) opened++;
    if (page && c.kind === 'map') pages.set(c.host!, page);
    const checks = guard(c, page);
    if (page?.linksYou) {
      // Good news the owner may not know: it goes to the links they earned, with the page as its proof.
      won.push(c.host!);
      await setItem(site, c.id, 'done', { proof: page.url, by: 'ai', fetcher });
    }
    const no = checks.find((x) => !x.ok);
    if (no) {
      stopped.push({ title: c.host ?? c.title, why: no.says });
      continue;
    }
    const words = message(c.draft, page, kept.line ?? profile?.unique[0]);
    const link = c.host ? domain?.next.find((n) => n.host === c.host) : undefined;
    const made: Offer = {
      id: c.id,
      kind: c.kind,
      title: titleOf(c, page),
      why: whyOf(c, page),
      how: c.how,
      who: c.who,
      ...(c.host ? { host: c.host } : {}),
      ...(page
        ? { page: { url: page.url, title: plainTitle(page.title) }, ...(page.contact ? { contact: page.contact } : {}) }
        : c.href
          ? { href: c.href }
          : {}),
      ...(page?.rivals.length ? { rivals: page.rivals } : c.rivals?.length ? { rivals: c.rivals } : {}),
      ...(words ? { words } : {}),
      needsLine: Boolean(words?.includes(HOLE)),
      ...(c.effort ? { effort: c.effort } : {}),
      ...(c.sign ? { sign: c.sign } : {}),
      ...(link ? { move: { from: domain!.now.place, to: link.then.place } } : {}),
      checks,
    };
    // A place whose page wasn't found is only half prepared: something whole is better, if there is one
    // tonight.
    if (c.kind === 'map' && !page && !c.act) {
      spare ??= made;
      continue;
    }
    offer = made;
    break;
  }
  offer ??= spare;
  if (pages.size) await rememberPages(site.id, pages);

  const places = all.filter((c) => c.kind !== 'plan').length;
  const steps = all.length - places;
  const night: Night = {
    day,
    at: now,
    crew: [
      {
        who: 'scout',
        n: all.length,
        did: all.length
          ? `Went through ${[places ? `${places} ${places === 1 ? 'place' : 'places'} you could be named` : '', steps ? `${steps} ${steps === 1 ? 'step' : 'steps'} of your plan` : ''].filter(Boolean).join(' and ')}.`
          : 'Found nothing open.',
      },
      { who: 'analyst', n: null, did: noticed[0]?.title ?? 'Saw nothing unusual yesterday.' },
      {
        who: 'maker',
        n: prepared,
        did: prepared
          ? `Prepared ${prepared} of them${opened ? ` and read ${opened} ${opened === 1 ? 'page' : 'pages'}` : ''}.`
          : 'Had nothing to prepare.',
      },
      {
        who: 'guard',
        n: stopped.length,
        did: stopped.length
          ? `Stopped ${stopped.length}. ${stopped[0]!.title}: ${lower(stopped[0]!.why)}`
          : 'Stopped nothing.',
      },
      {
        who: 'reporter',
        n: offer ? 1 : 0,
        did: won.length
          ? `${list(won)} ${won.length === 1 ? 'links' : 'link'} to you already. I added ${won.length === 1 ? 'it' : 'them'} to your links.`
          : offer
            ? all.length > 1
              ? `Picked this one out of ${all.length}.`
              : 'Picked this one for you.'
            : 'A quiet night: nothing worth your time.',
      },
    ],
    offer,
    stopped,
    names: taken.slice(0, MOST_NAMES).map((n) => ({
      ...n,
      first: !kept.nights.some((x) => x.day < day && x.names?.some((y) => y.domain === n.domain)),
    })),
    answer: null,
  };
  // Read again: an answer to an older night may have come in while we worked.
  const fresh = await read(site.id);
  await library.write(site.id, 'night', {
    ...fresh,
    nights: [night, ...fresh.nights.filter((n) => n.day !== day)].slice(0, KEEP),
  } satisfies Kept);
  publish(site.id, 'grow', { type: 'night' });
  return night;
}

const lower = (s: string) => (/^(It|The|Nothing|Opened|No)\b/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

function titleOf(c: Candidate, page: PageFound | null | undefined): string {
  if (!page) return c.kind === 'map' && !c.act ? `Ask ${c.host} to name you` : c.title;
  return c.kind === 'mention' ? `Ask ${c.host} for the link` : `Ask ${c.host} to add you`;
}
function whyOf(c: Candidate, page: PageFound | null | undefined): string {
  if (!page || c.kind === 'mention') return c.why;
  return `“${plainTitle(page.title)}” names ${list(page.rivals)}, and not you.${c.ai ? ' AI answers lean on it.' : ''}`;
}

/** What the maker found stays with the Map, so the Links screen opens the page itself from now on. */
async function rememberPages(siteId: string, pages: Map<string, PageFound>): Promise<void> {
  const doc = await library.read<KeptLinkMap | null>(siteId, 'linkmap', null);
  if (!doc) return;
  await library.write(siteId, 'linkmap', {
    ...doc,
    places: doc.places.map((p) => {
      const f = pages.get(p.host);
      return f ? { ...p, page: { url: f.url, title: plainTitle(f.title) }, ...(f.paid ? { paid: true } : {}) } : p;
    }),
  } satisfies KeptLinkMap);
}

// the owner's answer

export async function answerNight(
  site: Site,
  day: string,
  what: 'done' | 'ai' | 'no',
  o: { proof?: string; now?: number; fetcher?: Fetcher } = {},
): Promise<Night> {
  const kept = await read(site.id);
  const night = kept.nights.find((n) => n.day === day);
  if (!night?.offer) throw new Error('There is nothing to answer for that night.');
  await setItem(site, night.offer.id, what === 'no' ? 'skip' : what, { proof: o.proof, by: 'you', fetcher: o.fetcher });
  night.answer = { what, at: o.now ?? Date.now() };
  await library.write(site.id, 'night', kept);
  publish(site.id, 'grow', { type: 'night' });
  return night;
}

/** Kept for every message after, and put into the one that waits now. */
export async function saveLine(site: Site, line: string): Promise<void> {
  const kept = await read(site.id);
  const clean = line.replace(/\s+/g, ' ').trim().slice(0, 160);
  const offer = kept.nights[0]?.offer;
  if (offer?.needsLine) {
    offer.words = message(offer.words, null, clean);
    offer.needsLine = Boolean(offer.words?.includes(HOLE));
  }
  await library.write(site.id, 'night', { ...kept, line: clean } satisfies Kept);
}

export interface NightView {
  night: Night | null;
  /** nights answered yes in the last 30, so the owner sees it add up */
  taken: number;
}

const GOOGLE_STEP = 'plan:connect';

/**
 * The night asked for Google's numbers and they are here since, by a press or from the owner's AI: nothing is
 * left to ask.
 */
async function cameIn(siteId: string, n: Night | undefined): Promise<boolean> {
  if (n?.offer?.id !== GOOGLE_STEP || n.answer) return false;
  const google = await gscState({ id: siteId });
  return Boolean(google.connected && google.property) || (await library.read<unknown>(siteId, 'search', null)) !== null;
}

export async function nightView(site: Site): Promise<NightView> {
  const { nights } = await read(site.id);
  if (await cameIn(site.id, nights[0])) nights[0] = await answerNight(site, nights[0]!.day, 'done');
  const last = nights[0];
  // Google may have been switched on since that night: the card offers the press, so the words are the
  // press's too.
  if (last?.offer?.id === GOOGLE_STEP && googleEnabled()) Object.assign(last.offer, ONE_PRESS);
  if (last?.names?.length) {
    // "That's mine" and "Not related" are said on Sources, during the day: such a name is no news here any
    // more.
    const said = new Set(
      (await db.all<{ domain: string }>('SELECT domain FROM site_domains WHERE site_id = ?', site.id)).map(
        (r) => r.domain,
      ),
    );
    last.names = last.names.filter((n) => !said.has(n.domain));
  }
  return { night: last ?? null, taken: nights.slice(0, 30).filter((n) => n.answer && n.answer.what !== 'no').length };
}

/** Tonight's one thing, while it waits for an answer. */
export const waitingOffer = async (siteId: string): Promise<Offer | null> => {
  const n = (await read(siteId)).nights[0];
  return n && !n.answer && !(await cameIn(siteId, n)) ? n.offer : null;
};

/**
 * The same morning, for its mail: a name somebody just took, once, and the one thing while it waits for an
 * answer.
 */
export async function mailLines(siteId: string, day: string): Promise<string[]> {
  const n = (await read(siteId)).nights[0];
  if (n?.day !== day) return [];
  const first = (n.names ?? []).filter((x) => x.first).map((x) => x.domain);
  const names = first.length
    ? ['', `Somebody just registered ${list(first)}. If it wasn't you, look at it on Sources.`]
    : [];
  if (!n.offer || n.answer || (await cameIn(siteId, n))) return names;
  const { title, why, words, page, move } = n.offer;
  const far = move
    ? [
        `A link from there would ${move.from ? `move your domain from #${move.from.toLocaleString('en-US')} to about` : 'give your domain a place among all websites: about'} #${move.to.toLocaleString('en-US')}.`,
      ]
    : [];
  return [
    ...names,
    '',
    `One thing for today: ${title}${/[.!?]$/.test(title) ? '' : '.'}`,
    why,
    ...far,
    `${words && page ? 'The page is read and the message is written' : 'It is ready'}: open Grow.`,
  ];
}

// the job (sent by send.ts)

const dayBefore = (day: string) => new Date(Date.parse(day) - DAY).toISOString().slice(0, 10);

defineJob('night', {
  run: async (job: Job<{ day?: unknown }>) => {
    const site = job.siteId ? getSite(job.siteId) : null;
    const day = String(job.payload.day ?? '');
    if (site && /^\d{4}-\d{2}-\d{2}$/.test(day)) await workNight(site, day);
  },
  // A night is nearly all waiting for other people's servers (about 10 seconds), so six wait side by side.
  concurrency: 6,
  leaseMs: 60_000,
  maxTries: 2,
  timeoutMs: 6 * 60_000,
});
