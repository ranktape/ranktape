import { Hono } from 'hono';
import { z } from 'zod';
import { GUIDES } from '@ranktape/shared/src/guides';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { withCard, withPicture } from '../mcp/cards';
import { config } from '../config';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { listIntegrations } from '../revenue/integrations';
import { providerById } from '../revenue/providers';
import type { Site } from '../db/app';
import { answerFor, everyGuide, pick } from './answer';
import { guidePage, guidesPage } from './page';
import { picture, pictureBase64, shotsOf } from './pictures';

export const guideRoutes = new Hono<AppEnv>();
const DAY = 'public, max-age=300, s-maxage=3600';
guideRoutes.get('/how', (c) => c.html(guidesPage(), 200, { 'Cache-Control': DAY }));
guideRoutes.get('/how/pictures/:file', (c) => {
  const file = picture(c.req.param('file'));
  // The name is the picture's own fingerprint, so a copy is good forever.
  return file
    ? c.body(file, 200, {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      })
    : c.body(null, 404, { 'Cache-Control': 'no-store' });
});
guideRoutes.get('/how/shot/:guide/:step', (c) => {
  const shot = shotsOf(c.req.param('guide'))[Number(c.req.param('step')) - 1];
  const file = shot ? picture(shot.pic) : null;
  return file
    ? c.body(file, 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400, s-maxage=86400' })
    : c.body(null, 404, { 'Cache-Control': 'no-store' });
});
guideRoutes.get('/how/:id', (c) => {
  const g = GUIDES.find((x) => x.id === c.req.param('id'));
  return g ? c.html(guidePage(g), 200, { 'Cache-Control': DAY }) : c.redirect('/how');
});

/** What this website already has, when the question is about connecting it. */
async function already(site: Site, id: string): Promise<string | undefined> {
  if (!id.startsWith('connect-')) return undefined;
  const on = (await listIntegrations(site.id))
    .map((i) => ({ id: i.provider, name: providerById(i.provider)?.name }))
    .filter((x) => x.name);
  const same = on.find((x) => x.id === id.slice(8));
  if (same) return `${same.name} is connected to ${site.domain} already. get_setup_status says whether sales arrive.`;
  return id === 'connect-payment' && on.length
    ? `Connected to ${site.domain} already: ${on.map((x) => x.name).join(', ')}.`
    : undefined;
}

guideRoutes.get('/api/sites/:site/how', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  const asked = (c.req.query('q') ?? '').trim().slice(0, 300);
  const [g, ...also] = pick(asked);
  if (!g)
    return c.json({
      ...(asked ? { nothing_fits: asked } : {}),
      guides: everyGuide(),
      pictures: `${config.appUrl}/how`,
    });
  return c.json(answerFor(g, { site: site.domain, role, note: await already(site, g.id), also }));
});

addTools(({ tool, access, sites }) => {
  tool(
    'show_me_how',
    {
      title: 'Show how to do it in RankTape',
      description:
        "How to do something on RankTape's own screens, like connecting a payment company, inviting somebody, turning on recordings, making a tracked link or changing the dates: where to press, step by step, with the exact words on the buttons and a real picture of each screen. Covers every screen and setting. Returns the steps, a link that opens the right screen on the owner's own website and rings the button to press, and a page with all the pictures. In Claude and ChatGPT it opens a card with the pictures. With nothing asked it lists every guide.",
    },
    {
      question: z
        .string()
        .max(300)
        .optional()
        .describe('What the person wants to do, in their words, like "connect Razorpay"'),
      guide: z.string().max(60).optional().describe('A guide by its name, from an earlier answer or the list'),
      picture: z.number().int().min(1).max(9).optional().describe('Also return the picture of this step as an image'),
      ...toolArgs.siteArg,
    },
    async (a) => {
      // On their own website when it is named, or when they have only one. A guide needs none, but a name
      // that isn't theirs is refused.
      const list = a.site ? [] : await sites();
      const at = a.site || list.length === 1 ? await access(a.site) : null;
      const [g, ...also] = pick(a.question, a.guide);
      if (!g)
        return {
          ...(a.question || a.guide ? { nothing_fits: a.question ?? a.guide } : {}),
          guides: everyGuide(),
          all_with_pictures: `${new URL(answerFor(GUIDES[0]!).pictures).origin}/how`,
        };
      const shots = shotsOf(g.id);
      const answer = answerFor(g, {
        ...(at ? { site: at.site.domain, role: at.role, note: await already(at.site, g.id) } : {}),
        also,
      });
      if (a.picture) {
        const shot = shots[a.picture - 1];
        const data = shot && pictureBase64(shot.pic);
        if (!data)
          throw new ToolError(
            `Step ${a.picture} of "${g.title}" has no picture. Steps with one: ${shots.flatMap((s, i) => (s ? [i + 1] : [])).join(', ')}.`,
          );
        withPicture(answer, data);
      }
      // The first picture comes along, so the card opens with it; the card asks for the others itself.
      const first = shots.findIndex(Boolean);
      return withCard(answer, {
        says: g.steps.map((s) => s.do),
        then: g.then,
        boxes: shots.map((s) => s?.box ?? null),
        first,
        img: first >= 0 ? pictureBase64(shots[first]!.pic) : null,
      });
    },
  );
  tool(
    'guide_picture',
    {
      title: 'A picture for the guide card',
      description: "One step's picture. RankTape's guide card asks for it by itself.",
      card: true,
    },
    {
      guide: z.string().max(60).describe('The guide, by its name'),
      step: z.number().int().min(1).max(9).describe('Which step, counted from 1'),
    },
    ({ guide, step }) => {
      const shot = shotsOf(guide)[step - 1];
      const img = shot && pictureBase64(shot.pic);
      if (!img) throw new ToolError('There is no such picture.');
      return { img };
    },
  );
});
