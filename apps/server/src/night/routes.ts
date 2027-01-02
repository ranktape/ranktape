import { Hono } from 'hono';
import { ctx } from '../api/routes';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { answerNight, nightView, saveLine } from './night';

/** The one thing the night crew left for this morning, and the owner's answer to it (night.ts). */
export const nightRoutes = new Hono<AppEnv>();

nightRoutes.get('/:site/night', async (c) => {
  const { site } = await ctx(c);
  return c.json(await nightView(site));
});

const ANSWERS = new Set(['done', 'ai', 'no']);

nightRoutes.post('/:site/night/answer', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ day?: unknown; answer?: unknown; proof?: unknown }>(c);
  if (typeof body?.day !== 'string' || typeof body.answer !== 'string' || !ANSWERS.has(body.answer))
    throw new HttpError(400, 'Say which morning, and done, ai or no.');
  try {
    await answerNight(site, body.day, body.answer as 'done', {
      proof: typeof body.proof === 'string' ? body.proof : undefined,
    });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  return c.json(await nightView(site));
});

/** What the product does that the others don't, in the owner's words. Asked once, used in every message after. */
nightRoutes.post('/:site/night/line', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const line = (await readJson<{ line?: unknown }>(c))?.line;
  if (typeof line !== 'string' || line.trim().length < 3)
    throw new HttpError(400, "A few words are enough: what does yours do that the others don't?");
  await saveLine(site, line);
  return c.json(await nightView(site));
});
