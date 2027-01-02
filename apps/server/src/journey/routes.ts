import { Hono } from 'hono';
import { asked, freshAnswer } from '../api/fresh';
import { ctx } from '../api/routes';
import type { AppEnv } from '../auth/middleware';
import { addTools, toolArgs } from '../mcp/server';
import { journey } from './journey';
import { growthRings } from './rings';
import { facts, ideaCheck, QUESTIONS, saveAnswer, MAX_ANSWER, type QuestionId } from './idea';
import { integrationFor } from '../revenue/integrations';
import { HttpError, readJson } from '../lib/http';
import { orElse } from '../lib/fellback';

export const journeyRoutes = new Hono<AppEnv>();

/** Where this site is on its way: the stage, every milestone with the day it happened, and one next step. */
journeyRoutes.get('/:site/journey', async (c) => {
  const { site } = await ctx(c);
  // First times change rarely: worked out again at most every half hour, however many dashboards are open.
  return c.json(await freshAnswer(site.id, asked(c), () => journey(site), 30 * 60_000));
});

/** Growth rings: one ring a month, its people, where its visits came from, its release days and sale days. */
journeyRoutes.get('/:site/rings', async (c) => {
  const { site } = await ctx(c);
  // Past months never change and this one changes slowly: at most every half hour, however many dashboards
  // are open.
  return c.json(await freshAnswer(site.id, asked(c), () => growthRings(site), 30 * 60_000));
});

/** The idea check: six questions, what the numbers say beside each, and whether getting found is the problem. */
journeyRoutes.get('/:site/idea', async (c) => {
  const { site } = await ctx(c);
  const gsc = await integrationFor(site.id, 'gsc');
  // The numbers are worked out at most every 10 minutes; the owner's answers are read fresh, so a saved
  // answer shows.
  const known = await freshAnswer(site.id, 'idea-facts', () => facts(site), 10 * 60_000).catch(
    orElse(null, '[idea] the numbers', site.domain),
  );
  return c.json(await ideaCheck(site, Boolean(gsc?.has_secret), known));
});

/**
 * Keep the owner's answer to one question (an empty answer forgets it). The team's members may write; viewers
 * can't.
 */
journeyRoutes.put('/:site/idea/:q', async (c) => {
  const { site } = await ctx(c, 'member');
  const q = c.req.param('q') as QuestionId;
  if (!QUESTIONS.some((x) => x.id === q)) throw new HttpError(404, 'No such question.');
  const body = await readJson<{ answer?: unknown }>(c, 16_000);
  if (!body || typeof body.answer !== 'string') throw new HttpError(400, 'Send {"answer": "…"}.');
  if (body.answer.length > MAX_ANSWER) throw new HttpError(400, `Keep it under ${MAX_ANSWER} characters.`);
  await saveAnswer(site.id, q, body.answer);
  return c.json({ ok: true });
});

addTools(({ tool, access }) => {
  tool(
    'get_journey',
    {
      title: 'Where this site is on its way',
      description:
        "The site's growth journey: its stage by age with RankTape (Day 1, Week 1, Month 1, Month 3, Year 1), each milestone with the day the data first showed it (first visit, site test, Google connected, 100 / 1,000 / 10,000 visits, first click from Google, first AI crawler, first visit from an AI answer, first release measured, first sale tied to its visit, first AI answer naming the product, a release that helped, first customer who paid again, one year), and the one next step. Milestones come only from data. Shows how far the site has come, and what comes next.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      return journey(s);
    },
  );
});
