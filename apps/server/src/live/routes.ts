import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { visitorPosition } from '@ranktape/shared';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { withoutMoney } from '../auth/guest';
import { EVENTS, query } from '../db/clickhouse';
import { anonName, faceSeed } from '../lib/names';
import { sessionTimeline } from '../analytics/sessions';
import { HttpError } from '../lib/http';
import { liveVisitOf, snapshot, subscribe, traceLive } from './live';
import { explainValue, valueModel } from './value';
import { NET_REVENUE } from '../analytics/money';
import { orElse } from '../lib/fellback';

export const liveRoutes = new Hono<AppEnv>();
/** The live views open on each site, oldest first. Calling one closes it. */
const streams = new Map<string, Set<() => void>>();
const MAX_STREAMS_PER_SITE = 50;
/**
 * No line stays open longer than this, so one nobody is reading can't sit here forever. The browser dials
 * again by itself and catches up.
 */
const LONGEST_STREAM_MS = 10 * 60_000;
/** A viewer that takes this long to accept one small message has gone. */
const WRITE_TIMEOUT_MS = 30_000;

/** Everything happening right now (one request). */
liveRoutes.get('/:site/live', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const m = valueModel(site);
  // Whoever is here with no trail is traced back to what first brought them; the answer follows on the
  // stream.
  void traceLive(site).catch(orElse(undefined, '[live] tracing where people came from', site.domain));
  return c.json({
    ...snapshot(site.id, { feed: Number(c.req.query('feed')) || 50 }),
    valueModel: { explanation: explainValue(m), moneyPages: m.moneyPages, currency: site.currency },
  });
});

/**
 * The whole visit of someone on the site right now, opened from their face: how they found the site and every
 * page so far. One visit never leaves the team, so share links can't ask for this (guest.ts).
 */
liveRoutes.get('/:site/live/visit/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const at = liveVisitOf(site.id, c.req.param('id'));
  if (!at) throw new HttpError(404, 'They have left. Their visit is under People.', 'gone');
  const t = await sessionTimeline(site, at.sessionId, at.startedAt);
  if (!t) throw new HttpError(404, 'They just arrived. Their visit shows here in a moment.', 'early');
  return c.json({ ...t, now: at.path });
});

/**
 * Live stream (Server-Sent Events) for the globe and the activity feed:
 *   snapshot (once) → visitors (changed people) · gone (left) · feed (new actions) · stats (every 5 s)
 */
liveRoutes.get('/:site/live/stream', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    const close = () => {
      if (!stream.aborted) stream.abort();
    };
    // Bun doesn't always tell the stream when someone leaves, but it always tells the request.
    c.req.raw.signal.addEventListener('abort', close, { once: true });
    const open = streams.get(site.id) ?? new Set<() => void>();
    streams.set(site.id, open);
    // The newest viewer always gets through. Past the limit the oldest line closes, and if someone is still
    // there, their browser dials again.
    for (const oldest of open) {
      if (open.size < MAX_STREAMS_PER_SITE) break;
      oldest();
      open.delete(oldest);
    }
    open.add(close);

    const queue: Array<{ event: string; data: string }> = [];
    let wake: (() => void) | null = null;
    // Share links and public dashboards see visitors, never how the owner's account is being set up, and
    // money only if the owner shows it.
    const guest = c.get('guest');
    const hidden = Boolean(guest && !guest.money);
    const clean = (x: unknown) => (hidden ? withoutMoney(x) : x);
    const unsub = subscribe(site.id, (event, data) => {
      if (guest && (event === 'setup' || event === 'grow' || event === 'ai' || event === 'private')) return;
      queue.push({ event, data: JSON.stringify(clean(data)) });
      if (queue.length > 500) queue.splice(0, queue.length - 500);
      wake?.();
    });
    stream.onAbort(() => {
      unsub();
      wake?.();
    });
    const send = async (m: { event: string; data: string }) => {
      const late = setTimeout(close, WRITE_TIMEOUT_MS);
      try {
        await stream.writeSSE(m);
      } finally {
        clearTimeout(late);
      }
    };
    try {
      await send({ event: 'snapshot', data: JSON.stringify(clean(snapshot(site.id))) });
      let lastPing = Date.now();
      const until = Date.now() + LONGEST_STREAM_MS;
      while (!stream.aborted && Date.now() < until) {
        while (queue.length && !stream.aborted) await send(queue.shift()!);
        if (Date.now() - lastPing > 15_000) {
          await send({ event: 'ping', data: String(Date.now()) });
          lastPing = Date.now();
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 5000);
        });
        wake = null;
      }
    } finally {
      unsub();
      c.req.raw.signal.removeEventListener('abort', close);
      open.delete(close);
      if (!open.size && streams.get(site.id) === open) streams.delete(site.id);
    }
  });
});

/**
 * Replay: where visits started over the last N hours (for a globe time-lapse). One point per visit, with its
 * channel, any revenue, a playful name and a face seed (the same visitor keeps both).
 */
liveRoutes.get('/:site/live/replay', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const hours = Math.min(168, Math.max(1, Number(c.req.query('hours')) || 24));
  const rows = await query<{
    v: string;
    t: number;
    country: string;
    city: string;
    lat: number;
    lon: number;
    channel: string;
    source: string;
    pv: number;
    rev: number;
  }>(
    `SELECT any(visitor_id) AS v, toUnixTimestamp64Milli(min(ts)) AS t, any(country) AS country, any(city) AS city, any(lat) AS lat, any(lon) AS lon,
            any(channel) AS channel, any(source) AS source, countIf(type = 'pageview') AS pv, round(${NET_REVENUE}, 2) AS rev
     FROM ${EVENTS} WHERE site_id = {site:String} AND ts > now() - toIntervalHour({hours:UInt32})
     GROUP BY session_id HAVING pv > 0 ORDER BY t LIMIT 5000`,
    { site: site.id, hours },
  );
  return c.json({
    hours,
    points: rows.map((r) => {
      const pos = visitorPosition(r.country, r.lat, r.lon);
      const n = anonName(r.v);
      return {
        t: r.t,
        lat: pos?.[0] ?? null,
        lon: pos?.[1] ?? null,
        country: r.country,
        city: r.city,
        channel: r.channel,
        source: r.source,
        pages: r.pv,
        revenue: r.rev,
        hue: n.hue,
        name: n.name,
        f: faceSeed(r.v),
      };
    }),
  });
});
