import { TAG_FILE } from '@ranktape/shared/src/install-guides';
import { clientReportRoutes, openReportRoutes, reportHead } from './reports/client-routes';
import { attributionRoutes } from './attribution/routes';
import { kindOf, lagMs, stoodStill, working } from './lib/load';
import { remember, savedBefore, takenRecently } from './ingest/dedup';
import { withoutMoney } from './auth/guest';
import { dataChanged } from './api/fresh';
import { botRoutes, noteRender } from './ingest/bots';
import { timingSafeEqual } from 'node:crypto';
import { CLI_FILE, cliCommand, cliRun } from './lib/cli';
import { askedForFile, cameTo, movedPage } from './lib/address';
import { noteTestVisit } from './setup/first-visit';
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { serveStatic } from 'hono/bun';
import { wordpressZip } from './setup/wordpress';
import { compress } from 'hono/compress';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config';
import {
  arrivalBuffer,
  clickBuffer,
  eventBuffer,
  hitNumberBuffer,
  lastSaveMs,
  lostRows,
  pendingRows,
  query,
  reads,
  savesStuckMs,
  signalBuffer,
  sqlMistakes,
  visitBalance,
} from './db/clickhouse';
import { asking, TooBusy } from './db/line';
import { db, getSite, hostAllowed } from './db/app';
import { personWaits } from './db/sql';
import { processHit, robotAfterAll, sessions } from './ingest/collect';
import { foundAlone } from './robots/keepout';
import { ledger, type Outcome } from './ingest/ledger';
import { sessionUser } from './auth/accounts';
import { authenticate, SESSION_COOKIE, type AppEnv, type Ctx } from './auth/middleware';
import { authRoutes, DEMO_EMAIL } from './auth/routes';
import { signInRoutes } from './auth/sign-in-routes';
import { teamRoutes } from './auth/team-routes';
import { oauthRoutes, wellKnownRoutes } from './auth/oauth';
import { siteRoutes } from './sites/routes';
import { setupRoutes } from './setup/routes';
import { statsRoutes } from './api/routes';
import { analyticsRoutes } from './analytics/routes';
import { noteFound } from './analytics/found';
import { linkRoutes } from './links/routes';
import { handleRedirect } from './links/redirect';
import * as live from './live/live';
import { liveRoutes } from './live/routes';
import { EXTRAS_HEADERS, widgetPublic, widgetRoutes } from './widget/routes';
import { recRoutes } from './rec/routes';
import { keyRoutes, siteKeyRoutes } from './rec/keys';
import { isOwner } from './ops/keys';
import { serverPage } from './legal/server';
import { areaRoutes } from './areas/routes';
import { MAX_BOX_BYTES, takeBox } from './rec/rec';
import { extrasFor } from './widget/widget';
import { revenueRoutes, webhookRoutes } from './revenue/routes';
import { alertRoutes } from './alerts/routes';
import { gscRoutes } from './gsc/routes';
import { siftRoutes } from './gsc/sift-routes';
import { auditRoutes } from './audit/routes';
import { noteHit, proxyForHost, type ProxyDomain } from './proxy/proxy';
import { proxyRoutes } from './proxy/routes';
import { sourceRoutes } from './analytics/source-routes';
import { viewData, viewPublic, watchRoutes } from './watch/routes';
import { lensAnswer } from './watch/lens';
import { aiRoutes } from './analytics/ai';
import { cliRoutes } from './grow/cli';
import { bookAge } from './linkmap/book';
import { moveDoor, moveRoutes } from './move/routes';
import { rewindSiteRoutes } from './rewind/routes';
import { growRoutes } from './grow/routes';
import { trafficRoutes } from './grow/traffic-routes';
import { oldRoutes } from './connect/old-routes';
import { connectRoutes } from './connect/routes';
import { posthogDeliveries, posthogRoutes } from './connect/posthog';
import { semrushRoutes } from './connect/semrush';
import { pictureRoutes } from './pictures/pictures';
import { wooKeysRoute, wooRoutes } from './revenue/woo-connect';
import { checkoutRoutes } from './grow/checkout';
import { interviewRoutes } from './grow/interview';
import { profileRoutes } from './grow/profile';
import { ownerRoutes } from './ops/keys-routes';
import { guideRoutes } from './guide/routes';
import { pushRoutes } from './push/routes';
import { notePrivateVisit } from './private/private';
import { privateRoutes } from './private/routes';
import { appAuthRoutes, appOwnerRoutes, clientPageRoute, githubHookRoutes } from './connect/app-routes';
import { vercelAuthRoutes, vercelHookRoutes } from './vercel/routes';
import { mentionRoutes } from './mentions/routes';
import { aiWatchRoutes } from './aiwatch/routes';
// The six main tools for an AI (next, check, places, draft, ship, prove): registered as the module loads.
import './grow/six';
import './grow/writing';
import './grow/build';
import { journeyRoutes } from './journey/routes';
import { campaignRoutes } from './grow/campaign-routes';
import { shieldRoutes } from './grow/shield-routes';
import { linkMapRoutes } from './linkmap/routes';
import { nightRoutes } from './night/routes';
import { weekRoutes } from './brain/week-routes';
import { foundRoutes, proofRoutes } from './getfound/routes';
import { noteCopy } from './copies/copies';
import { copyRoutes } from './copies/routes';
import { appName, cliAgent, noteAct, routeWords } from './grow/activity';
import { notePrint } from './grow/deploys';
import { aboutUsRoutes, cardRoutes } from './mcp/found';
import { mcpRoutes } from './mcp/routes';
import { cachedIcon, cleanDomain, loadIcon, type Icon } from './icons/icons';
import * as indexnow from './growth/indexnow';
import { homeFor, xmlFor } from './getfound/map';
import { ROBOTS } from './lib/robots';
import { callerGate, networkGate } from './lib/gate';
import { HttpError, clientIp, readGeo, readJson } from './lib/http';
import { networksFrom } from './lib/networks';
import { placesFrom } from './lib/places';
import { copiesNow } from './ops/backup';
import { freePct } from './ops/room';
import { dataforseoOn } from './suppliers/dataforseo';
import { endpointsReport, endpointsSummary, newRef, noteError, noteRequest } from './ops/endpoints';
import { queueStats } from './ops/queue';
// The rulebook's weekly re-reading job and its AI tool.
import './brain/routes';
import { limits } from './lib/ratelimit';
import { orElse, tell } from './lib/fellback';
import { currentPin, pinnedBody, pins } from './ingest/pins';
import { hitNumber } from './ingest/loss';

/** Each request's short code, for its error line (see the first middleware in createApp). */
const refs = new WeakMap<Request, string>();

export interface Scripts {
  trackerJs: string;
  widgetJs: string;
  /** draws clicks on the customer's real page, for the owner only */
  viewJs: string;
  /** the Owner Lens on the customer's real page, loaded by rt.js only for a live lens link (watch/lens.ts) */
  lensJs?: string;
  /** RankTape Earth for the customer's website */
  earthJs?: string;
  /** sealed recordings, loaded by rt.js only on sites that turned them on */
  recJs?: string;
  /** locks a signed-in user in the visitor's browser, loaded by rt.js only on sites with a key */
  idJs?: string;
}

/** Build the tracker and the live widget into memory (no separate build step, always in sync). */
/**
 * What a dashboard screen shows first: these go to the front of the database's line (the dashboard's own
 * FIRST in api.ts).
 */
const FIRST_NUMBERS =
  /^\/api\/sites\/[^/]+\/(overview|timeseries|breakdown|realtime|live|sessions|verdicts|visitors|payments|watch\/pages?)$/;

export async function buildScripts(): Promise<Scripts> {
  const build = async (entry: string) => {
    const out = await Bun.build({ entrypoints: [entry], minify: true, target: 'browser', format: 'iife' });
    if (!out.success) throw new Error(`Build failed for ${entry}: ${out.logs.join('\n')}`);
    return out.outputs[0]!.text();
  };
  const [trackerJs, widgetJs, viewJs, earthJs, recJs, idJs, lensJs] = await Promise.all([
    build(config.trackerEntry),
    build(config.widgetEntry),
    build(config.viewEntry),
    build(config.earthEntry),
    build(config.recEntry),
    build(config.idEntry),
    build(config.lensEntry),
  ]);
  return { trackerJs, widgetJs, viewJs, earthJs, recJs, idJs, lensJs };
}

const INGEST_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const MAX_HIT_BYTES = 32_000;

const JS_HEADERS = {
  'Content-Type': 'application/javascript; charset=utf-8',
  'Cache-Control': 'public, max-age=3600, s-maxage=300, stale-while-revalidate=86400',
  'Access-Control-Allow-Origin': '*',
};
/**
 * Hits arrive on the app's address, or on a customer's own tracking domain (then only for that customer's
 * site). Every hit is written in the ledger (ingest/ledger.ts): what it was for, and where it went.
 */
async function handleIngest(c: Context, onlySite?: string): Promise<Response> {
  const now = Date.now();
  let counted = false;
  try {
    const [response, site, outcome] = await door(c, now, onlySite, () => (counted = true));
    if (outcome !== 'taken') ledger.hit(site, outcome, now);
    return response;
  } catch (e) {
    if (!counted) ledger.hit(onlySite ?? '', 'error', now);
    throw e;
  }
}

/**
 * The door itself. Each way out says what became of the hit, and the type checker holds every one to it: a
 * hit can't leave without a number. 'taken' is written in the ledger at the moment its row joins the save
 * queue (`took`).
 */
async function door(
  c: Context,
  now: number,
  onlySite: string | undefined,
  took: () => void,
): Promise<[Response, string, Outcome | 'taken']> {
  const away = onlySite ?? '';
  if (Number(c.req.header('content-length') || 0) > MAX_HIT_BYTES)
    return [c.body(null, 413, INGEST_CORS), away, 'too_big'];
  const text = await c.req.text();
  if (text.length > MAX_HIT_BYTES) return [c.body(null, 413, INGEST_CORS), away, 'too_big'];
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return [c.body(null, 400, INGEST_CORS), away, 'bad_json'];
  }
  const ip = clientIp(c);
  if (!limits.ingestIp.take(ip || 'unknown')) {
    const named = payload && typeof payload === 'object' ? getSite(String((payload as { s?: unknown }).s ?? '')) : null;
    return [c.body(null, 429, INGEST_CORS), onlySite ?? named?.id ?? '', 'busy'];
  }
  // A hit the visitor's browser sends again (we were out of reach, or our answer got lost) counts at the
  // moment it happened, and only if it didn't already arrive (ingest/dedup.ts).
  const hit = payload as { i?: unknown; at?: unknown; rt?: unknown; ld?: unknown; lq?: unknown };
  const id = typeof hit.i === 'string' && /^[A-Za-z0-9_-]{8,32}$/.test(hit.i) ? hit.i : null;
  const again = typeof hit.rt === 'number' && hit.rt > 0;
  const at = again && typeof hit.at === 'number' && hit.at > now - 86_400_000 && hit.at <= now ? hit.at : now;
  // Taken a moment ago: stopped before it reaches the open visit, which would count its page a second time.
  if (id && takenRecently(id, now)) {
    const late = await robotAfterAll(payload, { ua: c.req.header('user-agent') || '', ip, now: at });
    if (late) foundAlone(late.site.id, late.sessionId);
    return [
      c.body(null, 202, INGEST_CORS),
      away || (getSite(String((payload as { s?: unknown }).s ?? ''))?.id ?? ''),
      'repeat',
    ];
  }
  const res = await processHit(payload, {
    ua: c.req.header('user-agent') || '',
    ip,
    now: at,
    geo: readGeo(c.req.raw.headers, ip),
  });
  // Always 202 for valid JSON: we don't tell spammers which sites exist.
  const quiet = () => c.body(null, 202, INGEST_CORS);
  if (res.ok) {
    if (onlySite && res.site.id !== onlySite) return [quiet(), onlySite, 'wrong_site'];
    // A browser always says which page sent the hit; it must belong to the site.
    const origin = c.req.header('origin');
    if (origin && origin !== 'null') {
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch {}
      if (!host || !hostAllowed(res.site, host)) return [quiet(), res.site.id, 'origin'];
    }
    if (!limits.ingestSite.take(res.site.id)) return [c.body(null, 429, INGEST_CORS), res.site.id, 'busy'];
    if (id) {
      if (again && (await savedBefore(res.site.id, id, at))) return [quiet(), res.site.id, 'repeat'];
      if (takenRecently(id, now)) return [quiet(), res.site.id, 'repeat'];
      remember(id, now);
      if (res.event) res.event.eid = id;
    }
    // The loss meter (ingest/loss.ts): this hit's number in its page load, taken. A repeat stopped above was
    // taken before.
    const numbered = hitNumber(res.site.id, hit, at);
    if (numbered) hitNumberBuffer.push(numbered);
    if (res.event) {
      // Written in the ledger and queued in one moment: the row is never in the queue without its hit, or the
      // reverse.
      ledger.taken(res.site.id, res.event, now);
      took();
      eventBuffer.push(res.event);
      // The flight recorder's line for a new visit (ingest/arrivals.ts). Never in the way of the visit
      // itself.
      if (res.arrival) arrivalBuffer.push(res.arrival);
    }
    for (const s of res.signals) signalBuffer.push(s);
    for (const k of res.clicks) clickBuffer.push(k);
    // A hit arriving late is in the reports at its own time, but it isn't someone on the site now.
    if (now - at < 60_000) live.onHit(res, now);
    // A sign-up form that went through, a checkout opened: the first one becomes a goal. Never in the way of
    // the hit.
    if (res.kind === 'event' && res.event)
      void noteFound(res.site, res.event.name, res.event.path, now).catch((e) =>
        tell('[found] making a goal', res.site.domain, e),
      );
    if (onlySite) noteHit(onlySite);
    if (res.kind === 'pageview') {
      // The owner's "Send a test visit" (setup/first-visit.ts): this one counted. Only listens; never changes
      // the visit.
      noteTestVisit(payload, res, now);
      if (res.fingerprint && res.event)
        await notePrint(res.site, res.event.path, res.fingerprint, res.event.visitor_id, now);
      // Never in the way of the visit, and its answer doesn't wait for it: a page nobody had opened is one
      // question to the accounts database.
      void indexnow
        .discover(res.site, res.url, res.event?.status)
        .catch(orElse(undefined, '[indexnow] telling about a new page', res.site.domain));
    }
    return [quiet(), res.site.id, res.event ? 'taken' : 'ping'];
  }
  if (res.reason === 'private') {
    // Someone opened a page inside a private area. Held to the same rules as any hit (the right website, the
    // page's own address, not twice), then remembered apart from the numbers. Never waited for.
    const visit = res.visit;
    const origin = c.req.header('origin');
    let fromOwnPage = !origin || origin === 'null';
    if (!fromOwnPage) {
      try {
        fromOwnPage = hostAllowed(res.site, new URL(origin!).hostname);
      } catch {
        fromOwnPage = false;
      }
    }
    let takes = Boolean(
      visit &&
        fromOwnPage &&
        (!onlySite || res.site.id === onlySite) &&
        limits.ingestSite.take(res.site.id) &&
        !(id && takenRecently(id, now)),
    );
    if (takes) {
      if (id) remember(id, now);
      void notePrivateVisit(visit!).catch((e) => console.error('[private] visit', (e as Error).message));
    }
    return [quiet(), onlySite ?? res.site.id, 'private'];
  }
  if (res.reason === 'host' && (!onlySite || res.site.id === onlySite)) {
    // Our script on someone else's address: a copy of the site, or the owner's own test address. Counted
    // apart, never in the numbers, and only shown once we have opened the page and found the site's script on
    // it. It never takes from the site's own allowance of hits (a flood of copies can't slow the real site);
    // memory is capped in noteCopy.
    const hit = payload as { t?: unknown; r?: unknown };
    noteCopy(res.site, res.page, {
      origin: c.req.header('origin'),
      ua: c.req.header('user-agent') || '',
      ip,
      now,
      type: String(hit.t),
      referrer: typeof hit.r === 'string' ? hit.r : undefined,
    });
  } else if (res.reason === 'bot' && res.bot && res.site && (!onlySite || res.bot.site_id === onlySite)) {
    // Checked against the bot's own published addresses, then shown live like any other read.
    void noteRender(res.site, c.req.header('user-agent') || '', res.bot.path, ip, now).catch((e) =>
      console.error('[reads] render', (e as Error).message),
    );
  }
  // A test visit the owner sent that didn't count: the setup screen says why (another address, excluded, a
  // robot…).
  noteTestVisit(payload, res, now);
  const named = 'site' in res && res.site ? res.site.id : '';
  return [quiet(), onlySite ?? named, res.reason];
}

const OWN_HOST_HEADERS = { 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };

/** A customer's tracking domain does a few things only. No dashboard, no API, no cookies on their name. */
function serveTrackingDomain(c: Context, px: ProxyDomain, scripts: Scripts): Response | Promise<Response> {
  const { method, path } = c.req;
  const reading = method === 'GET' || method === 'HEAD';
  // Google's renderer runs the tag on the customer's pages and obeys robots.txt for every request it makes,
  // so the tag's own folder stays open (nothing here is ever indexed: every answer says noindex).
  if (reading && path === '/robots.txt')
    return c.text(`User-agent: *\nAllow: /${px.token}/\nDisallow: /\n`, 200, OWN_HOST_HEADERS);
  if (reading && path === '/')
    return c.text('This address handles privacy-friendly website statistics.', 200, OWN_HOST_HEADERS);
  if (reading && path === `/${px.token}/s.js`)
    return c.body(scripts.trackerJs, 200, { ...JS_HEADERS, ...OWN_HOST_HEADERS });
  if (reading && path === `/${px.token}/ok`)
    return c.text(px.token, 200, { ...OWN_HOST_HEADERS, 'Cache-Control': 'no-store' });
  if (reading && path === `/${px.token}/v.js`)
    return c.body(scripts.viewJs, 200, { ...JS_HEADERS, ...OWN_HOST_HEADERS });
  if (reading && path === `/${px.token}/l.js`)
    return c.body(scripts.lensJs ?? '', 200, { ...JS_HEADERS, ...OWN_HOST_HEADERS });
  // What the owner switched on (the Earth, the live bubble), for the tracker served from this address.
  if (reading && path === `/${px.token}/x`) {
    const site = getSite(px.site_id);
    return c.json(site ? extrasFor(site) : {}, 200, { ...EXTRAS_HEADERS, ...OWN_HOST_HEADERS });
  }
  if (reading && path === `/${px.token}/d`) return viewData(c, c.req.query('t') || '');
  // The Owner Lens through the customer's own address: only for this address's own site, whatever the link
  // says.
  if (reading && path === `/${px.token}/l`) return lensAnswer(c, c.req.query('t') || '', px.site_id);
  if (path === `/${px.token}/e`) {
    if (method === 'OPTIONS') return c.body(null, 204, INGEST_CORS);
    if (method === 'POST') return handleIngest(c, px.site_id);
  }
  return c.text('Not found', 404, OWN_HOST_HEADERS);
}

export function pagePolicy(html: string): string {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${new Bun.CryptoHasher('sha256').update(m[1]!).digest('base64')}'`,
  );
  return [
    "default-src 'self'",
    `script-src 'self' ${inline.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    // blob: is the Earth picture the page makes itself ("Make a picture to post"); without it the preview
    // stays blank.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self' https: http:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

export function createApp(scripts: Scripts): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // Every request is timed and counted per endpoint (ops/endpoints.ts), and carries a short code back in
  // X-Request-Id. A server error writes the same code beside its line in the log and says it to the person,
  // so their report finds it.
  app.use('*', async (c, next) => {
    const started = performance.now();
    const ref = newRef();
    refs.set(c.req.raw, ref);
    try {
      await personWaits(next);
    } finally {
      const streaming = c.res.headers.get('content-type')?.startsWith('text/event-stream') ?? false;
      const ms = streaming ? null : performance.now() - started;
      noteRequest(c.req.method, c.req.path, c.res.status, ms, clientIp(c), Date.now(), c.req.raw);
      try {
        c.res.headers.set('X-Request-Id', ref);
      } catch {}
    }
  });

  const want = new TextEncoder().encode(config.originSecret);
  /** True when the request came through our front door (or no front door is required). */
  const viaFrontDoor = (c: Ctx): boolean => {
    if (!config.originSecret) return true;
    const got = new TextEncoder().encode(c.req.header('x-origin-secret') || '');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  if (config.originSecret) {
    app.use('*', async (c, next) => {
      // The health check answers anyone (the platform's probes call the server directly), but says only ok or
      // not.
      if (c.req.path === '/api/health') return next();
      if (!viaFrontDoor(c)) return c.text('Not found', 404);
      return next();
    });
  }

  // Every address has a limit (lib/gate.ts): here by network, and below, once we know who asks, for each of
  // them.
  app.use('*', networkGate);

  app.use('*', async (c, next) => {
    const to = movedPage(c);
    return to ? c.body(null, 302, { Location: to, 'Cache-Control': 'no-store' }) : next();
  });

  // Everything text-like travels compressed, about a third of the size. Live streams are left alone so they
  // arrive at once.
  app.use('*', compress());

  // If one answer ever stops the whole server, its kind is what gets written down (lib/load.ts).
  app.use('*', async (c, next) => {
    const done = working(kindOf(c.req.method, c.req.path));
    try {
      await next();
    } finally {
      done();
    }
  });

  // Every question a request asks the database waits in the right line (db/line.ts): the numbers a dashboard
  // shows first before the deeper reports, and each website in its turn.
  app.use('*', (c, next) => {
    const site = /^\/api\/sites\/([^/]+)\//.exec(c.req.path)?.[1] ?? '';
    return asking({ lane: FIRST_NUMBERS.test(c.req.path) ? 'now' : 'soon', site }, next);
  });

  // The CLI and the server's own advice always name the newest CLI download (see lib/cli.ts).
  app.use('/api/*', async (c, next) => {
    await next();
    try {
      c.res.headers.set('X-RankTape-CLI', cliCommand());
      // A computer linked to the address before the move learns the new one here, and keeps it (the CLI's
      // api.ts).
      if (cameTo(c) !== config.appUrl) c.res.headers.set('X-RankTape-App', config.appUrl);
      // What the API answers is private: no browser or server along the way may keep a copy, unless a route
      // says otherwise.
      if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'private, no-store');
    } catch {}
  });

  // npx keeps the first copy it downloads from an address, so an AI can keep running an old CLI for days. Old
  // copies (they don't send their version) get told, in their own error output, the line that runs the new
  // one.
  app.use('/api/sites/*', async (c, next) => {
    const cliLike =
      /^Bearer /i.test(c.req.header('authorization') || '') && /^node$/i.test(c.req.header('user-agent') || '');
    if (cliLike && !c.req.header('x-ranktape-cli-version') && /\/(setup|integrations)(\/|$|\?)/.test(c.req.path)) {
      const id = c.req.path.split('/')[3] || '';
      const site = getSite(id)?.domain ?? id;
      return c.json(
        {
          error: `This copy of the RankTape CLI is out of date (npx kept an old download). Run this instead, and use the same start for every later command: ${cliRun(`setup ${site}`)}`,
        },
        426,
      );
    }
    return next();
  });

  // Customers' own tracking domains.
  const appHost = new URL(config.appUrl).hostname;
  app.use('*', async (c, next) => {
    const host = (c.req.header('host') || new URL(c.req.url).host)
      .toLowerCase()
      .replace(/:\d+$/, '')
      .replace(/\.$/, '');
    if (host === appHost || host === config.shortHost || host === 'localhost' || host === '127.0.0.1') return next();
    // The address customers point their record at. Nothing lives on it itself.
    if (host === config.proxy.target) return c.text('OK', 200, OWN_HOST_HEADERS);
    const px = await proxyForHost(host);
    return px ? serveTrackingDomain(c, px, scripts) : next();
  });

  app.use(
    '*',
    secureHeaders({
      // The tracker, widget and short links are used from other sites.
      crossOriginResourcePolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: 'same-origin',
      // These two are below: secureHeaders writes over what a page asked for itself.
      xFrameOptions: false,
      referrerPolicy: false,
      strictTransportSecurity: config.isProd ? 'max-age=31536000; includeSubDomains' : false,
      xXssProtection: '0',
    }),
  );
  // A stricter page keeps its own word: saying yes to an app, a client's report (page-headers.test.ts).
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('X-Frame-Options')) c.res.headers.set('X-Frame-Options', 'SAMEORIGIN');
    if (!c.res.headers.has('Referrer-Policy')) c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  // Short-link domain (e.g. go.example.com/abc): every path is a code.
  if (config.shortHost) {
    app.use('*', async (c, next) => {
      if (c.req.header('host') !== config.shortHost) return next();
      const code = c.req.path.slice(1);
      if (!code) return c.redirect(config.appUrl);
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.body(null, 405);
      return handleRedirect(c, code);
    });
  }

  // health ---------------------------------------------------------------------------------- Both databases
  // are asked once at a time and at most once a second, however many ask how we are. Anyone may call this
  // address, and 1,500 calls at once each asking both databases took the server from 428 MB to 724 MB.
  let probe: { done: number; result: Promise<{ clickhouse: boolean; database: boolean }> } | null = null;
  const databasesUp = () => {
    if (probe && (!probe.done || Date.now() - probe.done < 1000)) return probe.result;
    const mine: { done: number; result: Promise<{ clickhouse: boolean; database: boolean }> } = {
      done: 0,
      result: Promise.resolve({ clickhouse: false, database: false }),
    };
    const within = <T>(p: Promise<T>) =>
      Promise.race([p, Bun.sleep(2000).then(() => Promise.reject(new Error('timeout')))]);
    mine.result = Promise.all([
      within(query('SELECT 1', {}, { inLine: false })).then(
        () => true,
        () => false,
      ),
      within(db.get('SELECT 1 AS ok')).then(
        (r) => !!r,
        () => false,
      ),
    ]).then(([clickhouse, database]) => {
      mine.done = Date.now();
      return { clickhouse, database };
    });
    probe = mine;
    return mine.result;
  };
  /**
   * The owner, signed in, or a call from this server itself: whatever stands in front leaves one of these on
   * a call from outside.
   */
  const FROM_OUTSIDE = ['x-forwarded-for', 'x-real-ip', 'x-door-ip', 'cf-connecting-ip', 'forwarded', 'via'];
  const oneOfUs = async (c: Ctx, database: boolean): Promise<boolean> => {
    if (!FROM_OUTSIDE.some((h) => c.req.header(h))) return true;
    const token = getCookie(c, SESSION_COOKIE);
    if (!token || !database) return false;
    const user = await sessionUser(token).catch(orElse(null, '[health] who is asking', 'this server'));
    return Boolean(user && isOwner(user.email));
  };
  app.get('/api/health', async (c) => {
    const { clickhouse, database } = await databasesUp();
    // Up isn't enough: visits must be reaching the reports. Saves failing for 2 minutes (a full disk, a
    // broken table) or the server stuck for 5 seconds is a problem an outside monitor should wake us for.
    const savesStuck = savesStuckMs();
    const ok = clickhouse && database && savesStuck < 120_000 && lagMs() < 5000;
    if (!viaFrontDoor(c)) return c.json({ ok }, ok ? 200 : 503);
    // How well this server is, any monitor may read without a key. How much it is used is for its owner alone
    // (below). `unbalanced` must be 0: every visit since this server started is accounted for
    // (ingest/ledger.ts).
    const b = visitBalance();
    const calls = endpointsSummary();
    const well = {
      ok,
      version: config.version,
      clickhouse,
      database,
      savesStuckS: Math.round(savesStuck / 1000),
      lagMs: lagMs(),
      stood: stoodStill(),
      door: c.req.header('x-door-ip') ? 'own' : 'front',
      places: placesFrom(),
      networks: networksFrom(),
      linkMap: bookAge(),
      diskFreePct: freePct(),
      copies: copiesNow(),
      you: readGeo(c.req.raw.headers, clientIp(c)).country || null,
      pendingRows: pendingRows(),
      lostRows: lostRows(),
      unbalanced: b.unbalanced,
      lastSaveMs: lastSaveMs(),
      sqlMistakes: sqlMistakes(),
      memMB: Math.round(process.memoryUsage().rss / 1_048_576),
      endpoints: { failing: calls.failing, guessing: calls.guessing },
      uptimeS: Math.round(process.uptime()),
    };
    if (!(await oneOfUs(c, database))) return c.json(well, ok ? 200 : 503);
    // The job queue's numbers (ops/queue.ts).
    const jobs = database
      ? await queueStats().catch((e) => (console.error('[health] queue', (e as Error).message), null))
      : null;
    const visits = {
      received: b.received,
      refused: b.refused,
      repeat: b.repeat,
      pings: b.pings,
      added: b.added,
      saved: b.saved,
      waiting: b.waiting,
      lost: b.lost,
    };
    return c.json(
      {
        ...well,
        endpoints: endpointsReport(),
        visits,
        refusedBy: b.byReason,
        sessions: sessions.size,
        liveListeners: live.listenerCount(),
        reads: reads.stats(),
        jobs,
        boughtData: dataforseoOn(),
      },
      ok ? 200 : 503,
    );
  });

  // a dashboard screen that failed to draw The page shows a calm "try again" and tells us what broke, so a
  // blank screen is something we see in the logs instead of something an owner has to describe.
  app.post('/api/screen-error', async (c) => {
    if (!limits.screenError.take(clientIp(c))) return c.body(null, 204);
    const b = await readJson<{ message?: unknown; stack?: unknown; where?: unknown }>(c, 8_000);
    const s = (v: unknown, n: number) =>
      typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' | ').slice(0, n) : '';
    if (b)
      console.warn(
        '[screen]',
        s(b.where, 200),
        '·',
        s(b.message, 300),
        '·',
        s(b.stack, 1200),
        '·',
        s(c.req.header('user-agent'), 160),
      );
    return c.body(null, 204);
  });

  // ingest (from customers' websites)
  app.options('/api/event', (c) => c.body(null, 204, INGEST_CORS));
  app.post('/api/event', (c) => handleIngest(c));

  // Locked boxes of sealed recordings (rec/rec.ts). We can't open them; they're kept for the owner's browser.
  app.options('/api/rec', (c) => c.body(null, 204, INGEST_CORS));
  app.post('/api/rec', async (c) => {
    // A browser always says how big a box is. One that doesn't, or is too big, is never read into memory.
    const length = Number(c.req.header('content-length') || 0);
    if (!length) return c.body(null, 400, INGEST_CORS);
    if (length > MAX_BOX_BYTES) return c.body(null, 413, INGEST_CORS);
    const ip = clientIp(c);
    if (!limits.recIp.take(ip || 'unknown')) return c.body(null, 429, INGEST_CORS);
    const q = c.req.query();
    const site = q.s ? getSite(q.s) : undefined;
    // A browser always says which page sent it; it must be one of the site's own.
    const origin = c.req.header('origin');
    if (site && origin && origin !== 'null') {
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch {}
      if (!host || !hostAllowed(site, host)) return c.body(null, 403, INGEST_CORS);
    }
    if (site && !limits.recSite.take(site.id)) return c.body(null, 429, INGEST_CORS);
    const box = new Uint8Array(await c.req.arrayBuffer());
    const a = await takeBox(site, q, box, {
      ua: c.req.header('user-agent') || '',
      ip,
      now: Date.now(),
      geo: readGeo(c.req.raw.headers, ip),
    });
    return c.body(null, a.status, INGEST_CORS);
  });

  // Reads by AI apps and search bots, which never run the tag (reports from the site's server, the pixel, the
  // script file).
  app.route('/', botRoutes);

  // One tag, two addresses: the short one we hand out, and the first one, which every older site still has.
  for (const at of [TAG_FILE, '/js/rt.js']) app.get(at, (c) => c.body(scripts.trackerJs, 200, JS_HEADERS));
  // A pinned tracker (ingest/pins.ts): one build's exact bytes, for a tag with integrity. They never change,
  // so they are cached for a year; a name we never served is a 404, and a database that can't answer is a 503
  // (never cached).
  app.get('/js/:file{rt-[0-9a-f]+\\.js}', async (c) => {
    const id = /-([0-9a-f]+)\.js$/.exec(c.req.param('file'))?.[1] ?? '';
    let body: string | null;
    try {
      body = await pinnedBody(id);
    } catch (e) {
      console.error('[pins] a pinned tracker could not be read', id, (e as Error).message);
      return c.text('Try again in a minute', 503, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
    }
    if (body === null) return c.text('No such tracker version', 404, { 'Cache-Control': 'public, max-age=300' });
    return c.body(body, 200, { ...JS_HEADERS, 'Cache-Control': 'public, max-age=31536000, immutable' });
  });
  // The published fingerprints, newest first: what a site pins, and what it can check a file against.
  app.get('/js/rt-versions.json', async (c) => {
    const list = await pins().catch(orElse(null, '[pins] the published fingerprints', 'the versions list'));
    if (!list) return c.json({ error: 'Try again in a minute' }, 503, { 'Cache-Control': 'no-store' });
    const shown = list.map((p) => ({ ...p, url: `${config.appUrl}/js/rt-${p.id}.js` }));
    const newest = currentPin();
    return c.json(
      {
        newest: newest ? { ...newest, url: `${config.appUrl}/js/rt-${newest.id}.js` } : (shown[0] ?? null),
        versions: shown,
      },
      200,
      { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' },
    );
  });
  app.get('/js/live.js', (c) => c.body(scripts.widgetJs, 200, JS_HEADERS));
  app.get('/js/view.js', (c) => c.body(scripts.viewJs, 200, JS_HEADERS));
  app.get('/js/lens.js', (c) => c.body(scripts.lensJs ?? '', 200, JS_HEADERS));
  app.get('/js/earth.js', (c) => c.body(scripts.earthJs ?? '', 200, JS_HEADERS));
  app.get('/js/rec.js', (c) => c.body(scripts.recJs ?? '', 200, JS_HEADERS));
  app.get('/js/id.js', (c) => c.body(scripts.idJs ?? '', 200, JS_HEADERS));

  // The WordPress plugin, already pointed at this server: Upload Plugin, Activate, done.
  const plugin = (c: Context) => {
    const zip = wordpressZip();
    if (!zip) return c.json({ error: 'Not found' }, 404);
    return c.body(zip as unknown as ArrayBuffer, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="ranktape.zip"',
      'Cache-Control': 'public, max-age=3600',
    });
  };
  app.get('/downloads/ranktape-wordpress.zip', plugin);

  // The CLI as a tarball: `npx <this server>/cli/ranktape-<fingerprint>.tgz setup` works without npm. Any
  // fingerprint gets the current CLI: it's only there so npx doesn't reuse an older download.
  app.get('/cli/:file', (c) => {
    if (!CLI_FILE.test(c.req.param('file'))) return c.json({ error: 'Not found' }, 404);
    if (!existsSync(config.cliTarball))
      return c.json({ error: 'The CLI has not been packed on this server. Run: bun run build' }, 404);
    return new Response(Bun.file(config.cliTarball), {
      headers: {
        'Content-Type': 'application/gzip',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Lets a web server that issues its own certificates (Caddy "on demand") ask if a name is one of ours.
  app.get('/api/proxy/allowed', async (c) =>
    c.body(null, (await proxyForHost((c.req.query('domain') || '').toLowerCase())) ? 200 : 404),
  );

  // website icons (logos for referrers and sites)
  const sendIcon = (c: Context, icon: Icon | null) =>
    icon
      ? c.body(new Uint8Array(icon.data), 200, {
          'Content-Type': icon.type,
          'Cache-Control': 'public, max-age=604800',
          'X-Content-Type-Options': 'nosniff',
          // An SVG opened directly must not be able to run anything on our domain.
          ...(icon.type === 'image/svg+xml'
            ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
            : {}),
        })
      : c.body(null, 404, { 'Cache-Control': 'public, max-age=86400' });
  app.get('/api/icon', async (c) => {
    const domain = cleanDomain(c.req.query('d') || '');
    if (!domain) return c.body(null, 404);
    const cached = await cachedIcon(domain);
    if (cached !== undefined) return sendIcon(c, cached);
    if (!limits.iconFetch.take(clientIp(c) || 'unknown')) return c.body(null, 429, { 'Retry-After': '5' });
    return sendIcon(c, await loadIcon(domain));
  });

  // short links
  app.on(['GET', 'HEAD'], '/l/:code', async (c) => await handleRedirect(c, c.req.param('code')));

  // public widget + verified pages, webhooks, AI (each does its own auth)
  app.route('/', widgetPublic);
  app.route('/', viewPublic);
  app.route('/api/webhooks', webhookRoutes);
  app.route('/api/connect', wooKeysRoute);
  // Vercel's deliveries carry no sign-in: each is checked against its signature before anything is read.
  app.route('/api/vercel', vercelHookRoutes);
  app.route('/api/github', githubHookRoutes);
  app.route('/api/posthog', posthogDeliveries);
  app.route('/mcp', cardRoutes);
  app.route('/mcp', mcpRoutes);
  app.route('/.well-known', wellKnownRoutes);
  app.route('/.well-known', aboutUsRoutes);

  // logged-in API
  app.use('/api/auth/*', authenticate);
  app.use('/api/teams/*', authenticate);
  app.use('/api/teams', authenticate);
  app.use('/api/owner/*', authenticate);
  app.use('/api/sites/*', authenticate);
  app.use('/api/sites', authenticate);
  app.use('/api/cli/*', authenticate);
  // Open to anyone with the link; read here only to tell the maker's own look from the client's.
  app.use('/api/report/*', authenticate);
  app.use('/api/push/*', authenticate);
  app.use('/api/push', authenticate);
  app.use('/api/keys/*', authenticate);
  app.use('/api/keys', authenticate);
  app.use('/oauth/authorize', authenticate);

  app.use('/api/*', callerGate);

  // Anyone can sign in to the shared demo account, so it can look at everything but change nothing.
  const DEMO_READS = [
    /^\/api\/auth\/(logout|demo)$/,
    /^\/api\/sites\/[^/]+\/links\/suggest$/,
    /^\/api\/sites\/[^/]+\/funnels\/run$/,
  ];
  app.use('/api/*', async (c, next) => {
    const p = c.get('principal');
    if (
      p?.kind === 'user' &&
      p.user.email === DEMO_EMAIL &&
      c.req.method !== 'GET' &&
      c.req.method !== 'HEAD' &&
      !DEMO_READS.some((r) => r.test(c.req.path))
    ) {
      throw new HttpError(403, 'The demo is read-only. On your own site, this works.', 'demo');
    }
    await next();
  });

  app.use('/api/sites/:site/*', async (c, next) => {
    const id = c.req.param('site');
    const site = getSite(id);
    await next();
    // A goal, a note, a setting: reports worked out before it no longer hold.
    if (site && c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.res.ok) dataChanged(site.id);
  });

  // What the owner's AI does, written down by itself: every call made with a key (the command line) or by a
  // connected AI app, in plain words, shown in Grow > Your AI the moment it happens. A person's own clicks
  // are not written.
  app.use('/api/sites/:site/*', async (c, next) => {
    await next();
    const p = c.get('principal');
    if (!p || p.kind === 'user') return;
    // Addresses like /api/sites/glance have no site in them: by now there is no name to read, and nothing to
    // write down.
    const id = c.req.param('site');
    if (!id) return;
    const site = getSite(id);
    if (!site || (p.kind === 'key' ? p.key.team_id : p.grant.teamId) !== site.team_id) return;
    const rest = c.req.path.slice(c.req.path.indexOf(`/${id}`) + id.length + 1) || '/';
    const words = routeWords(c.req.method, rest);
    if (!words) return;
    const status = c.res.status;
    // A refused key or a wrong address says nothing about the work.
    if (status === 401 || status === 404) return;
    const who =
      p.kind === 'key' ? cliAgent(p.key.name, c.req.header('x-ranktape-agent')) : await appName(p.grant.clientId);
    noteAct(site.id, {
      who,
      via: p.kind === 'key' ? 'cli' : 'mcp',
      what: words[0],
      kind: words[1],
      detail: c.get('aiNote'),
      ok: status < 400,
    });
  });

  // Someone outside the team the owner didn't show money to: every money number in the answer becomes 0.
  app.use('/api/sites/:site/*', async (c, next) => {
    await next();
    const guest = c.get('guest');
    if (!c.res.ok || !(c.res.headers.get('content-type') ?? '').includes('application/json')) return;
    if (!guest || guest.money) return;
    const body = withoutMoney(await c.res.json());
    const headers = new Headers(c.res.headers);
    headers.delete('content-length');
    c.res = new Response(JSON.stringify(body), { status: c.res.status, headers });
  });

  app.route('/api/auth/vercel', vercelAuthRoutes);
  app.route('/api/auth/apps', appAuthRoutes);
  app.route('/api/auth', authRoutes);
  app.route('/api/auth', signInRoutes);
  app.route('/api/teams', teamRoutes);
  app.route('/api/cli', cliRoutes);
  app.route('/api/google-file', proofRoutes);
  app.route('/oauth', clientPageRoute);
  app.route('/oauth', oauthRoutes);
  // Before siteRoutes, which would read /api/sites/check as a site called "check".
  app.route('/api/sites', setupRoutes);
  app.route('/api/sites', siteRoutes);
  for (const r of [
    attributionRoutes,
    statsRoutes,
    analyticsRoutes,
    linkRoutes,
    liveRoutes,
    widgetRoutes,
    revenueRoutes,
    alertRoutes,
    gscRoutes,
    auditRoutes,
    proxyRoutes,
    sourceRoutes,
    watchRoutes,
    mentionRoutes,
    aiWatchRoutes,
    copyRoutes,
    aiRoutes,
    growRoutes,
    trafficRoutes,
    connectRoutes,
    oldRoutes,
    posthogRoutes,
    semrushRoutes,
    pictureRoutes,
    wooRoutes,
    checkoutRoutes,
    profileRoutes,
    interviewRoutes,
    privateRoutes,
    recRoutes,
    areaRoutes,
    journeyRoutes,
    campaignRoutes,
    shieldRoutes,
    foundRoutes,
    linkMapRoutes,
    rewindSiteRoutes,
    nightRoutes,
    weekRoutes,
    siftRoutes,
    siteKeyRoutes,
  ])
    app.route('/api/sites', r);
  app.route('/api/sites', clientReportRoutes);
  app.route('/api/sites', moveRoutes);
  app.route('/api/move', moveDoor);
  // A client's own link: the secret in it is the key.
  app.route('/api/report', openReportRoutes);
  app.route('/api/keys', keyRoutes);
  app.route('/api/push', pushRoutes);
  app.route('/api/owner', ownerRoutes);
  app.route('/api/owner', appOwnerRoutes);

  // small public pages Open where the tag and the bot pixel report (see lib/robots.ts): Google's renderer
  // obeys it for every request.
  app.get('/robots.txt', (c) => c.text(ROBOTS));
  // The map we keep for a website, and the page that says whose it is (getfound/map.ts). Read by search
  // engines: the map itself is never a search result.
  const MAP_HEADERS = { 'Cache-Control': 'public, max-age=600', 'X-Robots-Tag': 'noindex' };
  app.get('/map/:key/sitemap.xml', async (c) => {
    const xml = await xmlFor(c.req.param('key'));
    return xml
      ? c.body(xml, 200, { ...MAP_HEADERS, 'Content-Type': 'application/xml; charset=utf-8' })
      : c.text('There is no map here.', 404);
  });
  app.get('/map/:key/', async (c) => {
    const page = await homeFor(c.req.param('key'));
    // Google looks for the tag a second after it is written: this page is never answered from a cache.
    return page
      ? c.html(page, 200, { ...MAP_HEADERS, 'Cache-Control': 'no-store' })
      : c.text('There is no map here.', 404);
  });
  // The docs live on the website (site/src/docs), for people and for their AI. These addresses used to fall
  // through to the dashboard, which answers a stranger with a sign-in page and an AI with an empty one.
  const site = 'https://ranktape.com';
  for (const path of ['/docs', '/docs/'])
    app.get(path, (c) =>
      c.redirect(/\btext\/markdown\b/.test(c.req.header('accept') ?? '') ? `${site}/docs.md` : `${site}/docs/`),
    );
  app.get('/llms.txt', (c) => c.redirect(`${site}/llms.txt`));

  // Where our page reader's name points, for website owners who find it in their logs.
  app.get('/bot', (c) =>
    c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RankTape's page reader</title>
<style>body{font:17px/1.6 system-ui,sans-serif;max-width:620px;margin:56px auto;padding:0 20px;color:#0f172a}code{background:#f1f5f9;padding:2px 6px;border-radius:6px}</style>
<h1>RankTape's page reader</h1>
<p>This server runs RankTape, open-source web analytics. When one of its users checks a website, it reads a few of that site's public pages, the way a browser would. You may see it in your logs as <code>RankTapeBot</code>, <code>RankTapeTest</code>, <code>RankTape-Check</code> or <code>RankTapePostFinder</code>.</p>
<p>It only reads. It never signs in, never sends a form and never pays.</p>
<p>It follows <code>robots.txt</code> for the name <code>RankTapeBot</code>. For one page a person asks for by hand, only a rule with that name keeps it out.</p>`),
  );

  app.route('/', serverPage);
  // How to do each thing in RankTape, with pictures (guide/).
  app.route('/', guideRoutes);

  // errors
  app.onError((err, c) => {
    // The database's line was too long to wait in: the dashboard keeps what it shows and asks again by
    // itself.
    if (err instanceof TooBusy)
      return c.json({ error: 'Busy for a moment, trying again.', code: 'busy' }, 503, { 'Retry-After': '2' });
    if (err instanceof HttpError)
      return c.json({ error: err.message, code: err.code }, err.status as ContentfulStatusCode);
    if (err instanceof HTTPException) return err.getResponse();
    const ref = refs.get(c.req.raw) ?? newRef();
    noteError(c.req.method, c.req.path, err, ref);
    console.error('[api]', ref, c.req.method, c.req.path, err);
    return c.json(
      { error: `Something went wrong. Please try again. If it keeps happening, tell us code ${ref}.`, ref },
      500,
    );
  });

  // dashboard (built single-page app)
  app.all('/api/*', (c) => c.json({ error: 'Not found', code: 'not_found' }, 404));
  // A script name we never made (a typo in a site's tag, an old pin): not found, never the dashboard's page
  // in its place (a page served as a script is an error on the customer's site, and a pin that seems to
  // work). Found by ingest/pins.test.ts once the dashboard was built on the same machine.
  app.all('/js/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
  if (existsSync(config.dashboardDist)) {
    // Built files have their content's fingerprint in the name, so a copy is good forever: browsers and the
    // front door's nearby servers keep them. The page itself is checked every time, so a new release shows at
    // once. Any site may load them too: customers' websites draw RankTape Earth from these map files.
    app.use(
      '/assets/*',
      serveStatic({
        root: config.dashboardDist,
        precompressed: true,
        onFound: (_p, c) => {
          c.header('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
          c.header('Access-Control-Allow-Origin', '*');
        },
      }),
    );
    // A file from an older release that isn't here any more: say so plainly, never answer with the page
    // itself (a script that turns out to be a web page is what used to leave an open tab blank after an
    // update).
    app.all('/assets/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
    // The same for a tracker script we never served (a typo, a pin that doesn't exist): a script tag that
    // gets the dashboard page back fails in a way nobody can read. The real scripts are answered above.
    app.all('/js/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
    // The worker that shows notifications, what a phone needs to put RankTape on its home screen, and the
    // icon that browsers and AI apps ask for by this name (it answered with the page itself before). They sit
    // at the top of the site (a worker only works for pages below where it lives) and are checked for a new
    // version every time, so a release reaches every device.
    for (const [path, type] of [
      ['/sw.js', 'application/javascript; charset=utf-8'],
      ['/favicon.ico', 'image/x-icon'],
      ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ] as const) {
      const file = join(config.dashboardDist, path);
      if (existsSync(file))
        app.get(
          path,
          () =>
            new Response(Bun.file(file), {
              headers: { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
            }),
        );
    }
    const policy = pagePolicy(readFileSync(join(config.dashboardDist, 'index.html'), 'utf8'));
    // A client's report. Its name shows where the link is pasted, and no search engine keeps it.
    app.get('/r/:token', async (c, next) => {
      c.header('X-Robots-Tag', 'noindex, nofollow');
      c.header('Referrer-Policy', 'no-referrer');
      const about = await reportHead(c.req.param('token'));
      if (!about) return next();
      c.header('Cache-Control', 'no-cache');
      c.header('Content-Security-Policy', policy);
      // A function, so a "$" in a client's name is only a "$".
      return c.html(
        readFileSync(join(config.dashboardDist, 'index.html'), 'utf8').replace('<title>RankTape</title>', () => about),
      );
    });
    // A program that asks for a file we don't have must be able to tell. It used to get the app's page and a
    // 200.
    app.get('*', async (c, next) => (askedForFile(c.req.path) ? c.text('Not found', 404) : next()));
    app.get(
      '*',
      serveStatic({
        root: config.dashboardDist,
        path: 'index.html',
        onFound: (_p, c) => {
          c.header('Cache-Control', 'no-cache');
          c.header('Content-Security-Policy', policy);
          // Any address at all gets the app's one page, so a search engine could keep a thousand empty twins
          // of it. Only the front door itself may be listed.
          if (new URL(c.req.url).search || c.req.path !== '/') c.header('X-Robots-Tag', 'noindex');
        },
      }),
    );
  } else {
    app.get('/', (c) =>
      c.text(
        'RankTape API is running. Start the dashboard with `bun run dev` (port 5173) or build it with `bun run build`.',
      ),
    );
  }
  return app;
}
