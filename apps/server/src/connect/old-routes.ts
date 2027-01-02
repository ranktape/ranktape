import { Hono } from 'hono';
import { oldTool, sumOld } from '@ranktape/shared/src/old/days';
import { personOnly, siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { bucketKeys, resolvePeriod } from '../api/period';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';
import { dropOld, keepOld, oldNumbers } from './old';

/**
 * Old numbers, for the team's own screens only. Google's rules let us show an owner their Analytics and pass
 * it to nobody else, so a shared page, a key and a connected AI are all refused here, and no other address
 * has these numbers.
 */
export const oldRoutes = new Hono<AppEnv>();

const tool = (c: Ctx) => {
  const t = oldTool(c.req.param('tool') ?? '');
  if (!t) throw new HttpError(404, "We can't read files from that one yet.");
  return t;
};

oldRoutes.get('/:site/old', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  personOnly(c, 'see the numbers other tools counted');
  const q = c.req.query();
  const days = bucketKeys({
    ...resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to }),
    interval: 'day',
  });
  return c.json({ old: await oldNumbers(site, days[0]!, days[days.length - 1]!) });
});

/** The largest honest answer: sixteen years of days with large numbers in them. */
const MOST_BYTES = 700_000;

oldRoutes.put('/:site/old/:tool', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'owner');
  personOnly(c, 'bring old numbers in');
  const t = tool(c);
  if (!limits.heavy.take(`old:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  const body = await readJson<{ days?: unknown }>(c, MOST_BYTES);
  const kept = await keepOld(site, t.id, body?.days);
  if (!kept) throw new HttpError(400, "These numbers don't look right, so nothing was saved.");
  if (!kept.length) throw new HttpError(400, 'There is no finished day in this file.');
  publish(site.id, 'grow', { type: 'connect', id: t.id });
  return c.json({ tool: t.id, ...sumOld(kept) });
});

oldRoutes.delete('/:site/old/:tool', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'owner');
  personOnly(c, 'remove old numbers');
  const t = tool(c);
  await dropOld(site, t.id);
  publish(site.id, 'grow', { type: 'connect', id: t.id });
  return c.json({ ok: true });
});
