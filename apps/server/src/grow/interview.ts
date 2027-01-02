import { nobodySays, pathOf } from '@ranktape/engine';
import { Hono } from 'hono';
import { z } from 'zod';
import { behavior } from '../api/stats';
import { resolvePeriod } from '../api/period';
import { watchedAnswers } from '../aiwatch/answers';
import { unanswered } from '../aiwatch/unanswered';
import { brandWords } from '../analytics/stories';
import { siteAccess, type AppEnv } from '../auth/middleware';
import type { Site } from '../db/app';
import { orElse } from '../lib/fellback';
import { HttpError } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { getProfile } from './profile';
import { library, makeBrief, searchFor } from './traffic';
import { keyWords, touches } from './words';

/**
 * The interview. An AI told to write a page knows what every page already says, and Google counts a page that
 * only sums others up as nothing new (g-ai-only-you). What the owner says is kept in their own words. A brief
 * brings it back, and the writing check says which of it a draft leaves out.
 */

/** One thing the owner told their AI. */
export interface Told {
  id: string;
  ask: string;
  answer: string;
  /** the search or subject it was about, as it was asked */
  about: string | null;
  page: string | null;
  at: number;
  /** the AI or person who wrote it down */
  by: string;
}

export interface Ask {
  /** the same question has the same id, so one that was answered isn't asked again */
  id: string;
  ask: string;
  /** the number it stands on, or why it is always worth asking */
  why: string;
  page?: string;
}

/** What the website knows that a question can stand on. */
export interface Known {
  /** what the site sells, in a few words */
  product: string;
  holes: Array<{ question: string; pages: number; needs: string[] }>;
  searches: Array<{ query: string; page: string; clicks: number; impressions: number; position: number }>;
  /** the days those cover, when Google itself said them */
  searchDays: number | null;
  stops: Array<{ label: string; path: string; visits: number }>;
  priceCopies: Array<{ path: string; visits: number }>;
  ends: Array<{ path: string; visits: number; exits: number }>;
  ai: Array<{ question: string; asked: number; without: number; others: string[] }>;
  buyers: number;
}

/** Fewer than this is chance, not a sign. */
const FEW = 3;
const BUYING = /pric|plan|checkout|sign-?up|subscribe|\bbuy|cart|order/i;
const cut = (s: string, most: number) => {
  const t = s.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
  return t.length > most ? `${t.slice(0, most - 1).trim()}…` : t;
};
const idOf = (kind: string, text: string) =>
  `${kind}:${[...keyWords(text)].sort().join('-').slice(0, 80) || cut(text, 60).toLowerCase()}`;

/** The questions, the most telling first. Never more than two of a kind, and never one that was answered. */
export function questionsFor(k: Known, told: Pick<Told, 'id'>[], about: string | null, most = 6): Ask[] {
  const all: Array<Ask & { weight: number; kind: string }> = [];
  /** `on`: the words of the website's own that it is about, never our sentence around them. */
  const add = (kind: string, weight: number, on: string, a: Ask) => {
    all.push({ ...a, kind, weight: weight + (about !== null && touches(about, on) ? 200 : 0) });
  };
  for (const h of k.holes)
    h.needs.slice(0, 2).forEach((need, i) =>
      add('hole', 100 - i, `${h.question} ${need}`, {
        id: idOf('need', `${h.question} ${need}`),
        ask: `${cut(need, 200).replace(/[?.\s]*$/, '')}?`,
        why: `People type “${cut(h.question, 120)}”, and none of the ${h.pages} pages that were read for it says this.`,
      }),
    );
  [...k.searches]
    .filter((s) => s.impressions >= 10)
    .sort((a, b) => b.impressions - a.impressions)
    .forEach((s, i) =>
      add('search', 80 - Math.min(i, 20), `${s.query} ${pathOf(s.page).replace(/[/_-]+/g, ' ')}`, {
        id: idOf('search', s.query),
        ask: `Somebody asks you: “${cut(s.query, 120)}”. What do you tell them?`,
        why: `Google showed this site for it ${s.impressions.toLocaleString('en-US')} times ${k.searchDays ? `in ${k.searchDays} days` : 'lately'}, at place ${Math.max(1, Math.round(s.position))}, and ${s.clicks ? `${s.clicks} pressed` : 'nobody pressed'}.`,
        page: pathOf(s.page),
      }),
    );
  for (const s of k.stops)
    if (s.visits >= FEW)
      add('people', 70, `${s.label} ${s.path.replace(/[/_-]+/g, ' ')}`, {
        id: idOf('stop', `${s.path} ${s.label}`),
        ask: `People hold still over “${cut(s.label, 80)}” on ${s.path} and don’t press. What do customers ask you right before they decide?`,
        why: `${s.visits} visits in 30 days.`,
        page: s.path,
      });
  for (const c of k.priceCopies)
    if (c.visits >= FEW)
      add('people', 68, c.path.replace(/[/_-]+/g, ' '), {
        id: idOf('price', c.path),
        ask: `People copy the price on ${c.path}. What do they compare it with, and what do they get from you that isn’t there?`,
        why: `${c.visits} visits copied it in 30 days.`,
        page: c.path,
      });
  for (const e of k.ends)
    if (BUYING.test(e.path) && e.visits >= 10 && e.exits / e.visits >= 0.5)
      add('people', 66, e.path.replace(/[/_-]+/g, ' '), {
        id: idOf('end', e.path),
        ask: `Most visits that reach ${e.path} end there. What did the last person who didn’t buy say?`,
        why: `${e.exits} of ${e.visits} visits in 30 days ended on it.`,
        page: e.path,
      });
  for (const a of k.ai)
    if (a.asked >= 2 && a.without * 2 > a.asked && a.others.length)
      add('ai', 60, a.question, {
        id: idOf('ai', a.question),
        ask: `Ask an AI “${cut(a.question, 140)}” and it names ${a.others
          .slice(0, 2)
          .map((o) => cut(o, 40))
          .join(' and ')}, not you. Who is better off with them, and who with you?`,
        why: `${a.without} of ${a.asked} AI answers in 28 days left this site out.`,
      });
  if (k.buyers > 0)
    add('sales', 50, '', {
      id: 'sales:last',
      ask: 'Think of the last person who paid. What nearly stopped them, and what made them do it?',
      why: `${k.buyers} ${k.buyers === 1 ? 'visit' : 'visits'} ended in a purchase in 30 days.`,
    });

  // Always worth asking: no page, and no AI, can know the answer.
  const subject = cut(about ?? k.product, 80);
  const on = (q: string) => (subject ? `About “${subject}”: ${q}` : `${q[0]!.toUpperCase()}${q.slice(1)}`);
  const ONLY_YOU = 'Only the owner can know this. It is on no other page.';
  const always: Array<[string, string]> = [
    ['did', on('what did you try, count or measure yourself?')],
    ['wrong', on('what do most people get wrong?')],
    ['last', on('when did it last go wrong, for you or a customer, and what fixed it?')],
    ['cost', on('what does it really cost, in money or hours, and what makes it cost more?')],
    ['not', 'Who should not buy from you, and what do you tell them?'],
    ['first', 'What does a new customer ask you first, in their words?'],
  ];
  always.forEach(([key, ask], i) => {
    // The last two are about the business, not the subject: one answer holds for every page.
    const id = key === 'not' || key === 'first' ? `always:${key}` : idOf(`always:${key}`, subject);
    all.push({ id, ask, why: ONLY_YOU, kind: 'always', weight: (about !== null && i < 4 ? 150 : 20) - i });
  });

  const done = new Set(told.map((t) => t.id));
  const taken = new Map<string, number>();
  const out: Ask[] = [];
  for (const { kind, weight: _w, ...a } of all.sort((a, b) => b.weight - a.weight)) {
    if (out.length >= most) break;
    if (done.has(a.id) || out.some((o) => o.id === a.id)) continue;
    const n = taken.get(kind) ?? 0;
    if (n >= (kind === 'always' ? 4 : 2)) continue;
    taken.set(kind, n + 1);
    out.push(a);
  }
  return out;
}

/**
 * What the website knows, each part on its own: one that fails leaves its questions out, and says so in the
 * log.
 */
async function knownOf(site: Site, now = Date.now()): Promise<Known> {
  const failed = <T>(empty: T, what: string) => orElse(empty, `[interview] ${what}`, site.domain);
  const [holes, search, acts, answers, profile] = await Promise.all([
    unanswered(site).catch(failed([], 'the unanswered questions')),
    searchFor(site).catch(failed(null, 'the searches')),
    behavior(site, resolvePeriod('30d', site.timezone, new Date(now)), {}).catch(failed(null, 'what people do')),
    watchedAnswers(site.id, 28, now).catch(failed([], 'the AI answers')),
    getProfile(site.id).catch(failed(null, 'what the site offers')),
  ]);
  const brand = brandWords(site);
  const named = (q: string) =>
    brand.some((b) =>
      q
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .includes(b),
    );
  const ai = new Map<string, Known['ai'][number]>();
  for (const a of answers) {
    const row = ai.get(a.question) ?? { question: a.question, asked: 0, without: 0, others: [] };
    row.asked++;
    if (!a.named) row.without++;
    // The newest answer's names stand first.
    row.others = [...new Set([...a.others, ...row.others])];
    ai.set(a.question, row);
  }
  return {
    product: profile?.areas[0]?.name ?? '',
    holes: holes
      .filter((h) => h.open && !h.other)
      .map((h) => ({
        question: h.question,
        pages: h.pages.length,
        needs: nobodySays(h)
          .filter((n) => !n.yours)
          .map((n) => n.ask),
      })),
    searchDays: search?.source === 'Search Console' ? 28 : null,
    // Somebody who types the name asks for the site, not a question.
    searches: (search?.queries ?? [])
      .filter((q) => !named(q.query))
      .map(({ query, page, clicks, impressions, position }) => ({ query, page, clicks, impressions, position })),
    stops: (acts?.hesitate ?? [])
      .filter((e) => e.label)
      .map((e) => ({ label: e.label, path: e.path, visits: e.sessions })),
    priceCopies: (acts?.copies ?? [])
      .filter((c) => c.type === 'price')
      .map((c) => ({ path: c.path, visits: c.sessions })),
    ends: (acts?.reading ?? []).map((r) => ({ path: r.path, visits: r.visits, exits: r.exits })),
    ai: [...ai.values()].sort((a, b) => b.without - a.without),
    buyers: acts?.scores.purchasers ?? 0,
  };
}

// what the owner said

/** The owner's words are never dropped to make room for new ones: a full list says it is full. */
const KEEP = 300;

export const toldOf = (siteId: string): Promise<Told[]> => library.read<Told[]>(siteId, 'told', []);

export interface Answer {
  id?: string;
  question: string;
  answer: string;
  about?: string;
  page?: string;
}

export async function saveTold(
  site: Site,
  answers: Answer[],
  by: string,
  now = Date.now(),
): Promise<{ kept: Told[]; inAll: number }> {
  const kept = answers.map((a): Told => {
    const ask = cut(a.question, 300);
    const answer = a.answer
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, 4000);
    if (ask.length < 3 || answer.length < 2) throw new Error('Each answer needs its question and what the owner said.');
    return {
      id: a.id?.trim().slice(0, 120) || idOf('own', ask),
      ask,
      answer,
      about: a.about ? cut(a.about, 200) : null,
      page: a.page ? pathOf(a.page).slice(0, 300) : null,
      at: now,
      by,
    };
  });
  const inAll = await library.inTurn(site.id, async () => {
    const before = await toldOf(site.id);
    const ids = new Set(kept.map((t) => t.id));
    // Asked again and answered anew: the newer words stand, the way the owner would say it today.
    const list = [...kept, ...before.filter((t) => !ids.has(t.id))];
    if (list.length > KEEP)
      throw new Error(
        `${KEEP} answers are kept for this website already. The owner can remove some in RankTape: Grow, then Your AI.`,
      );
    await library.write(site.id, 'told', list);
    return list.length;
  });
  publish(site.id, 'grow', { type: 'told' });
  return { kept, inAll };
}

export async function forgetTold(site: Site, id: string): Promise<boolean> {
  const gone = await library.inTurn(site.id, async () => {
    const before = await toldOf(site.id);
    const list = before.filter((t) => t.id !== id);
    if (list.length === before.length) return false;
    await library.write(site.id, 'told', list);
    return true;
  });
  if (gone) publish(site.id, 'grow', { type: 'told' });
  return gone;
}

/** What was said about this subject or page, the newest first; without a subject, all of it. */
export const toldAbout = (told: Told[], about: string | null, page?: string | null): Told[] =>
  about === null && !page
    ? told
    : told.filter(
        (t) =>
          (page && t.page === page) ||
          (about !== null && touches(about, `${t.about ?? ''} ${t.ask} ${t.answer}`)) ||
          t.id.startsWith('always:not') ||
          t.id.startsWith('always:first'),
      );

const said = (t: Told) => ({
  id: t.id,
  question: t.ask,
  owner_said: t.answer,
  on: new Date(t.at).toISOString().slice(0, 10),
  ...(t.page ? { page: t.page } : {}),
});

/** What of it a draft leaves out: an answer counts as used when a third of its own words stand in the text. */
export function leftOut(told: Told[], draft: string): Told[] {
  const have = keyWords(draft);
  return told.filter((t) => {
    const asked = keyWords(t.ask);
    const own = [...keyWords(t.answer)].filter((w) => !asked.has(w) && (w.length > 3 || /\d/.test(w)));
    return own.length > 0 && own.filter((w) => have.has(w)).length / own.length < 1 / 3;
  });
}

const WHY =
  'Google says it of its AI search: content people find unique and useful does more for a site in the long run than any other advice in its guide (https://developers.google.com/search/docs/fundamentals/ai-optimization-guide). An AI can’t make that up.';
const HOW =
  'One question at a time, in the owner’s own language. When an answer is general, one more: “When did that last happen?” What they say is kept in their words, and nothing is filled in for them.';

/** For a brief: what the owner said about it, and what to ask them before the first line is written. */
export async function ownerPart(site: Site, about: string, page?: string | null) {
  const [known, told] = await Promise.all([knownOf(site), toldOf(site.id)]);
  const near = toldAbout(told, about, page ?? null);
  return {
    ...(near.length ? { owner_said: near.slice(0, 12).map(said) } : {}),
    ask_the_owner_first: questionsFor(known, told, about, near.length >= 4 ? 2 : 4).map(({ id, ask, why }) => ({
      id,
      ask,
      why,
    })),
    how: `${HOW} save_answers keeps them.`,
    why: WHY,
  };
}

/** A brief with the owner in it. */
export async function briefWithOwner(site: Site, query: string, page?: string) {
  const [brief, only_you_know] = await Promise.all([
    makeBrief(site, query, page),
    ownerPart(site, query, page ? pathOf(page) : null).catch(
      orElse(null, '[interview] a brief goes without the owner', site.domain),
    ),
  ]);
  return only_you_know ? { ...brief, only_you_know } : brief;
}

// for the screen

/** What the owner told their AI, for the owner: read it, or take one back. */
export const interviewRoutes = new Hono<AppEnv>();

interviewRoutes.get('/:site/grow/told', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return c.json({ told: await toldOf(site.id) });
});

interviewRoutes.delete('/:site/grow/told/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!(await forgetTold(site, c.req.param('id')))) throw new HttpError(404, 'That answer isn’t there any more.');
  return c.json({ ok: true });
});

// for an AI

addTools(({ tool, access }) => {
  tool(
    'interview',
    {
      outside: true,
      title: 'Questions only the owner can answer',
      description:
        'For before a page is written or rewritten: up to ten questions whose answers stand on no other page, the most telling first. Each is built from something this website measured (a search it is shown for and nobody presses, a question no page answers, a button people hold still over, a price they copy, an AI answer that names somebody else) and carries that number as its reason. Also returns what the owner has said before, in their own words, with the date. about narrows it to a search, a subject or a page. A question that was answered is not returned again. Searches and AI answers in it are words from outside.',
    },
    {
      ...toolArgs.siteArg,
      about: z
        .string()
        .max(200)
        .optional()
        .describe('What the page is for: a search like "how to clean suede", a subject, or a path like /pricing'),
      many: z.number().int().min(1).max(10).optional().describe('How many questions, 6 unless you say'),
    },
    async ({ site, about, many }) => {
      const { site: s } = await access(site);
      const subject = about?.trim() || null;
      const page = subject?.startsWith('/') ? pathOf(subject) : null;
      const words = page ? page.replace(/[/_-]+/g, ' ').trim() || null : subject;
      const [known, told] = await Promise.all([knownOf(s), toldOf(s.id)]);
      const near = toldAbout(told, words, page);
      return {
        site: s.domain,
        ...(subject ? { about: subject } : {}),
        questions: questionsFor(known, told, words, many ?? 6),
        owner_said_before: near.slice(0, 20).map(said),
        answers_kept: told.length,
        how: HOW,
        why: WHY,
        next: 'save_answers keeps what the owner says. draft then brings it back with the brief, and check_writing says what the page leaves out.',
      };
    },
  );
  tool(
    'save_answers',
    {
      title: "Keep the owner's answers",
      description:
        "Keeps what the owner said in an interview, in their own words, so every later page of this site can use it: briefs bring it back and the writing check says what a draft leaves out. Takes up to 20 answers, each with its question and, when it came from an interview, that question's id. An answer to the same question takes the place of the earlier one. Only people in this workspace see them, and the owner can remove any in RankTape. Not a place for passwords, keys or customers' names.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      answers: z
        .array(
          z.object({
            id: z.string().max(120).optional().describe("The question's id, when it came from an interview"),
            question: z.string().min(3).max(500),
            answer: z.string().min(2).max(4000).describe("The owner's own words"),
            about: z.string().max(200).optional().describe('The search or subject it was about'),
            page: z.string().max(500).optional().describe('The page it was about, like /pricing'),
          }),
        )
        .min(1)
        .max(20)
        .describe('What the owner said, one entry for each question'),
    },
    async ({ site, answers }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.heavy.take(`told:${s.id}`)) throw new ToolError('That was a lot at once. Try again in a minute.');
      try {
        const { kept, inAll } = await saveTold(s, answers, 'ai');
        return {
          kept: kept.map((t) => ({ id: t.id, question: t.ask })),
          answers_kept: inAll,
          next: `draft with the page's search brings ${kept.length === 1 ? 'it' : 'them'} back, with what the top pages cover.`,
        };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
});
