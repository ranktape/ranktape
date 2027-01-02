import {
  CLAIMS,
  EXPERTS,
  MIN_SOURCES,
  cardOf,
  clearJob,
  expertsNow,
  jobOf,
  JOBS,
  mythsOf,
  perhapsSearch,
  sourcesFor,
  type ExpertId,
} from '@ranktape/engine';
import { z } from 'zod';
import { addTools } from '../mcp/server';
import { rulebookView } from './rulebook';

/**
 * The rulebook for any AI that uses RankTape: what each check's reason rests on, and whether its source still
 * says so.
 */
addTools(({ tool }) => {
  tool(
    'get_rulebook',
    {
      title: 'Where the advice comes from',
      description:
        "RankTape's graded rulebook: each claim a check's reason rests on, with its grade (A: the search engine or AI company says it in writing; B: our results show it; C: many experts say it, unmeasured; D: wrong), its source page, the exact quote, when a person read it, when it expires, what our weekly re-reading of the page found (found, changed, unreachable, not yet) and the checks that rest on it. A claim whose quote is gone from its page stops counting. Without arguments: every claim in short. With `topic` (one expert) or `ids` (up to 40): the source, the quote and the dates too.",
    },
    {
      topic: z
        .enum([
          'found',
          'read',
          'trusted',
          'named',
          'wanted',
          'chosen',
          'shield',
          'shops',
          'local',
          'languages',
          'moves',
          'pictures',
        ])
        .optional()
        .describe('Only claims for this expert'),
      ids: z.array(z.string().max(80)).max(40).optional().describe('Only these claims, by id'),
    },
    async ({ topic, ids }) => {
      const v = await rulebookView();
      if (topic || ids?.length)
        return {
          summary: v.summary,
          claims: v.claims.filter((c) => (!topic || c.topic === topic) && (!ids?.length || ids.includes(c.id))),
        };
      // All of them with their quotes are 150 KB, more than an AI app takes in one answer: it would get half
      // a list.
      return {
        summary: v.summary,
        more: 'Send `topic` or `ids` for the source, the exact quote and the dates.',
        claims: v.claims.map((c) => ({
          id: c.id,
          says: c.says,
          grade: c.grade,
          topic: c.topic,
          ...(c.counts ? {} : { counts: false }),
        })),
      };
    },
  );

  tool(
    'ask_expert',
    {
      title: 'Ask an expert, or get the steps for a job',
      description:
        "Before any SEO work, pass the owner's words as `question`: when they name a job (a page that isn't in Google, a move to a new domain, a shop, a fall in visitors, AI answers, a business on the map, 30 in all) you get its card in `job`, or the list to pick from in `jobs`: what to look at first, the steps in order, what never to do, how to see that it worked, and the exact words of the source behind each step. With `expert` (" +
        EXPERTS.map((e) => e.id).join(', ') +
        ') that expert answers from its own sourced claims only, and says so when the rulebook has no source yet. Leave out both to list the experts.',
    },
    {
      expert: z
        .enum(EXPERTS.map((e) => e.id) as [ExpertId, ...ExpertId[]])
        .optional()
        .describe('Which expert'),
      question: z
        .string()
        .max(500)
        .optional()
        .describe("The owner's question, in their words, or the id of a job card"),
    },
    async ({ expert, question }) => {
      const v = await rulebookView();
      // A claim the weekly reading switched off, or one past its date, is no source today.
      const on = new Set(v.claims.filter((c) => c.counts).map((c) => c.id));
      const claims = CLAIMS.filter((c) => c.grade === 'D' || on.has(c.id));
      const all = expertsNow(undefined, claims);
      const found = question ? (jobOf(question.trim().toLowerCase()) ?? clearJob(question)) : null;
      // No card stands out: the AI reads the list better than our patterns guess (38 of 40 against 7,
      // jobs.unseen.ts).
      const job = found
        ? { job: { name: found.name, card: cardOf(found, { sources: true, on: (id) => on.has(id) }) } }
        : question && perhapsSearch(question)
          ? {
              jobs: {
                how: 'The card of one of these: send its id as `question`.',
                all: JOBS.map((j) => ({ id: j.id, name: j.name })),
              },
            }
          : {};
      if (!expert) return { ...job, experts: all };
      const me = all.find((e) => e.id === expert)!;
      if (me.status === 'waiting') {
        return {
          expert: me,
          says: `The ${me.name} expert is waiting: the rulebook has ${me.sources} sources for it, and it speaks from ${MIN_SOURCES} or more.`,
          claims: [],
        };
      }
      const fit = sourcesFor(expert, question ?? '', 6, undefined, claims);
      return {
        ...job,
        expert: me,
        ...(fit.length ? {} : { says: 'The rulebook has no source for this yet.' }),
        claims: fit.map((c) => ({ id: c.id, says: c.says, grade: c.grade, source: c.source, quote: c.quote })),
        myths: mythsOf(claims).map((c) => c.says),
      };
    },
  );
});
