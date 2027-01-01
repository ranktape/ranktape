import { Hono } from 'hono';
import { siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { HttpError } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { checkReadiness } from '../growth/readiness';
import { isNamed } from '../db/app';
import * as indexnow from '../growth/indexnow';
import { listNotes } from '../analytics/notes';
import { deploysBetween } from '../grow/deploys';
import { directSplit } from './direct';
import { awayFor, noteLook } from './away';
import { DEMO_EMAIL } from '../auth/accounts';
import { asked, freshAnswer } from './fresh';
import { insights } from './insights';
import { normal } from './normal';
import { forecast } from './forecast';
import { receiptOf } from '../ingest/receipt';
import { receiptFor } from '../notice/notice';
import { resolvePeriod } from './period';
import {
  SESSION_DIMS,
  aiCrawlers,
  behavior,
  breakdown,
  compared,
  eventProps,
  overview,
  propBreakdown,
  readFilters,
  realtime,
  timeseries,
  type Dimension,
} from './stats';

export async function ctx(c: Ctx, min: 'viewer' | 'member' | 'admin' = 'viewer') {
  const { site, role } = await siteAccess(c, c.req.param('site')!, min);
  const q = c.req.query() as Record<string, string>;
  return {
    site,
    role,
    filters: readFilters(q),
    period: resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to }),
  };
}

export const statsRoutes = new Hono<AppEnv>();

statsRoutes.get('/:site/overview', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => overview(x.site, x.period, x.filters)));
});

statsRoutes.get('/:site/timeseries', async (c) => {
  const x = await ctx(c);
  const ts = await freshAnswer(x.site.id, asked(c, x.period), () =>
    timeseries(x.site, x.period, x.filters, {
      compare: c.req.query('compare') === '1',
      spikes: c.req.query('spikes') === '1',
      buyers: c.req.query('buyers') === '1',
    }),
  );
  const guest = Boolean(c.get('guest'));
  const buyers = guest && ts.buyers ? ts.buyers.map(({ s: _s, p: _p, tx: _tx, ...b }) => b) : ts.buyers;
  const [from, to] = [x.period.from.getTime(), x.period.to.getTime()];
  const [notes, releases] = guest
    ? [[], []]
    : await Promise.all([listNotes(x.site.id, from, to), deploysBetween(x.site.id, from, to)]);
  return c.json({ ...ts, ...(buyers ? { buyers } : {}), notes, ...(releases.length ? { releases } : {}) });
});

statsRoutes.get('/:site/normal', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => normal(x.site, x.period, x.filters), 60_000));
});

statsRoutes.get('/:site/forecast', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c), () => forecast(x.site, x.filters), 10 * 60_000));
});

statsRoutes.get('/:site/receipt', async (c) => {
  const x = await ctx(c);
  return c.json(
    await freshAnswer(x.site.id, asked(c, x.period), () =>
      receiptOf(x.site.id, x.period.from.getTime(), x.period.to.getTime()),
    ),
  );
});

statsRoutes.get('/:site/direct', async (c) => {
  const x = await ctx(c);
  return c.json(await directSplit(x.site, x.period, x.filters));
});

statsRoutes.get('/:site/away', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site')!, 'viewer');
  const p = c.get('principal');
  if (c.get('guest') || p?.kind !== 'user' || p.user.email === DEMO_EMAIL) return c.json(null);
  return c.json(await awayFor(site, await noteLook(p.user.id, site.id)));
});

statsRoutes.get('/:site/breakdown', async (c) => {
  const x = await ctx(c);
  const dim = (c.req.query('dim') || 'channel') as Dimension | 'prop';
  const limit = Number(c.req.query('limit') || 20);
  if (dim === 'prop') {
    const event = c.req.query('event');
    const key = c.req.query('key');
    if (!event) throw new HttpError(400, 'Add ?event=EventName');
    if (!key) return c.json(await eventProps(x.site, x.period, event));
    return c.json(await propBreakdown(x.site, x.period, x.filters, event, key, limit));
  }
  if (![...SESSION_DIMS, 'page', 'event'].includes(dim)) throw new HttpError(400, 'Unknown dimension');
  const rows = c.req.query('compare') === '1' ? compared : breakdown;
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => rows(x.site, x.period, x.filters, dim, limit)));
});

statsRoutes.get('/:site/behavior', async (c) => {
  const x = await ctx(c);
  return c.json(await behavior(x.site, x.period, x.filters));
});

statsRoutes.get('/:site/insights', async (c) => {
  const x = await ctx(c);
  return c.json(await insights(x.site, x.period, x.filters));
});

statsRoutes.get('/:site/noticed/:id', async (c) => {
  const x = await ctx(c);
  const r = await receiptFor(x.site.id, c.req.param('id'));
  if (!r) throw new HttpError(404, 'No such finding');
  return c.json(r);
});

statsRoutes.get('/:site/realtime', async (c) => {
  const x = await ctx(c);
  return c.json(await realtime(x.site));
});

statsRoutes.get('/:site/ai-crawlers', async (c) => {
  const x = await ctx(c);
  return c.json(await aiCrawlers(x.site, x.period));
});

statsRoutes.get('/:site/readiness', async (c) => {
  const { site } = await ctx(c);
  if (!limits.heavy.take('readiness:' + site.id))
    throw new HttpError(429, 'Please wait a minute before checking again.');
  const target = c.req.query('url') || `https://${site.domain}`;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//.test(target) ? target : `https://${target}`);
  } catch {
    throw new HttpError(400, 'That does not look like a web address');
  }
  const host = u.hostname.replace(/^www\./, '');
  const devLocal = process.env.ALLOW_PRIVATE_FETCH === '1' && /^(localhost|127\.0\.0\.1)$/.test(host);
  if (!devLocal && !isNamed(site, host) && !host.endsWith('.' + site.domain)) {
    throw new HttpError(400, `You can only check ${site.domain} from this site's dashboard.`);
  }
  try {
    return c.json(await checkReadiness(u.toString()));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

statsRoutes.get('/:site/indexnow', async (c) => c.json(await indexnow.status((await ctx(c)).site)));
statsRoutes.post('/:site/indexnow/key', async (c) => c.json(await indexnow.ensureKey((await ctx(c, 'admin')).site)));
statsRoutes.post('/:site/indexnow/verify', async (c) => c.json(await indexnow.verify((await ctx(c, 'admin')).site)));
statsRoutes.post('/:site/indexnow/resubmit', async (c) =>
  c.json(await indexnow.resubmitAll((await ctx(c, 'member')).site)),
);
