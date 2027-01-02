import type { Period } from '../api/period';
import { db, type Site } from '../db/app';
import { GSC, GSC_AI, query } from '../db/clickhouse';
import { googleUpdates, updatesBetween, type GoogleUpdate } from '../google/updates';
import { orElse } from '../lib/fellback';
import { integrationFor } from '../revenue/integrations';
import { addDays, FINAL_READ } from './fresh';
import { AI_SINCE, daysOnGoogle, normalizePage, searchWindow } from './gsc';
import { receipt, type PartId, type Receipt, type WhyLine } from './why';

/**
 * Where the clicks went (why.ts), read from the site's own Search Console numbers, with what we can prove
 * beside each line: the release before a slip, Google's own update in those days, how often Google's AI
 * answer showed the page, and the same weeks last year. Those are said as what happened at the same time,
 * never as the cause.
 */

/** Fewer days than a week compares a Sunday with a Thursday. */
const MIN_DAYS = 7;
/**
 * Under this many clicks in the two periods together, every reason would be a guess about a handful of
 * people.
 */
const MIN_CLICKS = 20;

/**
 * Each search in both periods, for pages Google neither dropped nor took in. A search with no click changed
 * nothing.
 */
export const PAIRS_SQL = `
SELECT query AS w_query, argMax(page, clicks) AS w_page,
  sumIf(clicks, date < {from:Date}) AS c0, sumIf(clicks, date >= {from:Date}) AS c1,
  sumIf(impressions, date < {from:Date}) AS i0, sumIf(impressions, date >= {from:Date}) AS i1,
  sumIf(position * impressions, date < {from:Date}) / greatest(sumIf(impressions, date < {from:Date}), 1) AS p0,
  sumIf(position * impressions, date >= {from:Date}) / greatest(sumIf(impressions, date >= {from:Date}), 1) AS p1
FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {to:Date}
  AND ({page:String} = '' OR page = {page:String}) AND NOT has({moved:Array(String)}, page) AND ${FINAL_READ}
GROUP BY w_query HAVING sum(clicks) > 0 ORDER BY sum(clicks) DESC LIMIT 20000`;

/** All of a day's clicks: Google's own total for the site, the sum of the searches it names for one page. */
export const DAYS_SQL = `
SELECT toString(date) AS w_day, sum(clicks) AS w_clicks FROM ${GSC} FINAL
WHERE site_id = {site:String} AND date >= {prevFrom:Date} AND date <= {to:Date} AND ${FINAL_READ}
  AND if({page:String} = '', query = '' AND page = '', query != '' AND page = {page:String})
GROUP BY w_day ORDER BY w_day`;

const PLACES_SQL = `
SELECT toUInt8(least(greatest(round(position), 1), 21)) AS w_place, sum(clicks) AS w_clicks, sum(impressions) AS w_shown FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {to:Date} AND ${FINAL_READ} GROUP BY w_place`;

const MOVED_SQL = `
SELECT page AS w_page, sumIf(clicks, date < {from:Date}) AS c0, sumIf(clicks, date >= {from:Date}) AS c1 FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {to:Date} AND has({moved:Array(String)}, page) AND ${FINAL_READ}
GROUP BY w_page`;

const AI_SHOWN_SQL = `
SELECT sumIf(impressions, date < {from:Date}) AS a0, sumIf(impressions, date >= {from:Date}) AS a1 FROM ${GSC_AI} FINAL
WHERE site_id = {site:String} AND date >= {prevFrom:Date} AND date <= {to:Date} AND has({pages:Array(String)}, page)`;

export interface WhyLineSaid extends WhyLine {
  /** the reason, in a few words: "Fewer people searched" */
  says: string;
  /** what else we know about it, one sentence each */
  notes: string[];
}

export type Why =
  | { available: false; why: 'short' | 'few' | 'none' }
  | (Omit<Receipt, 'lines'> & {
      available: true;
      from: string;
      to: string;
      prevFrom: string;
      prevTo: string;
      title: string;
      /** what to do about it, or that there is nothing to do */
      then: string;
      lines: WhyLineSaid[];
      /** the job for the owner's AI; null when there is nothing to fix */
      prompt: string | null;
    });

const many = (n: number, one: string, more: string) =>
  `${Math.abs(n).toLocaleString('en-US')} ${Math.abs(n) === 1 ? one : more}`;
const SAYS: Record<PartId, [fell: string, rose: string]> = {
  demand: ['Fewer people searched', 'More people searched'],
  place: ['You slipped down', 'You climbed'],
  press: ['Same place, fewer clicks', 'Same place, more clicks'],
  left: ['Pages left Google', 'Pages left Google'],
  joined: ['New pages in Google', 'New pages in Google'],
  small: ['Small searches that come and go', 'Small searches that come and go'],
};
const BECAUSE: Record<PartId, [fell: string, rose: string]> = {
  demand: ['fewer people searched', 'more people searched'],
  place: ['you slipped down', 'you climbed'],
  press: ['fewer people press you at the same place', 'more people press you at the same place'],
  left: ['pages left Google', 'pages left Google'],
  joined: ['new pages got into Google', 'new pages got into Google'],
  small: ['small searches come and go', 'small searches come and go'],
};

/**
 * The heading: how many, and the reason when one did at least half of it. `where` follows the number, off the
 * Search page.
 */
export function titleOf(r: Receipt, where = ''): string {
  if (!r.real) return r.change === 0 ? 'As many clicks as before' : 'Your usual ups and downs';
  const n =
    many(r.change, r.change < 0 ? 'fewer click' : 'more click', r.change < 0 ? 'fewer clicks' : 'more clicks') + where;
  return r.top ? `${n}, mostly because ${BECAUSE[r.top][r.change < 0 ? 0 : 1]}` : `${n}, for more than one reason`;
}

export interface Around {
  /** clicks that came or went only because these days hold other weekdays */
  calendar: number;
  /** Google's updates rolling out in these days */
  updates: GoogleUpdate[];
  /** releases in these days, newest first */
  releases: Array<{ says: string; day: string; pages: string[] }>;
  /** times Google's AI answer showed the pages that are pressed less */
  ai: { was: number; now: number } | null;
  /** the same two periods a year before: clicks */
  lastYear: { before: number; now: number } | null;
}

const pathOf = (page: string) => page.slice(page.indexOf('/') < 0 ? page.length : page.indexOf('/')) || '/';
const dayWords = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** What was going on beside each line. Facts with their dates; which one did it is for a person to judge. */
export function notesFor(l: Pick<WhyLine, 'id' | 'clicks' | 'searches'>, a: Around): string[] {
  const out: string[] = [];
  // Fewer people because there were fewer working days (or more): said first, it is the whole reason more
  // often than not.
  if (
    l.id === 'demand' &&
    Math.sign(a.calendar) === Math.sign(l.clicks) &&
    Math.abs(a.calendar) >= Math.max(5, Math.abs(l.clicks) * 0.15)
  )
    out.push(
      `About ${Math.min(Math.abs(a.calendar), Math.abs(l.clicks)).toLocaleString('en-US')} of it is the calendar: other weekdays than before.`,
    );
  if (l.id === 'demand' && a.lastYear && a.lastYear.before >= 50) {
    const pct = Math.round((a.lastYear.now / a.lastYear.before - 1) * 100);
    if (Math.sign(pct) === Math.sign(l.clicks) && Math.abs(pct) >= 5)
      out.push(`The same weeks last year: ${pct > 0 ? '+' : '−'}${Math.abs(pct)}%.`);
  }
  if (l.id === 'place') {
    const pages = new Set(l.searches.map((s) => pathOf(s.page)));
    const release = a.releases.find((r) => r.pages.some((p) => pages.has(p)));
    if (release)
      out.push(
        `You changed ${release.pages.find((p) => pages.has(p))} on ${dayWords(release.day)}${release.says ? `: “${release.says}”` : ''}.`,
      );
    const u = a.updates[0];
    if (u)
      out.push(
        `Google's ${u.name} ran ${u.end ? `${dayWords(u.start)} to ${dayWords(u.end)}` : `from ${dayWords(u.start)}, and still is`}.`,
      );
  }
  if (l.id === 'press' && l.clicks < 0 && a.ai && a.ai.now >= a.ai.was * 1.25 && a.ai.now - a.ai.was >= 50)
    out.push(
      `Google's own answer showed these pages ${a.ai.now.toLocaleString('en-US')} times, up from ${a.ai.was.toLocaleString('en-US')}.`,
    );
  return out;
}

/** One sentence on what to do. When people searched less and the places held, that is: nothing. */
export function thenOf(r: Receipt): string {
  if (!r.real)
    return r.change === 0
      ? 'Nothing to fix.'
      : `Two such periods often differ by up to ${many(r.usual, 'click', 'clicks')} here. Nothing to fix.`;
  const at = (id: PartId) => r.lines.find((l) => l.id === id)?.clicks ?? 0;
  if (r.change > 0) return 'Keep doing it.';
  if (r.top === 'demand')
    return at('place') > r.change * 0.1 ? 'You kept your places. Nothing is broken.' : 'Win back the places below.';
  if (r.top === 'left') return 'Bring those pages back first.';
  if (r.top === 'press')
    return 'Give people a reason to press: a clearer title, a number, something the answer above you leaves out.';
  if (r.top === 'small') return 'Nothing to fix.';
  return 'Start with the biggest loss below.';
}

/** The job for the owner's AI: the searches and pages that lost the most, and what may not be touched. */
export function promptFor(domain: string, r: Receipt, lines: WhyLineSaid[]): string | null {
  if (!r.real || r.change >= 0) return null;
  const fix = lines
    .filter((l) => l.clicks < 0 && (l.id === 'place' || l.id === 'press' || l.id === 'left'))
    .sort((a, b) => a.clicks - b.clicks);
  if (!fix.length || Math.abs(fix.reduce((a, l) => a + l.clicks, 0)) < Math.abs(r.change) * 0.1) return null;
  const HOW: Partial<Record<PartId, string>> = {
    place:
      'Answer the search better and sooner on that page: its words in the title and first lines, what the pages above you cover and this one does not, and links to it from your strongest pages.',
    press:
      'Keep the page, change what people see in Google: a clearer title and description with a number or a promise the page keeps, and one thing an AI answer cannot give (a tool, a price, a picture, your own data).',
    left: 'Find why Google let them go (noindex, canonical, a 404, thin or copied words) and put that right.',
  };
  return [
    `${domain} gets ${many(r.change, 'click', 'clicks')} fewer from Google (${r.before.toLocaleString('en-US')} before, ${r.now.toLocaleString('en-US')} now). Where they went, adding up to that number:`,
    lines
      .map(
        (l) =>
          `- ${l.says}: ${l.clicks > 0 ? '+' : '−'}${Math.abs(l.clicks)}${l.notes.length ? `. ${l.notes.join(' ')}` : ''}`,
      )
      .join('\n'),
    ...fix.map((l) =>
      [
        `${l.says} (−${Math.abs(l.clicks)}). ${HOW[l.id]}`,
        ...l.searches.map(
          (s) =>
            `- “${s.query}” → ${pathOf(s.page)}: ${s.clicks[0]} → ${s.clicks[1]} clicks, place ${s.position[0]} → ${s.position[1]}`,
        ),
        ...l.pages.map((p) => `- ${pathOf(p.page)}: ${p.clicks[0]} → ${p.clicks[1]} clicks`),
      ].join('\n'),
    ),
    `Fewer people searching is not something to fix. Keep my design as it is. Work on a branch and don't deploy.`,
  ].join('\n\n');
}

/** The same two periods a year ago, from Google itself (it keeps 16 months; we read the last 90 days). */
async function yearBefore(site: Site, w: { prevFrom: string; from: string; to: string }): Promise<Around['lastYear']> {
  const i = await integrationFor(site.id, 'gsc');
  if (!i?.has_secret || i.config.demo || !i.config.property) return null;
  // 52 whole weeks, so a Monday is held against a Monday.
  const back = (d: string) => addDays(d, -364);
  const days = await daysOnGoogle(i, back(w.prevFrom), back(w.to));
  if (days.length < 14) return null;
  const sum = (l: typeof days) => l.reduce((a, d) => a + d.clicks, 0);
  return {
    before: sum(days.filter((d) => d.date < back(w.from))),
    now: sum(days.filter((d) => d.date >= back(w.from))),
  };
}

export async function whyClicks(site: Site, p: Period, opts: { page?: string } = {}): Promise<Why> {
  const w = await searchWindow(site, p);
  if (!w) return { available: false, why: 'none' };
  if (w.days < MIN_DAYS) return { available: false, why: 'short' };
  const page = opts.page
    ? normalizePage(opts.page.startsWith('http') ? opts.page : `https://${site.domain}${opts.page}`)
    : '';

  // Pages Google dropped or took in between the two periods, by its own word (getfound/map.ts). Their last
  // move decides.
  const since = Date.parse(`${w.prevFrom}T00:00:00Z`);
  const moves = await db.all<{ path: string; was: string; stage: string; at: number }>(
    "SELECT path, was, stage, at FROM page_moves WHERE site_id = ? AND at >= ? AND was <> 'new' AND (was = 'kept' OR stage = 'kept') ORDER BY at DESC, id DESC LIMIT 2000",
    site.id,
    since,
  );
  const to = new Map<string, 'left' | 'joined'>();
  for (const m of moves) {
    const key = normalizePage(`https://${site.domain}${m.path}`);
    if (!to.has(key)) to.set(key, m.stage === 'kept' ? 'joined' : 'left');
  }
  const params = { site: site.id, page, prevFrom: w.prevFrom, from: w.from, to: w.to, moved: [...to.keys()] };
  const [days, pairs, places, moved] = await Promise.all([
    query<{ w_day: string; w_clicks: number }>(DAYS_SQL, params),
    query<{ w_query: string; w_page: string; c0: number; c1: number; i0: number; i1: number; p0: number; p1: number }>(
      PAIRS_SQL,
      params,
    ),
    query<{ w_place: number; w_clicks: number; w_shown: number }>(PLACES_SQL, params),
    to.size ? query<{ w_page: string; c0: number; c1: number }>(MOVED_SQL, params) : Promise.resolve([]),
  ]);
  // The first import holds 90 days. A period it only half covers would look like a rise.
  if (!days.length || days[0]!.w_day > addDays(w.prevFrom, 3)) return { available: false, why: 'short' };
  if (days.reduce((a, d) => a + Number(d.w_clicks), 0) < MIN_CLICKS) return { available: false, why: 'few' };

  const r = receipt({
    days: days.map((d) => ({ date: d.w_day, clicks: Number(d.w_clicks) })),
    from: w.from,
    searches: pairs.map((x) => ({
      query: x.w_query,
      page: x.w_page,
      c0: Number(x.c0),
      c1: Number(x.c1),
      i0: Number(x.i0),
      i1: Number(x.i1),
      p0: Number(x.p0),
      p1: Number(x.p1),
    })),
    moved: moved
      .filter((m) => !page || m.w_page === page)
      .map((m) => ({ page: m.w_page, to: to.get(m.w_page)!, c0: Number(m.c0), c1: Number(m.c1) })),
    places: places.map((x) => ({
      position: Number(x.w_place),
      clicks: Number(x.w_clicks),
      impressions: Number(x.w_shown),
    })),
  });

  const has = (id: PartId) => r.lines.some((l) => l.id === id);
  const pressed = [...new Set(r.lines.find((l) => l.id === 'press')?.searches.map((s) => s.page) ?? [])];
  const [updates, releases, ai, lastYear] = await Promise.all([
    has('place') ? googleUpdates() : Promise.resolve([]),
    has('place')
      ? db.all<{ message: string; at: number; page: string; pages: string }>(
          'SELECT message, at, page, pages FROM deploys WHERE site_id = ? AND at >= ? AND at < ? ORDER BY at DESC LIMIT 100',
          site.id,
          since,
          Date.parse(`${addDays(w.to, 1)}T00:00:00Z`),
        )
      : Promise.resolve([]),
    pressed.length && w.prevFrom >= AI_SINCE
      ? query<{ a0: number; a1: number }>(AI_SHOWN_SQL, { ...params, pages: pressed })
      : Promise.resolve([]),
    r.real && r.top === 'demand' && !page
      ? yearBefore(site, w).catch(orElse(null, '[gsc] the same weeks last year', site.domain))
      : Promise.resolve(null),
  ]);
  const around: Around = {
    calendar: r.calendar,
    updates: updatesBetween(updates, w.prevFrom, w.to),
    releases: releases.map((d) => ({
      says: d.message.split('\n')[0]!.slice(0, 80),
      day: new Date(Number(d.at)).toISOString().slice(0, 10),
      pages: [...(JSON.parse(d.pages || '[]') as string[]), d.page].filter(Boolean),
    })),
    ai: ai[0] ? { was: Number(ai[0].a0), now: Number(ai[0].a1) } : null,
    lastYear,
  };
  const lines = r.lines.map(
    (l): WhyLineSaid => ({ ...l, says: SAYS[l.id][l.clicks < 0 ? 0 : 1], notes: notesFor(l, around) }),
  );
  return {
    ...r,
    available: true,
    from: w.from,
    to: w.to,
    prevFrom: w.prevFrom,
    prevTo: w.prevTo,
    title: titleOf(r),
    then: thenOf(r),
    lines,
    prompt: promptFor(site.domain, r, lines),
  };
}
