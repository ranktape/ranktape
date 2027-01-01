import { Hono } from 'hono';
import { ctx } from '../api/routes';
import { breakdown, countedBefore, firstVisitAt, SESSION_DIMS, type Dimension } from '../api/stats';
import type { AppEnv, Ctx } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { command, EVENTS, SET_ASIDE, SIGNALS, WAITING } from '../db/clickhouse';
import { places } from './places';
import { climb, platforms, rings } from './standing';
import { forgetUser, userKeysOf } from '../ingest/identity';
import { forgetRecordings } from '../rec/rec';
import { moneyPath } from './found';
import {
  cleanSteps,
  deleteFunnel,
  funnelDropoff,
  listFunnels,
  runFunnel,
  saveFunnel,
  type FunnelWindow,
} from './funnels';
import { checkGoal, createGoal, deleteGoal, goalStats, seenEvents, seenPages, suggestGoals, updateGoal } from './goals';
import { flow, rhythm } from './flow';
import { journeys } from './journeys';
import { addNote, deleteNote, listNotes, updateNote } from './notes';
import { retention } from './retention';
import { stories } from './stories';
import { asked, freshAnswer } from '../api/fresh';
import { deleteSegment, listSegments, saveSegment } from './segments';
import {
  listSessions,
  sessionTimeline,
  verdictMix,
  visitorProfile,
  type SessionHas,
  type SessionSort,
} from './sessions';
import { orElse } from '../lib/fellback';
import { robotsOf, theseArePeople } from '../robots/keepout';

function who(c: Ctx): string | null {
  const p = c.get('principal');
  return p?.kind === 'user' ? p.user.id : p?.kind === 'oauth' ? p.grant.userId : null;
}

async function wrap<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}

export const analyticsRoutes = new Hono<AppEnv>();

analyticsRoutes.get('/:site/goals', async (c) => {
  const x = await ctx(c);
  const [stats, suggestions] = await Promise.all([
    goalStats(x.site, x.period, x.filters, { compare: c.req.query('compare') === '1' }),
    suggestGoals(x.site),
  ]);
  return c.json({ ...stats, suggestions });
});
analyticsRoutes.get('/:site/goals/options', async (c) => {
  const x = await ctx(c);
  const [events, pages] = await Promise.all([seenEvents(x.site), seenPages(x.site)]);
  return c.json({ events, pages });
});
analyticsRoutes.post('/:site/goals', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson(c);
  const goal = await wrap(() => createGoal(x.site, body ?? {}, who(c)));
  return c.json(
    { ...goal, check: await checkGoal(x.site, goal).catch(orElse(null, '[goals] checking a new goal', x.site.domain)) },
    201,
  );
});
analyticsRoutes.patch('/:site/goals/:id', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson(c);
  const goal = await wrap(() => updateGoal(x.site.id, c.req.param('id'), body ?? {}));
  return c.json({
    ...goal,
    check: await checkGoal(x.site, goal).catch(orElse(null, '[goals] checking a changed goal', x.site.domain)),
  });
});
analyticsRoutes.delete('/:site/goals/:id', async (c) => {
  const x = await ctx(c, 'member');
  await deleteGoal(x.site.id, c.req.param('id'));
  return c.json({ ok: true });
});

analyticsRoutes.get('/:site/funnels', async (c) => c.json(await listFunnels((await ctx(c)).site.id)));
analyticsRoutes.get('/:site/funnels/found', async (c) =>
  c.json({ steps: await moneyPath((await ctx(c)).site), window: '30d' }),
);
analyticsRoutes.post('/:site/funnels', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson<{ name?: string; steps: unknown; window?: FunnelWindow }>(c);
  return c.json(await wrap(() => saveFunnel(x.site, body ?? { steps: [] }, who(c))), 201);
});
analyticsRoutes.delete('/:site/funnels/:id', async (c) => {
  const x = await ctx(c, 'member');
  await deleteFunnel(x.site.id, c.req.param('id'));
  return c.json({ ok: true });
});
analyticsRoutes.post('/:site/funnels/run', async (c) => {
  const x = await ctx(c);
  const body = await readJson<{
    id?: string;
    steps?: unknown;
    window?: FunnelWindow;
    breakdown?: string;
    dropoffAt?: number;
  }>(c);
  const saved = body?.id ? (await listFunnels(x.site.id)).find((f) => f.id === body.id) : undefined;
  const steps = saved?.steps ?? (await wrap(() => cleanSteps(body?.steps)));
  const w = body?.window ?? saved?.window ?? 'session';
  try {
    if (body?.dropoffAt) return c.json(await funnelDropoff(x.site, x.period, x.filters, steps, w, body.dropoffAt));
    return c.json(await runFunnel(x.site, x.period, x.filters, steps, w, body?.breakdown));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

analyticsRoutes.get('/:site/journeys', async (c) => {
  const x = await ctx(c);
  return c.json(
    await journeys(x.site, x.period, x.filters, {
      from: c.req.query('start') || undefined,
      backwards: c.req.query('direction') === 'back',
      steps: Number(c.req.query('steps')) || undefined,
      width: Number(c.req.query('width')) || undefined,
    }),
  );
});

analyticsRoutes.get('/:site/flow', async (c) => {
  const x = await ctx(c);
  return c.json(await flow(x.site, x.period, x.filters, Number(c.req.query('width')) || undefined));
});

analyticsRoutes.get('/:site/rhythm', async (c) => {
  const x = await ctx(c);
  return c.json(await rhythm(x.site, x.period, x.filters));
});

analyticsRoutes.get('/:site/places', async (c) => {
  const x = await ctx(c);
  return c.json({
    places: await freshAnswer(x.site.id, asked(c, x.period), () => places(x.site, x.period, x.filters)),
  });
});

analyticsRoutes.get('/:site/platforms', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => platforms(x.site, x.period, x.filters)));
});

analyticsRoutes.get('/:site/standing', async (c) => {
  const x = await ctx(c);
  const guest = Boolean(c.get('guest'));
  const [road, round] = await Promise.all([
    freshAnswer(x.site.id, asked(c, x.period), () => climb(x.site, x.period), 60_000),
    guest ? null : rings(x.site),
  ]);
  return c.json({ climb: road, rings: round });
});

analyticsRoutes.get('/:site/sessions', async (c) => {
  const x = await ctx(c);
  return c.json(
    await freshAnswer(x.site.id, asked(c, x.period), () =>
      listSessions(x.site, x.period, x.filters, {
        sort: (c.req.query('sort') as SessionSort) || 'recent',
        has: (c.req.query('has') as SessionHas) || undefined,
        limit: Number(c.req.query('limit')) || 50,
        offset: Number(c.req.query('offset')) || 0,
        visitor: c.req.query('visitor') || undefined,
        verdict: c.req.query('verdict') || undefined,
      }),
    ),
  );
});
analyticsRoutes.get('/:site/verdicts', async (c) => {
  const x = await ctx(c);
  const mix = async () => {
    const held =
      c.req.query('compare') === '1' && countedBefore(await firstVisitAt(x.site), x.period)
        ? { from: x.period.prevFrom, to: x.period.prevTo }
        : undefined;
    return verdictMix(x.site, x.period, x.filters, held);
  };
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), mix));
});
analyticsRoutes.get('/:site/sessions/:id', async (c) => {
  const x = await ctx(c);
  const t = await sessionTimeline(x.site, c.req.param('id'), Number(c.req.query('at')) || undefined);
  if (!t) throw new HttpError(404, 'Visit not found');
  return c.json(t);
});
analyticsRoutes.get('/:site/visitors/:id', async (c) => {
  const x = await ctx(c);
  const id = c.req.param('id');
  let v = null;
  if (!id.startsWith('user:')) v = await visitorProfile(x.site, { visitorId: id });
  else for (const key of await userKeysOf(id.slice(5))) if ((v = await visitorProfile(x.site, { userId: key }))) break;
  if (!v) throw new HttpError(404, 'Visitor not found');
  return c.json(v);
});
analyticsRoutes.delete('/:site/visitors/:id', async (c) => {
  const x = await ctx(c, 'admin');
  const id = c.req.param('id');
  const keys = id.startsWith('user:') ? await userKeysOf(id.slice(5)) : [];
  const ids = id.startsWith('user:')
    ? [...new Set((await Promise.all(keys.map((k) => forgetUser(x.site.id, k)))).flat())]
    : [id];
  const params = { site: x.site.id, ids, uids: keys };
  await command(
    `DELETE FROM ${EVENTS} WHERE site_id = {site:String} AND (visitor_id IN {ids:Array(String)} OR (user_id != '' AND user_id IN {uids:Array(String)}))`,
    params,
  );
  await command(`DELETE FROM ${SIGNALS} WHERE site_id = {site:String} AND visitor_id IN {ids:Array(String)}`, params);
  await command(
    `DELETE FROM ${SET_ASIDE} WHERE site_id = {site:String} AND JSONExtractString(was, 'visitor_id') IN {ids:Array(String)}`,
    params,
  );
  await command(`DELETE FROM ${WAITING} WHERE site_id = {site:String} AND visitor_id IN {ids:Array(String)}`, params);
  await forgetRecordings(x.site.id, ids);
  return c.json({ ok: true, deletedVisitorIds: ids.length });
});

analyticsRoutes.get('/:site/robots', async (c) => {
  const x = await ctx(c);
  return c.json(
    await freshAnswer(x.site.id, asked(c, x.period), () =>
      robotsOf(x.site.id, x.period.from.getTime(), x.period.to.getTime()),
    ),
  );
});
analyticsRoutes.post('/:site/robots/people', async (c) => {
  const x = await ctx(c, 'member');
  const ids = ((await readJson<{ ids?: unknown }>(c))?.ids ?? []) as unknown;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some((i) => typeof i !== 'string'))
    throw new HttpError(400, 'Say which robot: pass its ids.');
  const visits = await theseArePeople(x.site.id, ids as string[], who(c) ?? 'key');
  if (!visits) throw new HttpError(404, 'That robot is not set aside any more.');
  return c.json({ visits });
});

analyticsRoutes.get('/:site/stories', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => stories(x.site, x.period), 10 * 60_000));
});

analyticsRoutes.get('/:site/retention', async (c) => {
  const x = await ctx(c);
  return c.json(await retention(x.site, Number(c.req.query('weeks')) || 8));
});

analyticsRoutes.get('/:site/notes', async (c) => {
  const x = await ctx(c);
  return c.json(await listNotes(x.site.id, x.period.from.getTime(), x.period.to.getTime()));
});
analyticsRoutes.post('/:site/notes', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson<{ text: string; ts?: number }>(c);
  return c.json(await wrap(() => addNote(x.site, { text: body?.text ?? '', ts: body?.ts }, who(c))), 201);
});
analyticsRoutes.patch('/:site/notes/:id', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson<{ text?: string; ts?: number }>(c);
  return c.json(await wrap(() => updateNote(x.site.id, c.req.param('id'), body ?? {})));
});
analyticsRoutes.delete('/:site/notes/:id', async (c) => {
  const x = await ctx(c, 'member');
  await deleteNote(x.site.id, c.req.param('id'));
  return c.json({ ok: true });
});

analyticsRoutes.get('/:site/segments', async (c) => c.json(await listSegments((await ctx(c)).site.id)));
analyticsRoutes.post('/:site/segments', async (c) => {
  const x = await ctx(c, 'member');
  const body = await readJson<{ name?: string; filters?: unknown }>(c);
  return c.json(await wrap(() => saveSegment(x.site, body ?? {}, who(c))), 201);
});
analyticsRoutes.delete('/:site/segments/:id', async (c) => {
  const x = await ctx(c, 'member');
  await deleteSegment(x.site.id, c.req.param('id'));
  return c.json({ ok: true });
});

function csvCell(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = Array.isArray(v) ? v.join(' > ') : v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]!);
  return [cols.join(','), ...rows.map((r) => cols.map((k) => csvCell(r[k])).join(','))].join('\n') + '\n';
}

analyticsRoutes.get('/:site/export.csv', async (c) => {
  const x = await ctx(c);
  const dim = (c.req.query('dim') || 'channel') as Dimension;
  if (![...SESSION_DIMS, 'page', 'event', 'sessions'].includes(dim)) throw new HttpError(400, 'Unknown dimension');
  const rows =
    (dim as string) === 'sessions'
      ? (await listSessions(x.site, x.period, x.filters, { limit: 200, earlier: false })).sessions
      : await breakdown(x.site, x.period, x.filters, dim, 200);
  return c.body(toCsv(rows as unknown as Array<Record<string, unknown>>), 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${x.site.domain}-${dim}-${x.period.key}.csv"`,
  });
});
