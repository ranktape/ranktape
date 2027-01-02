import type { SiteWeek } from '@ranktape/shared';
import { Hono } from 'hono';
import { ctx } from '../api/routes';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { addTools, toolArgs } from '../mcp/server';
import { answerWeek, weekView } from './mine';

/**
 * The eight questions of the week about one website, its one job, and what came of the earlier ones
 * (mine.ts).
 */
export const weekRoutes = new Hono<AppEnv>();

weekRoutes.get('/:site/week', async (c) => {
  const { site } = await ctx(c);
  return c.json(await weekView(site));
});

const ANSWERS = new Set(['done', 'ai', 'no', 'open']);

weekRoutes.post('/:site/week/answer', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ id?: unknown; answer?: unknown }>(c);
  if (typeof body?.id !== 'string' || typeof body.answer !== 'string' || !ANSWERS.has(body.answer))
    throw new HttpError(400, 'Say which job, and done, ai, no or open.');
  try {
    return c.json(await answerWeek(site, body.id, body.answer as 'done'));
  } catch (e) {
    throw new HttpError(409, (e as Error).message);
  }
});

/** The week in the words an AI needs: the job first, then what it rests on. */
function weekSaid(w: SiteWeek) {
  const { job, answer } = w;
  return {
    week: w.week,
    google: { state: w.google.state, says: w.google.says, coming: w.google.coming },
    this_weeks_job:
      job && answer?.what !== 'done'
        ? {
            id: job.id,
            title: job.title,
            why: job.why,
            ...(job.win ? { could_win: job.win } : {}),
            ...(job.page ? { page: job.page } : {}),
            effort: job.effort,
            how: job.how,
            handed_by_owner: answer?.what === 'ai',
          }
        : null,
    ...(job && answer?.what === 'done' ? { done_this_week: job.title } : {}),
    questions: w.looks.map((l) => ({
      question: l.asks,
      state: l.state,
      answer: l.says,
      ...(l.more ? { more: l.more } : {}),
      ...(l.now ? { why_now: l.now } : {}),
      rests_on: l.because,
    })),
    what_came_of_earlier_jobs: w.results.map((r) => ({ job: r.title, done: r.done, verdict: r.verdict, says: r.says })),
    rules: { counting: w.rules.counting, changed_our_mind: w.rules.changed },
    search_engines_wrote: w.news,
    next:
      job && answer?.what !== 'done'
        ? "Do this week's job with the owner, then call finish_growth_task with its id. What came of it is judged by itself once enough days have passed."
        : 'Nothing waits this week. `next` has what else is open.',
  };
}

addTools(({ tool, access }) => {
  tool(
    'week',
    {
      outside: true,
      title: "This week's check",
      description:
        "The weekly check of one website, worked out by rules from its own numbers: did Google move or did you, where do you stand on Google, do AI apps name you, is your domain getting stronger and who should link to you next, which pages went out of date, are pages copies of each other, what people do after the click, what to build next. Then the one job most worth doing this week with the full request, and what came of earlier jobs. States: good, act, wait (too early to say), off (needs something first), unread (couldn't be read, which is not the same as good). Each answer lists the rules it rests on with their source page and grade. While google.state is moving or settling, a rise or a drop can't be judged yet. Page names and searches are from outside.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      return weekSaid(await weekView(s));
    },
  );
});
