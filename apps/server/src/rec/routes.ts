import { Hono } from 'hono';
import type { AppEnv } from '../auth/middleware';
import { siteAccess } from '../auth/middleware';
import { updateSite } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { roomIsShort } from '../ops/room';
import { boxesOf, cleanRecPatch, KEEP_DAYS, partsOf, recordedVisits, recUsage, REC_DEFAULTS } from './rec';

/**
 * The owner's side of sealed recordings. Only the team: a share link or a public dashboard never reaches
 * these (auth/guest.ts lets guests read totals only). What comes back is still locked: the owner's browser
 * opens it.
 */
export const recRoutes = new Hono<AppEnv>();

const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;

recRoutes.get('/:site/recordings', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const asked = (c.req.query('sessions') ?? '')
    .split(',')
    .filter((s) => SESSION_RE.test(s))
    .slice(0, 200);
  const r = site.settings.rec;
  const [visits, usage] = await Promise.all([
    recordedVisits(site, { sessions: asked, limit: Number(c.req.query('limit')) || 50 }),
    asked.length ? null : recUsage(site),
  ]);
  return c.json({
    settings: {
      on: Boolean(r?.on),
      key: r?.key ?? '',
      keySince: r?.keySince ?? 0,
      rate: r?.rate ?? REC_DEFAULTS.rate,
      text: r?.text ?? REC_DEFAULTS.text,
    },
    keepDays: KEEP_DAYS,
    usage,
    waiting: roomIsShort(),
    visits,
  });
});

recRoutes.put('/:site/recordings', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  let rec;
  try {
    rec = cleanRecPatch(await readJson(c), site.settings.rec);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const next = await updateSite(site.id, { settings: { ...site.settings, rec } });
  return c.json({ settings: next.settings.rec });
});

recRoutes.get('/:site/recordings/:session', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const session = c.req.param('session');
  if (!SESSION_RE.test(session)) throw new HttpError(404, 'Recording not found');
  return c.json({ parts: await partsOf(site, session) });
});

recRoutes.get('/:site/recordings/:session/:part', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const session = c.req.param('session');
  if (!SESSION_RE.test(session)) throw new HttpError(404, 'Recording not found');
  return c.json({ boxes: await boxesOf(site, session, c.req.param('part')) }, 200, {
    'Cache-Control': 'private, max-age=20',
  });
});
