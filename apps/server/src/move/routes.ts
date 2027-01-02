import { Hono } from 'hono';
import { personOnly, siteAccess, type AppEnv } from '../auth/middleware';
import { getSite, type Site } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { RateLimiter } from '../lib/ratelimit';
import { activeJob, defineJob, enqueue, jobOf } from '../ops/queue';
import { makeTicket, pack, packed, readTicket } from './pack';
import { bring, broughtBefore, MoveError, readLink, type Progress } from './unpack';

/**
 * Taking a website along to another RankTape, and bringing one here (pack.ts, unpack.ts). Both are an owner's
 * own press.
 */
export const moveRoutes = new Hono<AppEnv>();
const tickets = new RateLimiter(5, 1 / 60);
const tries = new RateLimiter(5, 1 / 60);

defineJob<{ site: string; link: string }>('bring-site', {
  concurrency: 1,
  maxTries: 3,
  leaseMs: 120_000,
  timeoutMs: 6 * 3_600_000,
  async run(job, ctx) {
    const site = getSite(job.payload.site);
    if (!site) return;
    try {
      await bring(site, job.payload.link, (p) => ctx.progress(p), ctx.signal);
    } catch (e) {
      // Trying again wouldn't change it: it is said on the screen, and the job is over.
      if (!(e instanceof MoveError)) throw e;
      ctx.progress({ stopped: e.message });
    }
  },
});

const jobId = (site: Site) => `bring:${site.id}`;

moveRoutes.post('/:site/along/link', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'owner');
  const user = personOnly(c, 'take a website along');
  if (!tickets.take(site.id)) throw new HttpError(429, 'The link before this one still works. Try again in a minute.');
  return c.json(await makeTicket(site, user.id), 201);
});

/** How far it is, for the screen. */
moveRoutes.get('/:site/along', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const [done, going] = await Promise.all([broughtBefore(site.id), activeJob(jobId(site))]);
  if (done)
    return c.json({ state: 'here', from: done.from, at: done.at, events: done.counts.events ?? 0, here: done.here });
  const job = going ?? (await jobOf(jobId(site)));
  const p = job?.progress as (Progress & { stopped?: string }) | null | undefined;
  if (!job) return c.json({ state: 'none' });
  if (p?.stopped) return c.json({ state: 'stopped', why: p.stopped });
  if (job.state === 'failed')
    return c.json({ state: 'stopped', why: job.error || "It didn't work. Nothing was changed: try again." });
  return c.json({ state: 'coming', rows: p?.rows ?? 0, of: p?.of ?? 0, again: job.tries > 1 });
});

moveRoutes.post('/:site/along', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'owner');
  personOnly(c, 'bring a website here');
  if (!tries.take(site.id)) throw new HttpError(429, 'A moment, please.');
  const body = await readJson<{ link?: unknown }>(c);
  let link: URL;
  try {
    link = readLink(String(body?.link ?? ''));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const before = await broughtBefore(site.id);
  if (before) throw new HttpError(409, `Everything from ${before.from} is here already.`);
  const { added } = await enqueue('bring-site', {
    id: jobId(site),
    siteId: site.id,
    payload: { site: site.id, link: link.href },
  });
  if (!added) throw new HttpError(409, 'It is on its way already.');
  return c.json({ state: 'coming', rows: 0, of: 0 }, 202);
});

/**
 * What the other RankTape reads. The link is the key: it was made by the owner, it is good for a day, and
 * only for this website.
 */
export const moveDoor = new Hono<AppEnv>();
const reading = new Set<string>();
moveDoor.get('/:token', async (c) => {
  const t = await readTicket(c.req.param('token'));
  if (!t) throw new HttpError(404, 'This link has run out.');
  if (reading.has(t.site.id)) throw new HttpError(429, 'This website is being read already.');
  reading.add(t.site.id);
  const watched = (async function* () {
    try {
      yield* pack(t.site, t.id);
    } finally {
      reading.delete(t.site.id);
    }
  })();
  // The first line is made before the answer starts: when that fails it is said, and whoever hangs up always
  // ends the reading.
  const first = await watched.next();
  return new Response(packed(watched, first.done ? [] : [first.value]), {
    headers: {
      'content-type': 'application/gzip',
      'content-disposition': `attachment; filename="${t.site.domain}.ranktape.gz"`,
      'cache-control': 'private, no-store',
    },
  });
});
