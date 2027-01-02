import type { Site } from '../db/app';
import { BOT_HITS, chTime, query } from '../db/clickhouse';
import { captureState } from '../ingest/bots';

/**
 * The Seen-It Clock: for each release and the pages it changed, has each AI search engine read the page again
 * since it went live, and when? Read from the verified crawler log (bot_hits): a read counts when it is from
 * the engine's search crawler or from its fetcher opening the page live for someone's question, its address
 * is not a known fake (verified != 2), and the page answered (status below 300, 304, or not known).
 *
 * "Not yet" is normal. AI search crawlers re-read pages slowly: half of pages are re-read within 13 days by
 * Googlebot, 28 days by OpenAI's search crawler and after more than 90 days by Perplexity's. Claude's search
 * crawler has no published figure there, so none is said. A read proves the engine fetched the page, not that
 * its index or its answers changed.
 */

export type EngineId = 'chatgpt' | 'claude' | 'perplexity' | 'google';

export interface Engine {
  id: EngineId;
  name: string;
  org: string;
  /** the bots whose reads count: the search crawler, then the live fetcher */
  bots: string[];
  half: { days: number; over?: boolean } | null;
  ai: boolean;
}

export const ENGINES: Engine[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    org: 'OpenAI',
    bots: ['OAI-SearchBot', 'ChatGPT-User'],
    half: { days: 28 },
    ai: true,
  },
  { id: 'claude', name: 'Claude', org: 'Anthropic', bots: ['Claude-SearchBot', 'Claude-User'], half: null, ai: true },
  {
    id: 'perplexity',
    name: 'Perplexity',
    org: 'Perplexity',
    bots: ['PerplexityBot', 'Perplexity-User'],
    half: { days: 90, over: true },
    ai: true,
  },
  { id: 'google', name: 'Google', org: 'Google', bots: ['Googlebot'], half: { days: 13 }, ai: false },
];
const ENGINE_OF = new Map(ENGINES.flatMap((e) => e.bots.map((b) => [b, e] as const)));
const LIVE_BOTS = new Set(['ChatGPT-User', 'Claude-User', 'Perplexity-User']);

export type SeenState = 'seen' | 'not_yet' | 'unknown';

export interface Mark {
  engine: EngineId;
  name: string;
  org: string;
  /**
   * seen: read since the release · not_yet: not read since, and RankTape sees this engine's reads · unknown:
   * it doesn't
   */
  state: SeenState;
  /** the first read since the release */
  at: number | null;
  /** whole days from the release to that read (0: within a day) */
  days_after: number | null;
  /** crawler: its search crawler re-read it · live: it opened the page for someone's question */
  by: 'crawler' | 'live' | null;
  /** reads since the release */
  reads: number;
  /** the last read before the release, if any in the 90 days before it */
  last_before: number | null;
  /** the words for this mark: "Seen 2 days after", "Not yet", "Can't see" */
  label: string;
  /** days by which its search crawler re-reads half of pages (over: more than that), from the study above */
  usual: { days: number; over: boolean } | null;
}

export interface PageSeen {
  page: string;
  /** when the release that changed it went live */
  since: number;
  marks: Mark[];
  /** one plain sentence about the page */
  say: string;
}

/** A page a release changed, and when that release went live. */
export interface Pair {
  page: string;
  since: number;
}

export interface ReadRow {
  p: string;
  s: number | string;
  bot: string;
  first_at: number | string;
  reads: number | string;
  last_before: number | string;
}

const DAY = 86_400_000;
const LOOK_BACK_MS = 90 * DAY;
/**
 * An engine counts as visible when it read any page of the site in this long, or the site's server reports
 * reads.
 */
const VISIBLE_MS = 30 * DAY;
const EDGE_FRESH_MS = 14 * DAY;

const label = (m: Pick<Mark, 'state' | 'days_after'>) =>
  m.state === 'unknown'
    ? "Can't see"
    : m.state === 'not_yet'
      ? 'Not yet'
      : m.days_after === 0
        ? 'Seen within a day'
        : `Seen ${m.days_after} ${m.days_after === 1 ? 'day' : 'days'} after`;

/**
 * Each engine's mark for one page, from the rows of the read query and which engines RankTape can see on the
 * site.
 */
export function marksFor(pair: Pair, rows: ReadRow[], visible: Set<EngineId>): Mark[] {
  return ENGINES.map((e) => {
    let first = 0;
    let firstBot = '';
    let reads = 0;
    let lastBefore = 0;
    for (const r of rows) {
      if (r.p !== pair.page || Number(r.s) !== pair.since || ENGINE_OF.get(r.bot) !== e) continue;
      const f = Number(r.first_at);
      if (f > 0 && (!first || f < first)) {
        first = f;
        firstBot = r.bot;
      }
      reads += Number(r.reads);
      lastBefore = Math.max(lastBefore, Number(r.last_before));
    }
    const state: SeenState = first ? 'seen' : visible.has(e.id) || lastBefore ? 'not_yet' : 'unknown';
    const days_after = first ? Math.floor((first - pair.since) / DAY) : null;
    return {
      engine: e.id,
      name: e.name,
      org: e.org,
      state,
      at: first || null,
      days_after,
      by: first ? (LIVE_BOTS.has(firstBot) ? 'live' : 'crawler') : null,
      reads,
      last_before: lastBefore || null,
      label: label({ state, days_after }),
      usual: e.half ? { days: e.half.days, over: Boolean(e.half.over) } : null,
    };
  });
}

const list = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const halfWords = (e: Engine) =>
  e.half!.over
    ? `${e.name} takes more than ${e.half!.days} days to re-read half of pages`
    : `${e.name} re-reads half of pages within ${e.half!.days} days`;

/**
 * The page's sentence. Engines that haven't read it come first, with why that is normal, or, once it has been
 * longer than the time in which an engine re-reads half of pages, what to check. If every engine RankTape can
 * see has read it, it says so. Engines it can't see are said once for the whole release (blindSentence), not
 * on every page.
 */
export function seenSentence(page: string, since: number, marks: Mark[], now = Date.now()): string {
  const of = (s: SeenState) => marks.filter((m) => m.state === s);
  const waiting = of('not_yet');
  const seen = of('seen');
  const parts: string[] = [];
  if (waiting.length) {
    const one = waiting.length === 1;
    const ai = waiting.filter((m) => m.engine !== 'google').length;
    const reflect = !ai
      ? 'search'
      : one
        ? 'its answers'
        : ai === waiting.length
          ? 'their answers'
          : 'their answers and results';
    parts.push(
      `${list(waiting.map((m) => m.name))} ${one ? "hasn't" : "haven't"} read the new ${page} yet, so ${reflect} can't reflect it.`,
    );
    const elapsed = Math.floor((now - since) / DAY);
    const timed = waiting.map((m) => ENGINES.find((e) => e.id === m.engine)!).filter((e) => e.half);
    const late = timed.filter((e) => !e.half!.over && elapsed > e.half!.days);
    if (late.length)
      parts.push(
        `It's been ${elapsed} days, longer than ${list(late.map((e) => `the ${e.half!.days} in which ${e.name} re-reads half of pages`))}: check that robots.txt lets ${late.length === 1 ? 'it' : 'them'} in.`,
      );
    else
      parts.push(
        timed.length
          ? `That's normal: ${list(timed.map(halfWords))}.`
          : "That's normal: AI search crawlers re-read pages slowly.",
      );
  } else if (seen.length) {
    parts.push(`${list(seen.map((m) => m.name))} ${seen.length === 1 ? 'has' : 'have'} read the new ${page}.`);
  }
  return parts.join(' ');
}

/**
 * The engines RankTape can't see reading this site, said once for a release, with what lets it see them (''
 * if none).
 */
export function blindSentence(pages: Array<{ marks: Mark[] }>): string {
  const blind = ENGINES.filter((e) =>
    pages.some((p) => p.marks.some((m) => m.engine === e.id && m.state === 'unknown')),
  );
  return blind.length
    ? `RankTape can't see ${list(blind.map((e) => e.name))} reading this site yet: turn on AI reads from your server (AI, AI crawls).`
    : '';
}

/**
 * The first read of each page by each engine since the release that changed it, and the last one before. One
 * read of the crawler log for all of a site's recent releases: only the bots above, only the pages asked
 * about, from 90 days before the oldest release. Each read is paired with every (page, release) it could
 * belong to (ARRAY JOIN of the pairs asked about), so a page changed twice gets the first read after each
 * release.
 */
export async function readsSince(
  site: Site,
  pairs: Pair[],
  now = Date.now(),
): Promise<{ rows: ReadRow[]; visible: Set<EngineId> }> {
  const bots = [...ENGINE_OF.keys()];
  const capture = await captureState(site.id).catch(
    (e) => (console.error('[seen] capture state', site.domain, (e as Error).message), {} as { edgeAt?: number }),
  );
  const edge = Boolean(capture.edgeAt && now - capture.edgeAt < EDGE_FRESH_MS);
  const [rows, recent] = await Promise.all([
    pairs.length
      ? query<ReadRow>(
          `SELECT p, s, bot,
                  minIf(toUnixTimestamp64Milli(ts), toUnixTimestamp64Milli(ts) >= s) AS first_at,
                  countIf(toUnixTimestamp64Milli(ts) >= s) AS reads,
                  maxIf(toUnixTimestamp64Milli(ts), toUnixTimestamp64Milli(ts) < s) AS last_before
           FROM (SELECT ts, bot, path FROM ${BOT_HITS}
                 WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND bot IN {bots:Array(String)}
                   AND path IN {paths:Array(String)} AND verified != 2 AND (status < 300 OR status = 304))
           ARRAY JOIN {pagesOf:Array(String)} AS p, {sinceOf:Array(Int64)} AS s
           WHERE path = p
           GROUP BY p, s, bot`,
          {
            site: site.id,
            from: chTime(Math.min(...pairs.map((x) => x.since)) - LOOK_BACK_MS),
            bots,
            paths: [...new Set(pairs.map((x) => x.page))],
            pagesOf: pairs.map((x) => x.page),
            sinceOf: pairs.map((x) => x.since),
          },
        )
      : Promise.resolve([] as ReadRow[]),
    query<{ bot: string; n: number | string }>(
      `SELECT bot, count() AS n FROM ${BOT_HITS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND bot IN {bots:Array(String)} AND verified != 2
       GROUP BY bot`,
      { site: site.id, from: chTime(now - VISIBLE_MS), bots },
    ),
  ]);
  const visible = new Set<EngineId>();
  for (const e of ENGINES)
    if (edge || recent.some((r) => Number(r.n) > 0 && ENGINE_OF.get(r.bot) === e)) visible.add(e.id);
  return { rows, visible };
}

/** Each pair's page with its four marks and its sentence. */
export function pagesSeen(pairs: Pair[], rows: ReadRow[], visible: Set<EngineId>, now = Date.now()): PageSeen[] {
  return pairs.map((pair) => {
    const marks = marksFor(pair, rows, visible);
    return { page: pair.page, since: pair.since, marks, say: seenSentence(pair.page, pair.since, marks, now) };
  });
}
