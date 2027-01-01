import { Hono } from 'hono';
import { z } from 'zod';
import { NEVER, shieldCheck } from '@ranktape/engine';
import { ctx } from '../api/routes';
import type { AppEnv } from '../auth/middleware';
import { rulebookView, type RuleView } from '../brain/rulebook';
import { addTools, toolArgs } from '../mcp/server';

export interface ShieldRule {
  id: string;
  says: string;
  quote: string;
  source: RuleView['source'];
  state: RuleView['state'];
  lastRead: number | null;
  checked: string;
}

export interface ShieldView {
  places: Record<string, ShieldRule[]>;
  never: Array<{ id: string; name: string; rules: ShieldRule[] }>;
}

export interface ShieldAnswer {
  step: string;
  refused: ShieldView['never'];
  place: ShieldRule[];
}

const ruleOf = (r: RuleView): ShieldRule => ({
  id: r.id,
  says: r.says,
  quote: r.quote,
  source: r.source,
  state: r.state,
  lastRead: r.lastRead,
  checked: r.checked,
});

async function shieldView(now = Date.now()): Promise<ShieldView> {
  const { claims } = await rulebookView(now);
  const byId = new Map(claims.filter((c) => c.topic === 'shield').map((c) => [c.id, c]));
  const places: ShieldView['places'] = {};
  for (const c of byId.values()) if (c.place) (places[c.place] ??= []).push(ruleOf(c));
  return {
    places,
    never: NEVER.map((n) => ({ id: n.id, name: n.name, rules: n.claims.map((id) => ruleOf(byId.get(id)!)) })),
  };
}

async function shieldAnswer(step: string, place?: string, now = Date.now()): Promise<ShieldAnswer> {
  const view = await shieldView(now);
  const refused = new Set(shieldCheck(step).map((r) => r.id));
  return {
    step: step.slice(0, 2000),
    refused: view.never.filter((n) => refused.has(n.id)),
    place: place ? (view.places[place] ?? []) : [],
  };
}

export const shieldRoutes = new Hono<AppEnv>();

shieldRoutes.get('/:site/shield', async (c) => {
  await ctx(c);
  return c.json(await shieldView());
});

shieldRoutes.get('/:site/shield/check', async (c) => {
  await ctx(c);
  const step = (c.req.query('step') ?? '').trim();
  const place = c.req.query('place')?.slice(0, 60) || undefined;
  return c.json(await shieldAnswer(step, place));
});

addTools(({ tool, access }) => {
  tool(
    'check_step',
    {
      title: 'Check a growth step with the Shield before taking it',
      description:
        "Checks a step to grow the site outside it (posting in a community, a launch, outreach, links, reviews, mass pages) before it is taken. The Shield refuses steps that get sites or accounts banned anywhere (buying or swapping links, links made by robots, the same post in many places, many AI pages that add nothing, fake reviews, posing as a customer), each with the written rule behind it: its page, the exact words, and what our weekly reading of that page found. place: a launch place id (hackernews, reddit, betalist, devhunt, g2, capterra, linkedin, google-business, …) adds that place's own written rules. A refused step risks a ban. An empty refusal only means none of those was named: the place's own rules still apply.",
    },
    {
      ...toolArgs.siteArg,
      step: z.string().min(1).max(2000).describe('The step, in plain words, like "Post our launch in 20 subreddits"'),
      place: z.string().max(60).optional().describe('Where it happens, as a launch place id, like "hackernews"'),
    },
    async ({ site, step, place }) => {
      await access(site);
      return shieldAnswer(step, place);
    },
  );
});
