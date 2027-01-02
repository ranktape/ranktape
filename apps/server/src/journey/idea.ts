import type { Site } from '../db/app';
import { EVENTS, GSC, query } from '../db/clickhouse';
import { db } from '../db/sql';
import { OPENED_PAGE } from '../analytics/counted';
import { NEW_SALE, RENEWAL } from '../analytics/money';
import { scope, tzLiteral, windowTotals } from '../api/stats';
import { resolvePeriod } from '../api/period';
import { FINAL_READ } from '../gsc/fresh';
import { orElse } from '../lib/fellback';

/**
 * The idea check: six questions to ask before building more, each beside what this site's own numbers already say
 * about it, and one plain line on whether getting found is the problem at all (the brain says so when it isn't).
 *
 * The six questions are adapted, in our own words, from the "six forcing questions" of gstack's office hours by Garry
 * Tan (https://github.com/garrytan/gstack, office-hours/sections/phase-2a-startup-diagnostic.md), MIT License,
 * Copyright (c) 2026 Garry Tan. Every question says so on screen.
 *
 * Numbers come from the code that makes Home's numbers (windowTotals) over the same periods Home offers (30 and 90
 * days in the site's time zone), so "312 people in 30 days" here is Home's 312.
 */

export type QuestionId = 'demand' | 'today' | 'who' | 'wedge' | 'watch' | 'future';

export const QUESTIONS: Array<{ id: QuestionId; title: string; ask: string; why: string }> = [
  {
    id: 'demand',
    title: 'Would anyone be upset if it vanished?',
    ask: 'What is your best proof that someone wants this: not "found it interesting", but would be upset if it disappeared tomorrow?',
    why: 'Interest is not demand. Coming back, paying and paying again are.',
  },
  {
    id: 'today',
    title: 'What do people use today instead?',
    ask: 'What do the people you build for do right now to solve this, even badly? What does that cost them?',
    why: 'The real rival is usually a spreadsheet or a habit, not another product. If they do nothing, the pain may be small.',
  },
  {
    id: 'who',
    title: 'Who needs it most?',
    ask: 'Name one real person who needs this most. What happens to them if it stays unsolved?',
    why: '"Small businesses" is a filter, not a person. You can\'t write to a category.',
  },
  {
    id: 'wedge',
    title: 'What is the smallest thing someone would pay for this week?',
    ask: 'What is the smallest version someone would pay real money for this week, not after the whole thing is built?',
    why: 'Narrow beats wide early. One page, one feature, one email can be enough.',
  },
  {
    id: 'watch',
    title: 'Have you watched someone use it without helping?',
    ask: 'Have you watched someone use it without helping them? What did they do that surprised you?',
    why: 'Surveys and demos teach little. What people do on their own shows the real product.',
  },
  {
    id: 'future',
    title: 'In three years, more needed or less?',
    ask: 'If the world looks different in three years, does what you make become more needed or less? Why?',
    why: '"The market is growing" is not a reason. Say what changes for your people.',
  },
];

export const CREDIT = {
  words: 'Questions adapted from the office hours in gstack by Garry Tan (MIT License).',
  url: 'https://github.com/garrytan/gstack',
};

/** The longest answer kept for one question. */
export const MAX_ANSWER = 2000;

export interface Evidence {
  /** what the numbers say about this question, in one sentence; null when there is nothing to measure yet */
  said: string | null;
  /** where it comes from */
  source: string;
  /** the screen to look further */
  go: { view: string; tab?: string } | null;
}

export type Verdict = 'found' | 'product' | 'working' | 'unknown';

interface IdeaCheck {
  verdict: { kind: Verdict; said: string };
  questions: Array<(typeof QUESTIONS)[number] & { evidence: Evidence; answer: string; answeredAt: number | null }>;
  credit: typeof CREDIT;
}

export interface Facts {
  /** last 30 days, as on Home */
  people: number;
  /** of them, people who opened pages on two or more days */
  returned: number;
  /** of them, people who paid (first payments, as Home's conversions) */
  paid: number;
  /**
   * customers who paid again (renewals) in 30 days. Most first paid before them, so there can be more of
   * these than of `paid`
   */
  renewed: number;
  /** last 90 days: where people who paid first came from, most first */
  buyersFrom: Array<{ source: string; n: number }>;
  buyers: number;
  /** last 90 days: the pages most people who paid opened */
  buyerPages: Array<{ path: string; n: number }>;
  /** searches on Google that name another way of doing it ("x alternative", "x vs y"), 90 days of final days */
  insteadSearches: Array<{ query: string; impressions: number }> | null;
  /** last 7 days: visits that opened 3 or more pages */
  deepVisits: number;
  /**
   * share of visits from AI answers: the last 30 days and the 30 days that ended 90 days ago (null: no visits
   * then)
   */
  aiNow: number | null;
  aiBefore: number | null;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const people = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;

/**
 * Is getting found the problem? Pure. The lines below are rough thresholds, said with their numbers so the
 * owner can judge: fewer than 50 people in 30 days is too few to read anything else.
 */
export function verdictOf(f: Facts): IdeaCheck['verdict'] {
  if (f.people === 0)
    return { kind: 'unknown', said: 'Nobody has visited in the last 30 days, so there is nothing to read yet.' };
  if (f.people < 50) return { kind: 'found', said: `${people(f.people)} in 30 days. Too few to judge the idea yet.` };
  const back = f.returned / f.people;
  if (f.paid === 0 && f.renewed === 0 && back < 0.05) {
    return {
      kind: 'product',
      said: `${people(f.people)} came in 30 days, ${f.returned.toLocaleString('en-US')} came back on another day (${pct(back)}) and nobody paid.`,
    };
  }
  const paidWords = f.paid ? `, ${f.paid.toLocaleString('en-US')} paid` : '';
  return {
    kind: 'working',
    said: `${people(f.people)} came in 30 days, ${pct(back)} came back on another day${paidWords}.`,
  };
}

/** What the numbers say beside each question. Pure. */
export function evidenceOf(f: Facts, hasGoogle: boolean): Record<QuestionId, Evidence> {
  const top = <T>(xs: T[], k: number): T[] => xs.slice(0, k);
  return {
    demand: {
      said: f.people
        ? `In 30 days ${people(f.people)} came: ${f.returned.toLocaleString('en-US')} came back on another day and ${f.paid.toLocaleString('en-US')} bought for the first time.${f.renewed ? ` ${f.renewed.toLocaleString('en-US')} ${f.renewed === 1 ? 'customer' : 'customers'} paid again.` : ''}`
        : null,
      source: 'Home, last 30 days',
      go: { view: 'retention' },
    },
    today: {
      said:
        f.insteadSearches === null
          ? hasGoogle
            ? null
            : 'Connect Search Console to see when people search for another way to do it.'
          : f.insteadSearches.length
            ? `People search for other ways: ${f.insteadSearches
                .slice(0, 3)
                .map((s) => `"${s.query}"`)
                .join(', ')}.`
            : 'No search that brings you names another way of doing it ("… alternative", "… vs …") in 90 days.',
      source: 'Search Console, 90 days',
      go: hasGoogle ? { view: 'seo' } : { view: 'grow', tab: 'connect' },
    },
    who: {
      said: f.buyers
        ? `Your ${people(f.buyers)} who paid in 90 days first came from ${top(f.buyersFrom, 3)
            .map((b) => `${b.source} (${b.n})`)
            .join(', ')}.`
        : null,
      source: 'Payments tied to their visits, 90 days',
      go: { view: 'revenue' },
    },
    wedge: {
      said:
        f.buyers && f.buyerPages.length
          ? `Of ${people(f.buyers)} who paid, ${top(f.buyerPages, 3)
              .map((p) => `${p.n} opened ${p.path}`)
              .join(', ')}.`
          : null,
      source: 'Pages opened by people who paid, 90 days',
      go: { view: 'revenue' },
    },
    watch: {
      said: f.deepVisits
        ? `${f.deepVisits.toLocaleString('en-US')} ${f.deepVisits === 1 ? 'visit' : 'visits'} this week went past three pages.`
        : null,
      source: 'Visits in the last 7 days',
      go: { view: 'behaviour' },
    },
    future: {
      said:
        f.aiNow === null
          ? null
          : f.aiBefore === null
            ? `${pct(f.aiNow)} of visits come from AI answers now.`
            : `${pct(f.aiNow)} of visits come from AI answers now, ${pct(f.aiBefore)} three months ago.`,
      source: 'Visits from AI answers, 30 days now and three months ago',
      go: { view: 'ai' },
    },
  };
}

const NO_SOURCE = 'Direct';

export async function facts(site: Site, now = Date.now()): Promise<Facts> {
  const tz = site.timezone || 'UTC';
  const p30 = resolvePeriod('30d', tz, new Date(now));
  const p90 = resolvePeriod('90d', tz, new Date(now));
  const p7 = resolvePeriod('7d', tz, new Date(now));
  const before = {
    from: new Date(p30.from.getTime() - 90 * 86_400_000),
    to: new Date(p30.to.getTime() - 90 * 86_400_000),
  };
  const [s30, s90, s7, sBefore] = await Promise.all([
    scope(site, p30.from, p30.to),
    scope(site, p90.from, p90.to),
    scope(site, p7.from, p7.to),
    scope(site, before.from, before.to),
  ]);
  const day = `toDate(ts, ${tzLiteral(tz)})`;
  const [[home], [back], buyers, pages, [deep], [aiNow], [aiBefore], instead] = await Promise.all([
    windowTotals(site, [p30]),
    query<{ returned: number; renewed: number }>(
      `SELECT countIf(days >= 2) AS returned, countIf(again) AS renewed FROM (
         SELECT visitor_id, max(${OPENED_PAGE}) AS seen, uniqExactIf(${day}, ${OPENED_PAGE}) AS days, max(${RENEWAL}) AS again
         FROM ${EVENTS} WHERE ${s30.where} GROUP BY visitor_id) WHERE seen OR again`,
      s30.params,
    ),
    // The total counts every payer; only the list of sources is cut to the top ten.
    query<{ src: string; n: number; total: number }>(
      `SELECT src, count() AS n, sum(count()) OVER () AS total FROM (
         SELECT visitor_id, argMinIf(source, ts, ${OPENED_PAGE}) AS src, max(${NEW_SALE}) AS paid, max(${OPENED_PAGE}) AS seen
         FROM ${EVENTS} WHERE ${s90.where} GROUP BY visitor_id) WHERE paid AND seen GROUP BY src ORDER BY count() DESC LIMIT 10`,
      s90.params,
    ),
    query<{ p: string; n: number }>(
      `SELECT path AS p, uniqExact(visitor_id) AS n FROM ${EVENTS}
       WHERE ${s90.where} AND ${OPENED_PAGE} AND visitor_id IN (SELECT visitor_id FROM ${EVENTS} WHERE ${s90.where} AND ${NEW_SALE})
       GROUP BY p ORDER BY uniqExact(visitor_id) DESC LIMIT 5`,
      s90.params,
    ),
    query<{ n: number }>(
      `SELECT countIf(pv >= 3) AS n FROM (SELECT session_id, countIf(type = 'pageview') AS pv FROM ${EVENTS} WHERE ${s7.where} GROUP BY session_id)`,
      s7.params,
    ),
    query<{ ai: number; total: number }>(
      `SELECT uniqIf(session_id, ${OPENED_PAGE} AND channel = 'ai_search') AS ai, uniqIf(session_id, ${OPENED_PAGE}) AS total FROM ${EVENTS} WHERE ${s30.where}`,
      s30.params,
    ),
    query<{ ai: number; total: number }>(
      `SELECT uniqIf(session_id, ${OPENED_PAGE} AND channel = 'ai_search') AS ai, uniqIf(session_id, ${OPENED_PAGE}) AS total FROM ${EVENTS} WHERE ${sBefore.where}`,
      sBefore.params,
    ),
    insteadSearches(site, now).catch(orElse(null, '[idea] searches for other ways', site.domain)),
  ]);
  const buyersFrom = buyers.map((b) => ({ source: b.src || NO_SOURCE, n: Number(b.n) }));
  const share = (r: { ai: number; total: number } | undefined) =>
    r && Number(r.total) > 0 ? Number(r.ai) / Number(r.total) : null;
  return {
    people: home!.visitors,
    returned: Number(back?.returned ?? 0),
    paid: home!.converted,
    renewed: Number(back?.renewed ?? 0),
    buyersFrom,
    buyers: Number(buyers[0]?.total ?? 0),
    buyerPages: pages.map((r) => ({ path: r.p || '/', n: Number(r.n) })),
    insteadSearches: instead,
    deepVisits: Number(deep?.n ?? 0),
    aiNow: share(aiNow),
    aiBefore: share(aiBefore),
  };
}

/** Words in a search that name another way of doing it. */
export const INSTEAD_RE = '(?i)\\b(alternatives?|vs|versus|instead|replacements?|competitors?|similar to|like)\\b';

/** Searches that brought the site up on Google and name another way (90 days of days Google called final). */
async function insteadSearches(site: Site, now: number): Promise<Array<{ query: string; impressions: number }> | null> {
  const [has] = await query<{ n: number }>(
    `SELECT count() AS n FROM (SELECT 1 FROM ${GSC} WHERE site_id = {site:String} LIMIT 1)`,
    { site: site.id },
  );
  if (!Number(has?.n)) return null;
  const from = new Date(now - 90 * 86_400_000).toISOString().slice(0, 10);
  const rows = await query<{ q: string; imp: number }>(
    `SELECT query AS q, sum(impressions) AS imp FROM ${GSC} FINAL
     WHERE site_id = {site:String} AND query != '' AND date >= {from:Date} AND ${FINAL_READ} AND match(query, {re:String})
     GROUP BY q ORDER BY sum(impressions) DESC LIMIT 5`,
    { site: site.id, from, re: INSTEAD_RE },
  );
  return rows.map((r) => ({ query: r.q, impressions: Number(r.imp) }));
}

/** The check, from the numbers (null: they couldn't be read right now) and the owner's saved answers. */
export async function ideaCheck(site: Site, hasGoogle: boolean, f: Facts | null): Promise<IdeaCheck> {
  const answers = await db.all<{ q: string; answer: string; at: number }>(
    'SELECT q, answer, at FROM idea_answers WHERE site_id = ?',
    site.id,
  );
  const unread: Evidence = { said: null, source: '', go: null };
  const ev = f ? evidenceOf(f, hasGoogle) : null;
  const mine = new Map(answers.map((a) => [a.q, a]));
  return {
    verdict: f ? verdictOf(f) : { kind: 'unknown', said: "Can't read the numbers right now. Your answers are safe." },
    questions: QUESTIONS.map((q) => ({
      ...q,
      evidence: ev ? ev[q.id] : unread,
      answer: mine.get(q.id)?.answer ?? '',
      answeredAt: mine.has(q.id) ? Number(mine.get(q.id)!.at) : null,
    })),
    credit: CREDIT,
  };
}

/** Keep (or, with an empty answer, forget) the owner's answer to one question. */
export async function saveAnswer(siteId: string, q: QuestionId, answer: string, now = Date.now()): Promise<void> {
  const text = answer.trim().slice(0, MAX_ANSWER);
  if (!text) {
    await db.run('DELETE FROM idea_answers WHERE site_id = ? AND q = ?', siteId, q);
    return;
  }
  await db.run(
    'INSERT INTO idea_answers (site_id, q, answer, at) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, q) DO UPDATE SET answer = excluded.answer, at = excluded.at',
    siteId,
    q,
    text,
    now,
  );
}
