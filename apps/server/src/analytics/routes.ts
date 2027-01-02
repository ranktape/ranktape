import { Hono } from 'hono';
import { ctx } from '../api/routes';
import { breakdown, countedBefore, firstVisitAt, SESSION_DIMS, type Dimension } from '../api/stats';
import type { AppEnv, Ctx } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { places } from './places';
import { climb, platforms, rings } from './standing';
import { userKeysOf } from '../ingest/identity';
import { purgePerson } from '../sites/purge';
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

/** Runs a save; a bad request (a wrong name, a missing step) becomes a 400 with its message. */
async function wrap<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}

export const analyticsRoutes = new Hono<AppEnv>();

// goals
analyticsRoutes.get('/:site/goals', async (c) => {
  const x = await ctx(c);
  const [stats, suggestions] = await Promise.all([
    goalStats(x.site, x.period, x.filters, { compare: c.req.query('compare') === '1' }),
    suggestGoals(x.site),
  ]);
  return c.json({ ...stats, suggestions });
});
/** What a goal can match: the events and pages that really happened in the last 90 days, with how often. */
analyticsRoutes.get('/:site/goals/options', async (c) => {
  const x = await ctx(c);
  const [events, pages] = await Promise.all([seenEvents(x.site), seenPages(x.site)]);
  return c.json({ events, pages });
});
// Each answer says whether the goal has ever happened, and what was probably meant if not ("sinnup" →
// "signup").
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

// funnels
analyticsRoutes.get('/:site/funnels', async (c) => c.json(await listFunnels((await ctx(c)).site.id)));
/**
 * The way from a visit to the money, found by itself (found.ts). `steps` is null until something after a
 * visit happened.
 */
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
/** Run a funnel: saved (id) or ad-hoc (steps). Optional breakdown and window. */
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

// journeys
analyticsRoutes.get('/:site/journeys', async (c) => {
  const x = await ctx(c);
  return c.json(
    await journeys(x.site, x.period, x.filters, {
      // 'start', not 'from': 'from' is the custom date range.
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

// places: where people came from, for the Earth on the dashboard
analyticsRoutes.get('/:site/places', async (c) => {
  const x = await ctx(c);
  // One person by one is a costly read on a big site: one answer per version of its data, whoever asks.
  return c.json({
    places: await freshAnswer(x.site.id, asked(c, x.period), () => places(x.site, x.period, x.filters)),
  });
});

// where the site stands (standing.ts)

analyticsRoutes.get('/:site/platforms', async (c) => {
  const x = await ctx(c);
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => platforms(x.site, x.period, x.filters)));
});

/** The climb is Google's numbers, two days old when they arrive; the rings change when a test runs. */
analyticsRoutes.get('/:site/standing', async (c) => {
  const x = await ctx(c);
  const guest = Boolean(c.get('guest'));
  const [road, round] = await Promise.all([
    freshAnswer(x.site.id, asked(c, x.period), () => climb(x.site, x.period), 60_000),
    guest ? null : rings(x.site),
  ]);
  return c.json({ climb: road, rings: round });
});

// sessions & visitors
analyticsRoutes.get('/:site/sessions', async (c) => {
  const x = await ctx(c);
  // One answer per version of the site's data, however many open dashboards ask (Home asks every 30 seconds).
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
/**
 * How visits went: how many got each word (bought, got stuck, hesitated, read…). `compare=1`: and how many
 * before.
 */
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
/** A privacy request. A person is named by their fingerprint (from the dashboard) or by the app's own user id. */
analyticsRoutes.delete('/:site/visitors/:id', async (c) => {
  const x = await ctx(c, 'admin');
  return c.json({ ok: true, deletedVisitorIds: await purgePerson(x.site.id, c.req.param('id')) });
});

/** One robot under many names (robots/keepout.ts): what was taken out of these dates' numbers, and why. */
analyticsRoutes.get('/:site/robots', async (c) => {
  const x = await ctx(c);
  return c.json(
    await freshAnswer(x.site.id, asked(c, x.period), () =>
      robotsOf(x.site.id, x.period.from.getTime(), x.period.to.getTime()),
    ),
  );
});
/** "These are people": back into every number, as they were, and never taken out again. */
analyticsRoutes.post('/:site/robots/people', async (c) => {
  const x = await ctx(c, 'member');
  const ids = ((await readJson<{ ids?: unknown }>(c))?.ids ?? []) as unknown;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some((i) => typeof i !== 'string'))
    throw new HttpError(400, 'Say which robot: pass its ids.');
  const visits = await theseArePeople(x.site.id, ids as string[], who(c) ?? 'key');
  if (!visits) throw new HttpError(404, 'That robot is not set aside any more.');
  return c.json({ visits });
});

/** What people came for, where they got stuck, and the first-day action that brings them back (stories.ts). */
analyticsRoutes.get('/:site/stories', async (c) => {
  const x = await ctx(c);
  // Many questions, none read to the second: worked out again at most every ten minutes on a busy site.
  return c.json(await freshAnswer(x.site.id, asked(c, x.period), () => stories(x.site, x.period), 10 * 60_000));
});

analyticsRoutes.get('/:site/retention', async (c) => {
  const x = await ctx(c);
  return c.json(await retention(x.site, Number(c.req.query('weeks')) || 8));
});

// notes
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

// segments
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

// export
function csvCell(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = Array.isArray(v) ? v.join(' > ') : v === null || v === undefined ? '' : String(v);
  // Stop spreadsheet formula injection from visitor-controlled text (paths, UTM values).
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
