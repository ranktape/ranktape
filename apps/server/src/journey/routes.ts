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

journeyRoutes.get('/:site/journey', async (c) => {
  const { site } = await ctx(c);
  return c.json(await freshAnswer(site.id, asked(c), () => journey(site), 30 * 60_000));
});

journeyRoutes.get('/:site/rings', async (c) => {
  const { site } = await ctx(c);
  return c.json(await freshAnswer(site.id, asked(c), () => growthRings(site), 30 * 60_000));
});

journeyRoutes.get('/:site/idea', async (c) => {
  const { site } = await ctx(c);
  const gsc = await integrationFor(site.id, 'gsc');
  const known = await freshAnswer(site.id, 'idea-facts', () => facts(site), 10 * 60_000).catch(
    orElse(null, '[idea] the numbers', site.domain),
  );
  return c.json(await ideaCheck(site, Boolean(gsc?.has_secret), known));
});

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
