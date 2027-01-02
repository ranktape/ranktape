import type { Period } from '../api/period';
import type { Site } from '../db/app';
import { CLICKS, EVENTS, GSC, chTime, query } from '../db/clickhouse';
import { LATEST_READ } from '../gsc/fresh';
import { normalizePage } from '../gsc/gsc';
import { whyLeave } from '../watch/watch';
import { OPENED_PAGE } from './counted';

type IntentKind = 'price' | 'compare' | 'start' | 'help' | 'learn' | 'brand';

/** English words only, for now. Checked in this order: "clipfen pricing" is about the price, not the name. */
const INTENT_WORDS: Array<[IntentKind, RegExp]> = [
  [
    'price',
    /\b(price|prices|pricing|cost|costs|cheap|cheaper|cheapest|free|plan|plans|buy|discount|coupon|lifetime|license|licence|subscription|upgrade|checkout)\b|\$\d/,
  ],
  [
    'compare',
    /\b(vs|versus|alternative|alternatives|compare|comparison|compared|best|top \d+|top|review|reviews|competitors?|like)\b/,
  ],
  [
    'start',
    /\b(sign ?up|signup|register|log ?in|login|sign ?in|download|install|get started|start|try|trial|demo|book|join|subscribe|create (an )?account|add to|get it|launch app|open app)\b/,
  ],
  [
    'help',
    /\b(how|fix|error|errors|not working|doesn'?t work|help|docs|documentation|tutorial|setup|set up|configure|faq|support|troubleshoot|guide|api|contact)\b/,
  ],
  [
    'learn',
    /\b(what is|what's|what are|meaning|examples?|ideas|why|learn|blog|explained|definition|features?|about)\b/,
  ],
];

/**
 * The words that mean this product by name: its name, squashed ("Clip Fen" → "clipfen"), and its domain's
 * first part.
 */
export function brandWords(site: Pick<Site, 'name' | 'domain'>): string[] {
  const out = new Set<string>();
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const name = squash(site.name ?? '');
  if (name.length >= 3) out.add(name);
  const label = squash(site.domain.replace(/^www\./, '').split('.')[0] ?? '');
  if (label.length >= 3) out.add(label);
  return [...out];
}

/** What one search, or one button's words, is about. null when it says nothing we can read. */
export function intentOf(text: string, brand: string[] = []): IntentKind | null {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  for (const [kind, words] of INTENT_WORDS) if (words.test(t)) return kind;
  const squashed = t.replace(/[^a-z0-9]/g, '');
  if (brand.some((b) => squashed.includes(b))) return 'brand';
  return null;
}

export interface IntentEvidence {
  /** a search people typed, or the words on a button they pressed */
  text: string;
  from: 'search' | 'click';
  /** clicks from Google for a search, people for a button */
  n: number;
}

export interface Intent {
  kind: IntentKind;
  /** of everything we could read, the share that points here */
  share: number;
  /** 'clear' when most of it points one way and enough people stand behind it */
  sure: 'clear' | 'mixed';
  /** the two or three strongest pieces of evidence for it */
  why: IntentEvidence[];
  /** how many people (clicks and presses) the reading rests on */
  people: number;
}

/** Fewer people than this behind a reading and it's shown as "mixed", whatever the share. */
const SURE_PEOPLE = 20;

/**
 * Weighs searches and first presses into one answer. A search counts by its clicks; a button by the people
 * who pressed it.
 */
export function weighIntent(evidence: IntentEvidence[], brand: string[] = []): Intent | null {
  const by = new Map<IntentKind, { n: number; why: IntentEvidence[] }>();
  let total = 0;
  for (const e of evidence) {
    if (!(e.n > 0)) continue;
    const kind = intentOf(e.text, brand);
    if (!kind) continue;
    total += e.n;
    const k = by.get(kind) ?? { n: 0, why: [] };
    k.n += e.n;
    k.why.push(e);
    by.set(kind, k);
  }
  if (!total) return null;
  const [kind, best] = [...by.entries()].sort((a, b) => b[1].n - a[1].n)[0]!;
  const share = best.n / total;
  return {
    kind,
    share: Math.round(share * 100) / 100,
    sure: share >= 0.5 && total >= SURE_PEOPLE ? 'clear' : 'mixed',
    why: best.why.sort((a, b) => b.n - a.n).slice(0, 3),
    people: total,
  };
}

// the moment

interface MomentRow {
  /** 'page:/download' or 'event:Copied item' */
  act: string;
  /** new people who did it on their first day */
  did: number;
  /** of those, how many came back on a later day within two weeks */
  didBack: number;
}

export interface Moment {
  kind: 'page' | 'event';
  /** the page's address or the event's name */
  name: string;
  did: number;
  didBack: number;
  rest: number;
  restBack: number;
  /** how many times as often they came back as everyone else */
  times: number;
  sentence: string;
}

/** Each side needs this many people before a difference is believed. */
const MOMENT_PEOPLE = 30;
/**
 * How sure a difference must be. Up to 200 actions are tried at once, so a plain 95% bar would crown a lucky
 * one most days; z ≥ 3.5 is the Bonferroni bar for 200 tries at 5% (two-sided), so a winner by luck is rare.
 */
const MOMENT_Z = 3.5;
/** And it must matter: half as often again at least. */
const MOMENT_TIMES = 1.5;

/** Two-proportion z-score: how many standard errors apart the two rates of coming back are. */
export function zScore(a: number, an: number, b: number, bn: number): number {
  if (!an || !bn) return 0;
  const p = (a + b) / (an + bn);
  const se = Math.sqrt(p * (1 - p) * (1 / an + 1 / bn));
  return se ? (a / an - b / bn) / se : 0;
}

const times1 = (x: number) => (x >= 10 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, ''));

/** The first-day actions that people who come back did far more often, strongest first, at most three. */
export function pickMoments(rows: MomentRow[], newPeople: number, newBack: number, ignore: string[] = []): Moment[] {
  const out: Moment[] = [];
  for (const r of rows) {
    const rest = newPeople - r.did;
    const restBack = newBack - r.didBack;
    if (r.did < MOMENT_PEOPLE || rest < MOMENT_PEOPLE || r.didBack > r.did || restBack < 0) continue;
    const colon = r.act.indexOf(':');
    const kind = r.act.slice(0, colon) === 'event' ? 'event' : 'page';
    const name = r.act.slice(colon + 1);
    if (!name || ignore.includes(r.act)) continue;
    const rateDid = r.didBack / r.did;
    const rateRest = restBack / rest;
    // Nobody else came back: "infinitely more" is no sentence. Compared with a floor of one person.
    const times = rateDid / Math.max(rateRest, 1 / rest);
    if (times < MOMENT_TIMES || zScore(r.didBack, r.did, restBack, rest) < MOMENT_Z) continue;
    const what = kind === 'page' ? `open ${name}` : `do “${name}”`;
    out.push({
      kind,
      name,
      did: r.did,
      didBack: r.didBack,
      rest,
      restBack,
      times: Math.round(times * 10) / 10,
      sentence: `People who ${what} on their first day come back ${times1(times)} times as often (${Math.round(rateDid * 100)}% against ${Math.round(rateRest * 100)}%).`,
    });
  }
  return out.sort((a, b) => b.times - a.times || b.did - a.did).slice(0, 3);
}

// the paragraph

const INTENT_WORDS_SAID: Record<IntentKind, string> = {
  price: 'to check the price',
  compare: 'to compare you with others',
  start: 'to get started',
  help: 'for help',
  learn: 'to learn what it is',
  brand: 'looking for you by name',
};

const INTENT_NOUN: Record<IntentKind, string> = {
  price: 'the price',
  compare: 'comparing you with others',
  start: 'getting started',
  help: 'help',
  learn: 'learning what it is',
  brand: 'finding you by name',
};

export interface PageStory {
  path: string;
  /** people who opened the page in the dates */
  people: number;
  intent: Intent | null;
  struggle: { title: string; stat: string; statLabel: string; mind: string; fix: string; people: number } | null;
  /** one paragraph, plain words */
  story: string;
}

const quote = (e: IntentEvidence) => (e.from === 'search' ? `searches like “${e.text}”` : `presses on “${e.text}”`);

/** One paragraph a person would write after looking: who came, for what, what got in the way. */
export function writeStory(
  path: string,
  people: number,
  intent: Intent | null,
  struggle: PageStory['struggle'],
): string {
  const who = `${people.toLocaleString('en-US')} ${people === 1 ? 'person' : 'people'}`;
  const parts: string[] = [];
  if (intent && intent.sure === 'clear') {
    parts.push(
      `Most of the ${who} on ${path} came ${INTENT_WORDS_SAID[intent.kind]} (${Math.round(intent.share * 100)}% of what we can read, from ${quote(intent.why[0]!)}).`,
    );
  } else if (intent) {
    parts.push(
      `The ${who} on ${path} came for mixed reasons; the most common was ${INTENT_NOUN[intent.kind]} (${Math.round(intent.share * 100)}% of what we can read).`,
    );
  } else {
    parts.push(
      `${who.charAt(0).toUpperCase() + who.slice(1)} opened ${path}. Nothing they searched or pressed says yet what they came for.`,
    );
  }
  if (struggle)
    parts.push(
      `What got in the way: ${struggle.title.toLowerCase()} (${struggle.stat} ${struggle.statLabel}). ${struggle.mind}`,
    );
  else parts.push('Nothing stands out as getting in their way.');
  return parts.join(' ');
}

// reading it

export interface Stories {
  pages: PageStory[];
  moments: Moment[];
  /** new people in the two-week-old window the moment is read from, and how many came back */
  newPeople: number;
  newBack: number;
  note: string;
}

/** How many top pages get a story. Each costs one "why people leave" reading. */
const STORY_PAGES = 3;
const DAY = 86_400_000;

async function topPages(site: Site, p: Period): Promise<Array<{ path: string; people: number }>> {
  return query<{ path: string; people: number }>(
    `SELECT path, uniqExact(visitor_id) AS people FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND ${OPENED_PAGE}
     GROUP BY path ORDER BY uniqExact(visitor_id) DESC LIMIT {n:UInt32}`,
    { site: site.id, from: chTime(p.from), to: chTime(p.to), n: STORY_PAGES },
  );
}

async function evidenceFor(site: Site, p: Period, paths: string[]): Promise<Map<string, IntentEvidence[]>> {
  const out = new Map<string, IntentEvidence[]>(paths.map((x) => [x, []]));
  if (!paths.length) return out;
  const pages = paths.map((x) => normalizePage(`https://${site.domain}${x}`));
  const params = {
    site: site.id,
    from: chTime(p.from),
    to: chTime(p.to),
    paths,
    pages,
    fromDay: chTime(p.from).slice(0, 10),
    toDay: chTime(p.to).slice(0, 10),
  };
  const [searches, presses] = await Promise.all([
    query<{ page: string; q: string; n: number }>(
      `SELECT page, query AS q, sum(clicks) AS n FROM ${GSC} FINAL
       WHERE site_id = {site:String} AND query != '' AND page IN {pages:Array(String)} AND date >= {fromDay:Date} AND date <= {toDay:Date} AND ${LATEST_READ}
       GROUP BY page, query HAVING sum(clicks) > 0 ORDER BY sum(clicks) DESC LIMIT 300`,
      params,
    ),
    // The words on what people pressed: links and buttons only, as people saw them.
    query<{ path: string; label: string; n: number }>(
      `SELECT path, label, uniq(visitor_id) AS n FROM ${CLICKS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND path IN {paths:Array(String)}
         AND kind = 'c' AND interactive = 1 AND label != ''
       GROUP BY path, label ORDER BY uniq(visitor_id) DESC LIMIT 300`,
      params,
    ),
  ]);
  const byPage = new Map(pages.map((pg, i) => [pg, paths[i]!]));
  for (const s of searches) out.get(byPage.get(s.page) ?? '')?.push({ text: s.q, from: 'search', n: Number(s.n) });
  for (const c of presses) out.get(c.path)?.push({ text: c.label.slice(0, 80), from: 'click', n: Number(c.n) });
  return out;
}

/**
 * New people whose first day was 14 to 44 days ago (so each had two weeks to come back), what they did that
 * day, and who came back. People seen in the 30 days before are not new.
 */
async function momentRows(site: Site, now: number): Promise<{ rows: MomentRow[]; newPeople: number; newBack: number }> {
  const params = {
    site: site.id,
    tz: site.timezone || 'UTC',
    before: chTime(new Date(now - 74 * DAY)),
    from: chTime(new Date(now - 44 * DAY)),
    cut: chTime(new Date(now - 14 * DAY)),
    to: chTime(new Date(now)),
  };
  const firsts = `SELECT visitor_id, toDate(min(ts), {tz:String}) AS d0 FROM ${EVENTS}
      WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {cut:DateTime64(3, 'UTC')}
        AND visitor_id NOT IN (SELECT visitor_id FROM ${EVENTS} WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= {before:DateTime64(3, 'UTC')} AND ts < {from:DateTime64(3, 'UTC')})
      GROUP BY visitor_id`;
  const back = `SELECT e.visitor_id AS visitor_id, max(toDate(e.ts, {tz:String}) > f.d0 AND toDate(e.ts, {tz:String}) <= f.d0 + 14) AS came_back
      FROM ${EVENTS} AS e INNER JOIN (${firsts}) AS f ON e.visitor_id = f.visitor_id
      WHERE e.site_id = {site:String} AND e.${OPENED_PAGE} AND e.ts >= {from:DateTime64(3, 'UTC')} AND e.ts < {to:DateTime64(3, 'UTC')}
      GROUP BY e.visitor_id`;
  const acts = `SELECT DISTINCT e.visitor_id AS visitor_id, if(e.type = 'pageview', concat('page:', e.path), concat('event:', e.name)) AS act
      FROM ${EVENTS} AS e INNER JOIN (${firsts}) AS f ON e.visitor_id = f.visitor_id
      WHERE e.site_id = {site:String} AND e.ts >= {from:DateTime64(3, 'UTC')} AND e.ts < {cut:DateTime64(3, 'UTC')} + INTERVAL 1 DAY
        AND e.type IN ('pageview', 'event') AND toDate(e.ts, {tz:String}) = f.d0`;
  const [totals, rows] = await Promise.all([
    query<{ n: number; b: number }>(`SELECT count() AS n, sum(came_back) AS b FROM (${back})`, params),
    query<{ act: string; did: number; did_back: number }>(
      `SELECT a.act AS act, count() AS did, sum(k.came_back) AS did_back
       FROM (${acts}) AS a INNER JOIN (${back}) AS k ON a.visitor_id = k.visitor_id
       GROUP BY a.act HAVING count() >= {least:UInt32} ORDER BY count() DESC LIMIT 200`,
      { ...params, least: MOMENT_PEOPLE },
    ),
  ]);
  return {
    newPeople: Number(totals[0]?.n ?? 0),
    newBack: Number(totals[0]?.b ?? 0),
    rows: rows.map((r) => ({ act: r.act, did: Number(r.did), didBack: Number(r.did_back) })),
  };
}

export async function stories(site: Site, p: Period, now = Date.now()): Promise<Stories> {
  const brand = brandWords(site);
  const [top, moment] = await Promise.all([topPages(site, p), momentRows(site, now)]);
  const evidence = await evidenceFor(
    site,
    p,
    top.map((t) => t.path),
  );
  const pages = await Promise.all(
    top.map(async ({ path, people }) => {
      const intent = weighIntent(evidence.get(path) ?? [], brand);
      const why = await whyLeave(site, p, path, {});
      const r = why.reasons[0];
      const struggle = r
        ? { title: r.title, stat: r.stat, statLabel: r.statLabel, mind: r.mind, fix: r.fix, people: r.people }
        : null;
      return {
        path,
        people: Number(people),
        intent,
        struggle,
        story: writeStory(path, Number(people), intent, struggle),
      };
    }),
  );
  // The home page is where nearly everybody starts: "people who open / come back more" says nothing.
  const moments = pickMoments(moment.rows, moment.newPeople, moment.newBack, ['page:/']);
  return {
    pages,
    moments,
    newPeople: moment.newPeople,
    newBack: moment.newBack,
    note:
      moment.newPeople < MOMENT_PEOPLE * 2
        ? 'Too few new people two to six weeks ago to say which first-day action brings people back.'
        : moments.length
          ? 'Measured links, not proof of cause: people who were going to stay anyway may simply do more.'
          : 'No first-day action stands out yet: people who come back did the same things as everyone else.',
  };
}
