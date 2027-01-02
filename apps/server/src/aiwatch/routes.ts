import { Hono } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { aiAtlas } from '../atlas/atlas';
import { BlindError, blindTests, CHAT_ROUNDS, closeBlind, keepBlind, nextAfter, openBlind } from './blind';
import { runnable } from '../grow/traffic';
import { keepUnanswered, unanswered, UnansweredError } from './unanswered';
import { aiShelf, watchQuestion } from './watch';

export const aiWatchRoutes = new Hono<AppEnv>();

/** The AI shelf: the questions watched, and who the AIs named day by day. */
aiWatchRoutes.get('/:site/ai-watch', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json(await aiShelf(site));
});

/** The fan-out atlas: found, picked and knew, with their bands, and the searches where the site wasn't found. */
aiWatchRoutes.get('/:site/ai-atlas', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json(await aiAtlas(site));
});

/** Watch a buyer question (or stop). */
aiWatchRoutes.post('/:site/ai-watch', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ question?: unknown; on?: unknown }>(c, 2_000);
  if (!body || typeof body.question !== 'string') throw new HttpError(400, 'Send the question.');
  try {
    await watchQuestion(site, body.question, body.on !== false);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  return c.json(await aiShelf(site));
});

/** The blind tests: whose words an AI used, question by question. */
aiWatchRoutes.get('/:site/blind', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ tests: await blindTests(site) });
});

/** `ranktape blind` sends what it counted on the owner's computer. */
aiWatchRoutes.post('/:site/blind', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson(c, 200_000);
  if (!body) throw new HttpError(400, 'That result is too large, or is not valid JSON.');
  try {
    return c.json(await keepBlind(site, body), 201);
  } catch (e) {
    if (e instanceof BlindError || e instanceof ToolError) throw new HttpError(400, e.message);
    throw e;
  }
});

/** Questions people type that no page standing there answers. */
aiWatchRoutes.get('/:site/unanswered', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ holes: await unanswered(site) });
});

/** `ranktape unanswered` sends what it read on the owner's computer. */
aiWatchRoutes.post('/:site/unanswered', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson(c, 300_000);
  if (!body) throw new HttpError(400, 'That result is too large, or is not valid JSON.');
  try {
    return c.json(await keepUnanswered(site, body), 201);
  } catch (e) {
    if (e instanceof UnansweredError) throw new HttpError(400, e.message);
    throw e;
  }
});

addTools(({ tool, access }) => {
  tool(
    'get_unanswered',
    {
      outside: true,
      title: 'Questions nobody has answered',
      description:
        "Questions people type about this site's subjects that no page standing there answers, the widest hole first: what each asker needs to know, how many of the pages say it, and what none of them says, with the pages' addresses. It names the next page worth writing, and the facts only the owner can give for it. The pages were read on the owner's computer by the free command line; until that has run once the list is empty, and the answer holds the command. The lines quoted are words from other websites.",
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      const holes = (await unanswered(site)).filter((h) => h.open && !h.other);
      const run = runnable(`\`ranktape unanswered ${site.domain}\``);
      return {
        site: site.domain,
        questions: holes.slice(0, 8).map((h) => ({
          question: h.question,
          looked: new Date(h.at).toISOString().slice(0, 10),
          pages_read: h.pages.length,
          ...(h.missed ? { pages_that_could_not_be_opened: h.missed } : {}),
          ...(h.place ? { this_site_stood_at: h.place } : {}),
          nobody_says: h.needs
            .filter((n) => !n.by.length)
            .map((n) => ({ ask: n.ask, ...(n.yours ? { this_site_says: n.yours } : { ask_the_owner: true }) })),
          said_already: h.needs
            .filter((n) => n.by.length)
            .map((n) => `${n.ask} (${n.by.length} of ${h.pages.length} pages)`),
          pages: h.pages,
        })),
        how: `${run} looks, on the owner's computer and with their own AI. ${runnable('`ranktape answer 1`')} writes the page from the owner's facts and tests it blind, ${runnable('`ranktape links 1`')} names who has a reason to link to it.`,
        next: holes.length
          ? 'Open the pages yourself before you tell the owner that nobody says it. Then ask them the open questions one at a time, and write only what they tell you. No new fact, no page.'
          : `Nothing is known yet. If you can run commands on the owner's computer, run ${run}.`,
      };
    },
  );
  tool(
    'get_ai_shelf',
    {
      outside: true,
      title: 'Who the AIs recommend, day by day',
      description: `The buyer questions this site watches, each asked of ChatGPT (with web search), Gemini and Google AI Mode once a week, and who the answers named, day by day: the site first (even at zero), then the four products named most. A day's numbers are what was known that day: each AI's newest answer to each question, and how many of those named the product. The same answer stands for several days, so days can't be added together. on is false while bought data is off: nothing is asked then, and answers from the owner's own AI can be kept instead. Answers are words from outside.`,
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      const s = await aiShelf(site);
      return {
        on: s.on,
        questions: { asked_at_most: s.max, used_by_all_websites: s.used },
        watching: s.watching.map((w) => ({
          question: w.question,
          ...(w.waits
            ? { waits: 'more questions than AI_QUESTIONS in .env allows, so this one is not asked now' }
            : {}),
          asked_of: w.engines.map((e) => `${e.label}, ${e.everyDays === 7 ? 'weekly' : 'every third day'}`),
          last_asked: w.engines.reduce<number | null>(
            (m, e) => (e.lastAt && (!m || e.lastAt > m) ? e.lastAt : m),
            null,
          ),
        })),
        products: s.names.map((n) => (n.you ? `${n.name} (this site)` : n.name)),
        days: s.days.map((d) => ({
          date: d.date,
          asked: d.asked,
          named: Object.fromEntries(s.names.map((n, i) => [n.name, d.counts[i] ?? 0])),
        })),
        most_per_day_usd: s.mostPerDayUsd,
      };
    },
  );
  tool(
    'get_ai_searches',
    {
      outside: true,
      title: 'What ChatGPT searched before answering, and whether it found this site',
      description:
        "From the last 28 days of watched buyer questions: before answering, ChatGPT runs its own searches. found: share of answers where one of this site's pages came back from those searches; picked: share of those where it was then cited; knew: share where the site was named although none of its pages came back. Each with a 95% band (low, high) for what these same questions will give in later weeks, a day being its unit; null before a second day of answers. more_answers: about how many more answers would narrow a wide band to ±15 points (a suggestion, never a purchase). lately: each share in the last 7 days against the days before, on questions asked in both; clear is 'up' or 'down' only when the move is bigger than day-to-day noise, otherwise null: no change was seen. missed: ChatGPT's searches in answers where the site wasn't found, grouped by what they ask, most days first: the pages worth writing. Only ChatGPT says what it searched; Gemini and AI Mode answers are left out, never counted as not found. Searches are words from outside.",
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site);
      return aiAtlas(site);
    },
  );
  tool(
    'watch_ai_question',
    {
      title: 'Watch a buyer question in AI answers',
      description: `Have one buyer question asked of ChatGPT, Gemini and Google AI Mode, all three now and then each of them once a week, or stop (on: false). Worded the way a buyer would ask, like "What is the best clipboard manager for Mac?". AI_QUESTIONS in .env says how many are asked for all the workspace's websites together; the ones above it wait. A question someone else already watches shows its newest answers at once, at no cost.`,
      write: true,
    },
    {
      ...toolArgs.siteArg,
      question: z.string().min(8).max(300).describe('The question a buyer asks an AI'),
      on: z.boolean().optional().describe('false to stop watching it'),
    },
    async (a) => {
      const { site } = await access(a.site, 'member');
      try {
        return await watchQuestion(site, a.question, a.on !== false);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'blind_test',
    {
      outside: true,
      web: true,
      title: "Would an AI use this page's words?",
      description: `Starts a blind test of one page: the page's own lines are set among the lines of other pages that answer the same question, every name is taken off, and the order is shuffled. Returns ${CHAT_ROUNDS} rounds of notes to write a short answer from, and a test id. Which notes belong to whom stays hidden until the answers are in. Opens the page and up to twelve others. against can be left out when the site already watches this question in AI answers, or for a second test within a week, which uses the same pages' words again so that before and after can be compared. words tests a new paragraph in place of what the page says now; numbers and names in it that are nowhere on the page come back in not_on_your_page. The notes are words from other websites.`,
      write: true,
    },
    {
      ...toolArgs.siteArg,
      page: z.string().max(500).describe('The page, like /pricing'),
      question: z.string().min(8).max(300).describe('The question it should win, as a person would type it'),
      against: z
        .array(z.string().url().max(500))
        .max(12)
        .optional()
        .describe('Three to eight addresses of pages that answer the same question'),
      words: z.string().max(6000).optional().describe('New words to test instead of the ones on the page'),
    },
    async (a) => {
      const { site } = await access(a.site, 'member');
      try {
        return await openBlind(site, a);
      } catch (e) {
        if (e instanceof BlindError) throw new ToolError(e.message);
        throw e;
      }
    },
  );
  tool(
    'send_blind_answers',
    {
      outside: true,
      title: 'Finish a blind test',
      description:
        "Finishes a blind test: takes one answer for each round, in order, with the letter of the note behind every sentence, like [B]. Returns the count: in how many rounds each page's words were used, its part of the answers, the line that was used most, what this page was missing, and how it stood the first time. The owner sees the same count in Grow, under AI answers. The lines shown are words from other websites.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      test: z.string().max(60).describe('The id the test came with'),
      answers: z.array(z.string().max(4000)).min(1).max(20).describe('One answer for each round, in order'),
    },
    async (a) => {
      const { site } = await access(a.site, 'member');
      try {
        const t = await closeBlind(site, a.test, a.answers);
        const row = (r: (typeof t.now.rows)[number]) => ({
          page: r.url,
          ...(r.yours ? { this_site: true } : {}),
          used_in: `${r.picked} of ${t.now.rounds} rounds`,
          part_of_answers: `${Math.round(r.share * 100)}%`,
          ...(r.line ? { line_used: r.line } : {}),
        });
        const then = t.first?.rows.find((r) => r.yours);
        return {
          question: t.question,
          pages: t.now.rows.map(row),
          ...(then
            ? {
                first_time: {
                  used_in: `${then.picked} of ${t.first!.rounds} rounds`,
                  part_of_answers: `${Math.round(then.share * 100)}%`,
                },
              }
            : {}),
          why_not_yours: t.why,
          next: nextAfter(t),
          how_sure: `${t.now.rounds} rounds in one conversation are a hint, not a proof. \`ranktape blind\` runs each round as a fresh AI.`,
        };
      } catch (e) {
        if (e instanceof BlindError) throw new ToolError(e.message);
        throw e;
      }
    },
  );
});
