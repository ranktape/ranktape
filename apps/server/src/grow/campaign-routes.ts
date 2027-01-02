import { Hono } from 'hono';
import { z } from 'zod';
import { freshAnswer } from '../api/fresh';
import { ctx } from '../api/routes';
import type { AppEnv } from '../auth/middleware';
import type { Site } from '../db/app';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { HttpError, readJson } from '../lib/http';
import { tell } from '../lib/fellback';
import {
  BRICK_KINDS,
  MAX_BRICKS,
  brickChoices,
  campaignResult,
  deleteCampaign,
  listCampaigns,
  saveCampaign,
  type Campaign,
  type CampaignResult,
} from './campaigns';

export const campaignRoutes = new Hono<AppEnv>();

/**
 * One campaign's result, worked out at most every 10 minutes while it runs and every 6 hours once it is over
 * (its days no longer change). The key holds everything that shapes the answer, so an edit is seen at once.
 */
function resultOf(site: Site, c: Campaign): Promise<CampaignResult | (Campaign & { failed: true })> {
  const key = `campaign|${c.id}|${c.starts}|${c.ends}|${c.measure}|${c.target}|${c.goal}|${JSON.stringify(c.bricks)}`;
  // Over by a day in any time zone: only how long the answer is kept depends on it.
  const over = c.ends < new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  return freshAnswer(site.id, key, () => campaignResult(site, c), over ? 6 * 3_600_000 : 10 * 60_000).catch((e) => {
    tell('[campaigns] a result', site.domain, e);
    return { ...c, failed: true as const };
  });
}

/** Every campaign of the site, newest first, each with its result. */
campaignRoutes.get('/:site/campaigns', async (c) => {
  const { site } = await ctx(c);
  const list = await listCampaigns(site.id);
  return c.json({ campaigns: await Promise.all(list.map((x) => resultOf(site, x))), max: { bricks: MAX_BRICKS } });
});

/** The doors people used in the last 30 days, to build a campaign from. */
campaignRoutes.get('/:site/campaigns/bricks', async (c) => {
  const { site } = await ctx(c);
  return c.json({ bricks: await freshAnswer(site.id, 'campaign-bricks', () => brickChoices(site), 10 * 60_000) });
});

const by = (c: Parameters<typeof ctx>[0]) => {
  const p = c.get('principal');
  return p?.kind === 'user' ? p.user.id : null;
};

campaignRoutes.post('/:site/campaigns', async (c) => {
  const { site } = await ctx(c, 'member');
  const body = await readJson(c, 16_000);
  return c.json(await saveCampaign(site.id, body, by(c)));
});

campaignRoutes.put('/:site/campaigns/:id', async (c) => {
  const { site } = await ctx(c, 'member');
  const body = await readJson(c, 16_000);
  return c.json(await saveCampaign(site.id, body, by(c), c.req.param('id')));
});

campaignRoutes.delete('/:site/campaigns/:id', async (c) => {
  const { site } = await ctx(c, 'member');
  if (!(await deleteCampaign(site.id, c.req.param('id')))) throw new HttpError(404, 'No such campaign.');
  return c.json({ ok: true });
});

addTools(({ tool, access }) => {
  tool(
    'get_campaigns',
    {
      title: "The site's campaigns and how each is doing",
      description:
        "Every campaign: its goal, target (people or sales), days, and blocks (each a door people come in by: a channel, a source, the page they landed on, or a tagged link), with the people, sales and money each block brought over the campaign's days, the total (exactly the sum of its blocks: a person counts once, for the first block they fit), the same blocks over the same length of time just before it started, and, while it runs, where it ends at this rate. Shows whether a campaign is working, and which block carries it.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      return { campaigns: await Promise.all((await listCampaigns(s.id)).map((x) => resultOf(s, x))) };
    },
  );

  tool(
    'start_campaign',
    {
      title: 'Start a campaign: a goal, a few blocks, one result',
      description:
        "Starts a campaign agreed with the owner. goal: a few words (\"Get named by ChatGPT for invoice apps\"). measure: people or sales, and target: how many by the last day. starts and ends: days like 2026-12-24 in the site's time zone, at most 180 days. bricks: 1 to 6 doors people come in by, most important first: {kind: 'channel', value: 'ai_search' | 'organic_search' | 'organic_social' | 'email' | 'referral' | 'direct' | …}, {kind: 'source', value: 'Reddit'} (as Home names sources), {kind: 'entry_path', value: '/vs/notion'} (the page they landed on) or {kind: 'utm_campaign', value: 'launch'} (a tagged link). Its result shows with the site's campaigns.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      goal: z.string().min(1).max(140).describe('What the campaign is for, in a few words'),
      measure: z.enum(['people', 'sales']).describe('What the target counts'),
      target: z.number().int().min(1).describe('How many people or sales by the last day'),
      starts: z.string().describe('First day, YYYY-MM-DD'),
      ends: z.string().describe('Last day, YYYY-MM-DD'),
      bricks: z
        .array(z.object({ kind: z.enum(BRICK_KINDS), value: z.string().min(1).max(300) }))
        .min(1)
        .max(MAX_BRICKS)
        .describe('The doors people come in by, most important first'),
    },
    async ({ site, ...input }) => {
      const { site: s } = await access(site, 'member');
      try {
        return await saveCampaign(s.id, input, null);
      } catch (e) {
        if (e instanceof HttpError) throw new ToolError(e.message);
        throw e;
      }
    },
  );
});
