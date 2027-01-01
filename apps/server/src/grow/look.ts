import { hostOf, kindOf, type PageKind } from '@ranktape/engine';
import { readAnswer, squashName } from '../aiwatch/read';
import { firstOfNext, looksLeft, roomOf } from '../spend/room';
import { count } from '../spend/usage';
import type { Site } from '../db/app';
import { tell } from '../lib/fellback';
import { theBook } from '../linkmap/book';
import { strengthsOf } from '../linkmap/domain';
import { publish } from '../live/live';
import { SpendCapped } from '../spend/spend';
import {
  chatgptNow,
  dataforseoOn,
  googlePage,
  googleResults,
  type AiTaskAnswer,
  type GooglePage,
  type SerpItem,
} from '../suppliers/dataforseo';
import {
  countedNear,
  isOwnName,
  ownOf,
  pageByTitle,
  planFor,
  sellersOf,
  typedAround,
  type Near,
  type Own,
  type Plan,
} from './lookplan';
import { lookMarket, type LookMarket } from './market';
import { getProfile } from './profile';
import { library, whoIs } from './traffic';

export const KEEP = 12;
const MOST_TEXT = 9_000;
const NOW_MS = 3 * 60_000;

export interface Seen {
  place: number;
  url: string;
  door?: string;
  strength?: number | null;
  host: string;
  title: string;
  text: string;
  who: 'you' | 'rival' | null;
  kind: PageKind;
}
export interface GoogleSide {
  at: number;
  place: number | null;
  results: Seen[];
  answer?: { text: string; sources: string[]; named: boolean } | null;
  asks?: string[];
  you?: number | null;
}
export interface AiSide {
  at: number;
  text: string;
  named: boolean;
  position: number | null;
  others: string[];
  sources: Array<{ url: string; host: string; title: string; who: 'you' | null; kind: PageKind }>;
  searches: string[] | null;
  read: number;
  readYou: string | null;
}
type Side<T> =
  | { state: 'asking'; since: number }
  | { state: 'failed'; why: string; at: number }
  | { state: 'here'; side: T };
export interface Look {
  query: string;
  at: number;
  google: Side<GoogleSide>;
  ai: Side<AiSide>;
  from?: { country: string; name: string; language: string };
  near?: Near[];
  plan?: Side<Plan>;
  sellers?: string[];
}

export type Way =
  | { do: 'make' }
  | { do: 'better'; page: string; place: number | null }
  | { do: 'lead'; page: string }
  | { do: 'be-named'; page: string }
  | { do: 'be-on'; url: string; host: string; title: string; kind: PageKind; both: boolean };

const isYou = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
const short = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

function readGoogle(
  items: SerpItem[],
  domain: string,
  rivals: string[],
  at: number,
  pages: Own['pages'] = [],
): GoogleSide {
  const plain = items.filter((i) => i.type === 'organic').slice(0, 10);
  const results = plain.map((i, n): Seen => {
    const host = hostOf(i.url) || i.domain.replace(/^www\./, '');
    const rival = rivals.some(
      (r) => r.length > 3 && host.split('.')[0]!.replace(/-/g, '') === r.toLowerCase().replace(/[^a-z0-9]+/g, ''),
    );
    const you = isYou(host, domain);
    const own = you && !i.url && host === domain ? pageByTitle(i.title, pages) : null;
    const url = i.url || (own ? `https://${domain}${own}` : '');
    return {
      place: n + 1,
      url,
      ...(!url && i.door ? { door: i.door } : {}),
      host,
      title: short(i.title, 200),
      text: short(i.description ?? '', 300),
      who: you ? 'you' : rival ? 'rival' : null,
      kind: kindOf({ url: url || `https://${host}/`, title: i.title }),
    };
  });
  return { at, place: results.find((r) => r.who === 'you')?.place ?? null, results };
}

export function readPage(
  p: GooglePage,
  who: { names: string[]; domain: string; rivals: string[] },
  at: number,
  pages: Own['pages'] = [],
): GoogleSide {
  const said = p.answer && readAnswer({ markdown: p.answer.text, sources: [], brands: [] }, who);
  return {
    ...readGoogle(p.items, who.domain, who.rivals, at, pages),
    answer: p.answer && { text: p.answer.text, sources: p.answer.sources.slice(0, 8), named: Boolean(said?.named) },
    asks: p.asks.slice(0, 6),
  };
}

export function readAi(
  a: AiTaskAnswer,
  who: { names: string[]; domain: string; rivals: string[] },
  at: number,
): AiSide {
  const said = readAnswer(a, who);
  const seen = new Set<string>();
  const sources = a.sources.flatMap((s) => {
    const host = hostOf(s.url);
    if (!host || seen.has(s.url)) return [];
    seen.add(s.url);
    return [
      {
        url: s.url,
        host,
        title: short(s.title ?? '', 160),
        who: isYou(host, who.domain) ? ('you' as const) : null,
        kind: kindOf({ url: s.url, title: s.title ?? '' }),
      },
    ];
  });
  const had = a.retrieved ?? a.sources;
  return {
    at,
    text: a.markdown.slice(0, MOST_TEXT),
    named: said.named,
    position: said.position,
    others: said.others.slice(0, 8),
    sources: sources.slice(0, 14),
    searches: a.searches ? a.searches.slice(0, 8) : null,
    read: had.length,
    readYou: had.find((s) => isYou(hostOf(s.url), who.domain))?.url ?? null,
  };
}

const OPEN: ReadonlySet<PageKind> = new Set<PageKind>(['list', 'compare', 'talk', 'video']);

function waysIn(l: Pick<Look, 'google' | 'ai' | 'plan' | 'sellers'>, domain = ''): Way[] {
  const google = l.google.state === 'here' ? l.google.side : null;
  const ai = l.ai.state === 'here' ? l.ai.side : null;
  if (!google && !ai) return [];
  const out: Way[] = [];
  const mine = google?.results.find((r) => r.who === 'you');
  const page = mine?.url || ai?.readYou || ai?.sources.find((s) => s.who === 'you')?.url || '';
  if (mine && mine.place > 1) out.push({ do: 'better', page: page || `https://${mine.host}/`, place: mine.place });
  else if (mine) out.push({ do: 'lead', page: page || `https://${mine.host}/` });
  if (ai && !ai.named && page) out.push({ do: 'be-named', page });
  const near = l.plan?.state === 'here' ? l.plan.side.page : null;
  if (google && !mine && !page)
    out.push(near && domain ? { do: 'better', page: `https://${domain}${near}`, place: null } : { do: 'make' });
  const known = new Set(l.sellers ?? []);
  const sellers = (ai?.others ?? []).map(squashName).filter((n) => n.length > 3);
  const sells = (host: string) => {
    if (known.has(host)) return true;
    const name = squashName(host.split('.').at(-2) ?? '');
    return name.length > 3 && sellers.some((n) => n.startsWith(name) || name.startsWith(n));
  };
  const inAi = new Map((ai?.sources ?? []).map((s) => [s.host, s]));
  const places = [
    ...(google?.results ?? [])
      .filter((r) => (r.url || r.door) && !r.who && OPEN.has(r.kind) && !sells(r.host))
      .map((r) => ({ url: r.url || r.door!, host: r.host, title: r.title, kind: r.kind, both: inAi.has(r.host) })),
    ...(ai?.sources ?? [])
      .filter((s) => !s.who && OPEN.has(s.kind) && !sells(s.host) && !google?.results.some((r) => r.host === s.host))
      .map((s) => ({ url: s.url, host: s.host, title: s.title, kind: s.kind, both: false })),
  ].sort((a, b) => Number(b.both) - Number(a.both));
  const hosts = new Set<string>();
  for (const p of places) {
    if (out.length >= 4) break;
    if (hosts.has(p.host)) continue;
    hosts.add(p.host);
    out.push({ do: 'be-on', ...p });
  }
  return out;
}

const cleanSearch = (raw: unknown): string =>
  String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

const read = (siteId: string) => library.read<Look[]>(siteId, 'looks', []);
const put = (site: Site, query: string, change: (l: Look) => Look): Promise<void> =>
  library
    .inTurn(site.id, async () => {
      const all = await read(site.id);
      const i = all.findIndex((l) => l.query.toLowerCase() === query.toLowerCase());
      if (i < 0) return;
      all[i] = change(all[i]!);
      await library.write(site.id, 'looks', all);
    })
    .then(() => publish(site.id, 'grow', { type: 'look', query }));

function why(site: Site, side: string, e: unknown): string {
  if (e instanceof SpendCapped) return e.message;
  tell(`[look] ${side}`, site.domain, e);
  return side === 'google'
    ? 'Google didn’t answer just now. Look again in a minute.'
    : 'ChatGPT didn’t answer just now. Look again in a minute.';
}

const LONGEST = 150_000;

export interface LooksView {
  on: boolean;
  from: Pick<LookMarket, 'country' | 'name' | 'language' | 'languageName'>;
  left: number;
  of: number;
  again: string;
  names: string[];
  looks: Array<Look & { ways: Way[] }>;
}

const late = <T>(s: Side<T>, now: number): Side<T> =>
  s.state === 'asking' && now - s.since > LONGEST
    ? { state: 'failed', at: s.since, why: 'This look was cut off. Look again.' }
    : s;

export async function looksView(site: Site, now = Date.now()): Promise<LooksView> {
  const room = await roomOf(site.team_id, now);
  const [all, left, who, m] = await Promise.all([
    read(site.id),
    looksLeft(site.team_id, room.plan, now),
    whoIs(site),
    lookMarket(site, now),
  ]);
  const looks = all.map((l) => ({
    ...l,
    google: late(l.google, now),
    ai: late(l.ai, now),
    ...(l.plan ? { plan: late(l.plan, now) } : {}),
  }));
  return {
    on: dataforseoOn(),
    from: { country: m.country, name: m.name, language: m.language, languageName: m.languageName },
    left: left,
    of: room.plan.looks,
    again: firstOfNext(now),
    names: [...new Set([...who.names, site.domain])],
    looks: looks.map((l) => ({ ...l, ways: waysIn(l, site.domain) })),
  };
}

export async function lookNow(
  site: Site,
  raw: unknown,
  opts: { wait?: boolean } = {},
  now = Date.now(),
): Promise<Look & { ways: Way[] }> {
  const query = cleanSearch(raw);
  if (query.length < 2) throw new Error('Type what a customer would search for.');
  if (!dataforseoOn()) throw new Error('Looking at Google and ChatGPT is off on this server.');
  const [room, m] = await Promise.all([roomOf(site.team_id, now), lookMarket(site, now)]);
  if ((await looksLeft(site.team_id, room.plan, now)) <= 0)
    throw new Error(
      `This month’s ${room.plan.looks.toLocaleString('en-US')} looks are used. They start again on ${firstOfNext(now)}, or set LOOKS_A_MONTH higher.`,
    );

  const asking = { state: 'asking', since: now } as const;
  let fresh: Look = {
    query,
    at: now,
    google: asking,
    ai: asking,
    from: { country: m.country, name: m.name, language: m.language },
    plan: asking,
  };
  const going = await library.inTurn(site.id, async () => {
    const all = await read(site.id);
    const had = all.find((l) => l.query.toLowerCase() === query.toLowerCase());
    const same = had?.from?.country === m.country && had.from.language === m.language;
    const going = had && [had.google, had.ai, had.plan].some((x) => x?.state === 'asking') && now - had.at < LONGEST;
    const whole = had && had.google.state === 'here' && had.ai.state === 'here' && now - had.at < NOW_MS;
    if (had && same && (going || whole)) {
      fresh = had;
      return true;
    }
    await library.write(site.id, 'looks', [fresh, ...all.filter((l) => l !== had)].slice(0, KEEP));
    return false;
  });
  if (!going) {
    if (site.team_id) count(site.team_id, 'looks', 1, new Date(now));
    const work = lookAround(site, query, m).then((came) => {
      if (site.team_id && !came) count(site.team_id, 'looks', -1, new Date(now));
    });
    if (opts.wait) await work;
    else work.catch((e) => tell('[look] saving', site.domain, e));
  }
  const l = opts.wait
    ? ((await read(site.id)).find((x) => x.query.toLowerCase() === query.toLowerCase()) ?? fresh)
    : fresh;
  return { ...l, ways: waysIn(l, site.domain) };
}

type Who = Awaited<ReturnType<typeof whoIs>>;

async function lookAround(site: Site, query: string, m: LookMarket): Promise<boolean> {
  const [who, own] = await Promise.all([whoIs(site), ownOf(site)]);
  const ownName = isOwnName(query, who.names, site.domain);
  const typed = ownName ? Promise.resolve([]) : typedAround(site, query, m.country, m.language);
  const google = googleSide(site, query, m, who, own);
  const ai = aiSide(site, query, m, who);
  const plan = planSide(site, query, m, who, own, { ownName, typed, google });
  const [g, a] = await Promise.all([google, ai, plan]);
  await g?.selling;
  return Boolean(g || a);
}

async function weighed(side: GoogleSide, domain: string): Promise<GoogleSide> {
  try {
    const book = theBook();
    if (!book) return side;
    const by = await strengthsOf(book, [domain, ...side.results.map((r) => r.host).filter(Boolean)]);
    return {
      ...side,
      you: by.get(domain) ?? null,
      results: side.results.map((r) => ({ ...r, strength: by.get(r.host) ?? null })),
    };
  } catch (e) {
    tell('[look] how strong these websites are', domain, e);
    return side;
  }
}

interface GoogleCame {
  side: GoogleSide;
  related: string[];
  selling: Promise<void>;
}
async function googleSide(site: Site, query: string, m: LookMarket, who: Who, own: Own): Promise<GoogleCame | null> {
  const ask = { keyword: query, location: m.location, language: m.language, youngerMs: NOW_MS };
  const told = { names: who.names, domain: site.domain, rivals: who.rivals };
  try {
    const got = await googlePage(ask, site.id).catch((e) => {
      if (e instanceof SpendCapped) throw e;
      tell('[look] Google’s main page', site.domain, e);
      return null;
    });
    let page: GooglePage | null = got?.value.items.length ? got.value : null;
    let at = got?.at ?? 0;
    if (!page) {
      const tab = await googleResults(ask, site.id);
      page = {
        items: tab.value,
        answer: got?.value.answer ?? null,
        asks: got?.value.asks ?? [],
        related: got?.value.related ?? [],
        repaired: false,
      };
      at = tab.at;
    }
    const side = await weighed(readPage(page, told, at, own.pages), site.domain);
    if (!side.results.length) throw new Error('Google showed no ordinary results');
    await put(site, query, (l) => ({ ...l, google: { state: 'here', side } }));
    return { side, related: page.related, selling: whoSells(site, query, side.results) };
  } catch (e) {
    const failed = { state: 'failed', at: Date.now(), why: why(site, 'google', e) } as const;
    await put(site, query, (l) => ({ ...l, google: failed }));
    return null;
  }
}

async function aiSide(site: Site, query: string, m: LookMarket, who: Who): Promise<AiSide | null> {
  let ai: Look['ai'];
  try {
    const got = await chatgptNow(
      { question: query, location: m.location, language: m.language, youngerMs: NOW_MS },
      site.id,
    );
    ai = {
      state: 'here',
      side: readAi(got.value, { names: who.names, domain: site.domain, rivals: who.rivals }, got.at),
    };
  } catch (e) {
    ai = { state: 'failed', at: Date.now(), why: why(site, 'ai', e) };
  }
  await put(site, query, (l) => ({ ...l, ai }));
  if (ai.state !== 'here') return null;
  await whoSells(site, query, ai.side.sources);
  return ai.side;
}

async function whoSells(
  site: Site,
  query: string,
  pages: Array<{ host: string; kind: PageKind; who: Seen['who'] }>,
): Promise<void> {
  try {
    const sellers = await sellersOf(
      pages.filter((p) => !p.who && (p.kind === 'list' || p.kind === 'compare')).map((p) => p.host),
    );
    if (sellers.length)
      await put(site, query, (l) => ({ ...l, sellers: [...new Set([...(l.sellers ?? []), ...sellers])] }));
  } catch (e) {
    tell('[look] who sells on page one', site.domain, e);
  }
}

async function planSide(
  site: Site,
  query: string,
  m: LookMarket,
  who: Who,
  own: Own,
  on: { ownName: boolean; typed: Promise<string[]>; google: Promise<GoogleCame | null> },
): Promise<void> {
  const none = (near: Near[]) => put(site, query, ({ plan: _, ...l }) => ({ ...l, near }));
  if (on.ownName) return none([]);
  const early = on.typed.then(async (t) => {
    const near = await countedNear(site, query, t, [...who.names, ...who.rivals]);
    if (near.length) await put(site, query, (l) => ({ ...l, near }));
  });
  const [typed, came] = await Promise.all([on.typed, on.google]);
  await early;
  const names = [
    ...who.names,
    ...who.rivals,
    ...(came?.side.results ?? [])
      .filter((r) => r.kind !== 'talk' && r.kind !== 'video')
      .map((r) => r.host.split('.')[0]!)
      .filter((n) => n.length > 3),
  ];
  const near = await countedNear(site, query, [...typed, ...(came?.related ?? [])], names);
  if (!came) return none(near);
  const made = await planFor(site, {
    query,
    own,
    brand: who.brand,
    asks: came.side.asks ?? [],
    near,
    pageOne: came.side.results.map(({ place, host, title }) => ({ place, host, title: title.slice(0, 22) })),
    aiNames: [],
    place: m.name,
  });
  await put(site, query, (l) => ({ ...l, near: made.near, plan: { state: 'here', side: made.plan } }));
}

export async function ideasFor(site: Site): Promise<string[]> {
  const [who, looks, tracked, spots, profile] = await Promise.all([
    whoIs(site),
    read(site.id),
    library.read<Array<{ keyword: string }>>(site.id, 'tracked', []),
    library.read<{ spots?: { near?: Array<{ search: string }>; open?: Array<{ search: string }> } | null } | null>(
      site.id,
      'spots',
      null,
    ),
    getProfile(site.id),
  ]);
  const had = new Set(looks.map((l) => l.query.toLowerCase()));
  const open = [...(spots?.spots?.near ?? []), ...(spots?.spots?.open ?? [])].map((s) => s.search);
  const all = [
    who.brand,
    ...open.slice(0, 3),
    ...tracked.map((t) => t.keyword).slice(0, 3),
    ...(profile?.areas ?? []).flatMap((a) => a.searches.slice(0, 1)),
  ];
  return [
    ...new Map(
      all
        .map(cleanSearch)
        .filter((q) => q.length > 1)
        .map((q) => [q.toLowerCase(), q]),
    ).values(),
  ]
    .filter((q) => !had.has(q.toLowerCase()))
    .slice(0, 5);
}
