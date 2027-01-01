import { TAG_FILE } from '@ranktape/shared/src/install-guides';
import { clientReportRoutes, openReportRoutes, reportHead } from './reports/client-routes';
import { attributionRoutes } from './attribution/routes';
import { kindOf, lagMs, stoodStill, working } from './lib/load';
import { remember, savedBefore, takenRecently } from './ingest/dedup';
import { withoutMoney } from './auth/guest';
import { dataChanged } from './api/fresh';
import { botRoutes, noteRender } from './ingest/bots';
import { timingSafeEqual } from 'node:crypto';
import { CLI_FILE, cliCommand, cliRun, oldCliCommand } from './lib/cli';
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
import { HttpError, clientIp, readGeo, readJson } from './lib/http';
import { networksFrom } from './lib/networks';
import { placesFrom } from './lib/places';
import { copiesNow } from './ops/backup';
import { freePct } from './ops/room';
import { dataforseoOn } from './suppliers/dataforseo';
import { endpointsSummary, newRef, noteError, noteRequest } from './ops/endpoints';
import { queueStats } from './ops/queue';
import './brain/routes';
import { limits } from './lib/ratelimit';
import { orElse, tell } from './lib/fellback';
import { currentPin, pinnedBody, pins } from './ingest/pins';
import { hitNumber } from './ingest/loss';

const refs = new WeakMap<Request, string>();

export interface Scripts {
  trackerJs: string;
  widgetJs: string;
  viewJs: string;
  lensJs?: string;
  earthJs?: string;
  recJs?: string;
  idJs?: string;
}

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
  const hit = payload as { i?: unknown; at?: unknown; rt?: unknown; ld?: unknown; lq?: unknown };
  const id = typeof hit.i === 'string' && /^[A-Za-z0-9_-]{8,32}$/.test(hit.i) ? hit.i : null;
  const again = typeof hit.rt === 'number' && hit.rt > 0;
  const at = again && typeof hit.at === 'number' && hit.at > now - 86_400_000 && hit.at <= now ? hit.at : now;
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
  const quiet = () => c.body(null, 202, INGEST_CORS);
  if (res.ok) {
    if (onlySite && res.site.id !== onlySite) return [quiet(), onlySite, 'wrong_site'];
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
    const numbered = hitNumber(res.site.id, hit, at);
    if (numbered) hitNumberBuffer.push(numbered);
    if (res.event) {
      ledger.taken(res.site.id, res.event, now);
      took();
      eventBuffer.push(res.event);
      if (res.arrival) arrivalBuffer.push(res.arrival);
    }
    for (const s of res.signals) signalBuffer.push(s);
    for (const k of res.clicks) clickBuffer.push(k);
    if (now - at < 60_000) live.onHit(res, now);
    if (res.kind === 'event' && res.event)
      void noteFound(res.site, res.event.name, res.event.path, now).catch((e) =>
        tell('[found] making a goal', res.site.domain, e),
      );
    if (onlySite) noteHit(onlySite);
    if (res.kind === 'pageview') {
      noteTestVisit(payload, res, now);
      if (res.fingerprint && res.event)
        await notePrint(res.site, res.event.path, res.fingerprint, res.event.visitor_id, now);
      await indexnow
        .discover(res.site, res.url, res.event?.status)
        .catch(orElse(undefined, '[indexnow] telling about a new page', res.site.domain));
    }
    return [quiet(), res.site.id, res.event ? 'taken' : 'ping'];
  }
  if (res.reason === 'private') {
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
    void noteRender(res.site, c.req.header('user-agent') || '', res.bot.path, ip, now).catch((e) =>
      console.error('[reads] render', (e as Error).message),
    );
  }
  noteTestVisit(payload, res, now);
  const named = 'site' in res && res.site ? res.site.id : '';
  return [quiet(), onlySite ?? named, res.reason];
}

const OWN_HOST_HEADERS = { 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };

function serveTrackingDomain(c: Context, px: ProxyDomain, scripts: Scripts): Response | Promise<Response> {
  const { method, path } = c.req;
  const reading = method === 'GET' || method === 'HEAD';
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
  if (reading && path === `/${px.token}/x`) {
    const site = getSite(px.site_id);
    return c.json(site ? extrasFor(site) : {}, 200, { ...EXTRAS_HEADERS, ...OWN_HOST_HEADERS });
  }
  if (reading && path === `/${px.token}/d`) return viewData(c, c.req.query('t') || '');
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
  const viaFrontDoor = (c: Ctx): boolean => {
    if (!config.originSecret) return true;
    const got = new TextEncoder().encode(c.req.header('x-origin-secret') || '');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  if (config.originSecret) {
    app.use('*', async (c, next) => {
      if (c.req.path === '/api/health') return next();
      if (!viaFrontDoor(c)) return c.text('Not found', 404);
      return next();
    });
  }

  app.use('*', async (c, next) => {
    const to = movedPage(c);
    return to ? c.body(null, 302, { Location: to, 'Cache-Control': 'no-store' }) : next();
  });

  app.use('*', compress());

  app.use('*', async (c, next) => {
    const done = working(kindOf(c.req.method, c.req.path));
    try {
      await next();
    } finally {
      done();
    }
  });

  app.use('*', (c, next) => {
    const site = /^\/api\/sites\/([^/]+)\//.exec(c.req.path)?.[1] ?? '';
    return asking({ lane: FIRST_NUMBERS.test(c.req.path) ? 'now' : 'soon', site }, next);
  });

  app.use('/api/*', async (c, next) => {
    await next();
    try {
      c.res.headers.set('X-RankTape-CLI', cliCommand());
      if (config.oldOrigins.length) c.res.headers.set('X-RankTape-CLI', oldCliCommand());
      if (cameTo(c) !== config.appUrl) c.res.headers.set('X-RankTape-App', config.appUrl);
      if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'private, no-store');
    } catch {}
  });

  app.use('/api/sites/*', async (c, next) => {
    const cliLike =
      /^Bearer /i.test(c.req.header('authorization') || '') && /^node$/i.test(c.req.header('user-agent') || '');
    if (
      cliLike &&
      !c.req.header('x-ranktape-cli-version') &&
      !c.req.header('x-ranktape-cli-version') &&
      /\/(setup|integrations)(\/|$|\?)/.test(c.req.path)
    ) {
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

  const appHost = new URL(config.appUrl).hostname;
  app.use('*', async (c, next) => {
    const host = (c.req.header('host') || new URL(c.req.url).host)
      .toLowerCase()
      .replace(/:\d+$/, '')
      .replace(/\.$/, '');
    if (host === appHost || host === config.shortHost || host === 'localhost' || host === '127.0.0.1') return next();
    if (host === config.proxy.target) return c.text('OK', 200, OWN_HOST_HEADERS);
    const px = await proxyForHost(host);
    return px ? serveTrackingDomain(c, px, scripts) : next();
  });

  app.use(
    '*',
    secureHeaders({
      crossOriginResourcePolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: 'same-origin',
      xFrameOptions: false,
      referrerPolicy: false,
      strictTransportSecurity: config.isProd ? 'max-age=31536000; includeSubDomains' : false,
      xXssProtection: '0',
    }),
  );
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('X-Frame-Options')) c.res.headers.set('X-Frame-Options', 'SAMEORIGIN');
    if (!c.res.headers.has('Referrer-Policy')) c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  if (config.shortHost) {
    app.use('*', async (c, next) => {
      if (c.req.header('host') !== config.shortHost) return next();
      const code = c.req.path.slice(1);
      if (!code) return c.redirect(config.appUrl);
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.body(null, 405);
      return handleRedirect(c, code);
    });
  }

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
  const oneOfUs = async (c: Ctx, database: boolean): Promise<boolean> => {
    if (!c.req.header('x-forwarded-for') && !c.req.header('x-door-ip')) return true;
    const token = getCookie(c, SESSION_COOKIE);
    if (!token || !database) return false;
    const user = await sessionUser(token).catch(orElse(null, '[health] who is asking', 'this server'));
    return Boolean(user && isOwner(user.email));
  };
  app.get('/api/health', async (c) => {
    const { clickhouse, database } = await databasesUp();
    const savesStuck = savesStuckMs();
    const ok = clickhouse && database && savesStuck < 120_000 && lagMs() < 5000;
    if (!viaFrontDoor(c)) return c.json({ ok }, ok ? 200 : 503);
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
        endpoints: calls,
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

  app.options('/api/event', (c) => c.body(null, 204, INGEST_CORS));
  app.post('/api/event', (c) => handleIngest(c));

  app.options('/api/rec', (c) => c.body(null, 204, INGEST_CORS));
  app.post('/api/rec', async (c) => {
    const length = Number(c.req.header('content-length') || 0);
    if (!length) return c.body(null, 400, INGEST_CORS);
    if (length > MAX_BOX_BYTES) return c.body(null, 413, INGEST_CORS);
    const ip = clientIp(c);
    if (!limits.recIp.take(ip || 'unknown')) return c.body(null, 429, INGEST_CORS);
    const q = c.req.query();
    const site = q.s ? getSite(q.s) : undefined;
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

  app.route('/', botRoutes);

  for (const at of [TAG_FILE, '/js/omh.js']) app.get(at, (c) => c.body(scripts.trackerJs, 200, JS_HEADERS));
  app.get('/js/:file{omh-[0-9a-f]+\\.js}', async (c) => {
    const id = c.req.param('file').slice(4, -3);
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
  app.get('/js/omh-versions.json', async (c) => {
    const list = await pins().catch(orElse(null, '[pins] the published fingerprints', 'the versions list'));
    if (!list) return c.json({ error: 'Try again in a minute' }, 503, { 'Cache-Control': 'no-store' });
    const shown = list.map((p) => ({ ...p, url: `${config.appUrl}/js/omh-${p.id}.js` }));
    const newest = currentPin();
    return c.json(
      {
        newest: newest ? { ...newest, url: `${config.appUrl}/js/omh-${newest.id}.js` } : (shown[0] ?? null),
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
  app.get('/downloads/ranktape-wordpress.zip', plugin);

  app.get('/cli/:file', (c) => {
    if (!CLI_FILE.test(c.req.param('file'))) return c.json({ error: 'Not found' }, 404);
    if (!existsSync(config.cliTarball))
      return c.json({ error: 'The CLI has not been packed on this server. Run: bun run pack:cli' }, 404);
    return new Response(Bun.file(config.cliTarball), {
      headers: {
        'Content-Type': 'application/gzip',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.get('/api/proxy/allowed', async (c) =>
    c.body(null, (await proxyForHost((c.req.query('domain') || '').toLowerCase())) ? 200 : 404),
  );

  const sendIcon = (c: Context, icon: Icon | null) =>
    icon
      ? c.body(new Uint8Array(icon.data), 200, {
          'Content-Type': icon.type,
          'Cache-Control': 'public, max-age=604800',
          'X-Content-Type-Options': 'nosniff',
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

  app.on(['GET', 'HEAD'], '/l/:code', async (c) => await handleRedirect(c, c.req.param('code')));

  app.route('/', widgetPublic);
  app.route('/', viewPublic);
  app.route('/api/webhooks', webhookRoutes);
  app.route('/api/connect', wooKeysRoute);
  app.route('/api/vercel', vercelHookRoutes);
  app.route('/api/github', githubHookRoutes);
  app.route('/api/posthog', posthogDeliveries);
  app.route('/mcp', cardRoutes);
  app.route('/mcp', mcpRoutes);
  app.route('/.well-known', wellKnownRoutes);
  app.route('/.well-known', aboutUsRoutes);

  app.use('/api/auth/*', authenticate);
  app.use('/api/teams/*', authenticate);
  app.use('/api/teams', authenticate);
  app.use('/api/owner/*', authenticate);
  app.use('/api/sites/*', authenticate);
  app.use('/api/sites', authenticate);
  app.use('/api/cli/*', authenticate);
  app.use('/api/report/*', authenticate);
  app.use('/api/push/*', authenticate);
  app.use('/api/push', authenticate);
  app.use('/api/keys/*', authenticate);
  app.use('/api/keys', authenticate);
  app.use('/oauth/authorize', authenticate);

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
    if (site && c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.res.ok) dataChanged(site.id);
  });

  app.use('/api/sites/:site/*', async (c, next) => {
    await next();
    const p = c.get('principal');
    if (!p || p.kind === 'user') return;
    const id = c.req.param('site');
    if (!id) return;
    const site = getSite(id);
    if (!site || (p.kind === 'key' ? p.key.team_id : p.grant.teamId) !== site.team_id) return;
    const rest = c.req.path.slice(c.req.path.indexOf(`/${id}`) + id.length + 1) || '/';
    const words = routeWords(c.req.method, rest);
    if (!words) return;
    const status = c.res.status;
    if (status === 401 || status === 404) return;
    const who =
      p.kind === 'key'
        ? cliAgent(p.key.name, c.req.header('x-ranktape-agent') ?? c.req.header('x-ranktape-agent'))
        : await appName(p.grant.clientId);
    noteAct(site.id, {
      who,
      via: p.kind === 'key' ? 'cli' : 'mcp',
      what: words[0],
      kind: words[1],
      detail: c.get('aiNote'),
      ok: status < 400,
    });
  });

  app.use('/api/sites/:site/*', async (c, next) => {
    await next();
    const guest = c.get('guest');
    if (!c.res.ok || !(c.res.headers.get('content-type') ?? '').includes('application/json')) return;
    let hidden = Boolean(guest && !guest.money);
    if (!hidden) return;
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
  app.route('/api/report', openReportRoutes);
  app.route('/api/keys', keyRoutes);
  app.route('/api/push', pushRoutes);
  app.route('/api/owner', ownerRoutes);
  app.route('/api/owner', appOwnerRoutes);

  app.get('/robots.txt', (c) => c.text(ROBOTS));
  const MAP_HEADERS = { 'Cache-Control': 'public, max-age=600', 'X-Robots-Tag': 'noindex' };
  app.get('/map/:key/sitemap.xml', async (c) => {
    const xml = await xmlFor(c.req.param('key'));
    return xml
      ? c.body(xml, 200, { ...MAP_HEADERS, 'Content-Type': 'application/xml; charset=utf-8' })
      : c.text('There is no map here.', 404);
  });
  app.get('/map/:key/', async (c) => {
    const page = await homeFor(c.req.param('key'));
    return page
      ? c.html(page, 200, { ...MAP_HEADERS, 'Cache-Control': 'no-store' })
      : c.text('There is no map here.', 404);
  });
  const site = 'https://ranktape.com';
  for (const path of ['/docs', '/docs/'])
    app.get(path, (c) =>
      c.redirect(/\btext\/markdown\b/.test(c.req.header('accept') ?? '') ? `${site}/docs.md` : `${site}/docs/`),
    );
  app.get('/llms.txt', (c) => c.redirect(`${site}/llms.txt`));

  app.get('/bot', (c) =>
    c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RankTape's page reader</title>
<style>body{font:17px/1.6 system-ui,sans-serif;max-width:620px;margin:56px auto;padding:0 20px;color:#0f172a}code{background:#f1f5f9;padding:2px 6px;border-radius:6px}</style>
<h1>RankTape's page reader</h1>
<p>RankTape is an analytics and growth tool. When one of its users checks a website, RankTape reads a few of that site's public pages, the way a browser would. When someone asks on ranktape.com what ChatGPT sees on a page, it reads that one page. You may see it in your logs as <code>RankTapeBot</code>, <code>RankTapeTest</code>, <code>RankTape-Check</code> or <code>RankTapePostFinder</code>.</p>
<p>It only reads. It never signs in, never sends a form and never pays.</p>
<p>It follows <code>robots.txt</code> for the name <code>RankTapeBot</code>. For one page a person asks for by hand, only a rule with that name keeps it out.</p>`),
  );

  app.route('/', serverPage);
  app.route('/', guideRoutes);

  app.onError((err, c) => {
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

  app.all('/api/*', (c) => c.json({ error: 'Not found', code: 'not_found' }, 404));
  app.all('/js/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
  if (existsSync(config.dashboardDist)) {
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
    app.all('/assets/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
    app.all('/js/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }));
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
    app.get('/r/:token', async (c, next) => {
      c.header('X-Robots-Tag', 'noindex, nofollow');
      c.header('Referrer-Policy', 'no-referrer');
      const about = await reportHead(c.req.param('token'));
      if (!about) return next();
      c.header('Cache-Control', 'no-cache');
      c.header('Content-Security-Policy', policy);
      return c.html(
        readFileSync(join(config.dashboardDist, 'index.html'), 'utf8').replace('<title>RankTape</title>', () => about),
      );
    });
    app.get('*', async (c, next) => (askedForFile(c.req.path) ? c.text('Not found', 404) : next()));
    app.get(
      '*',
      serveStatic({
        root: config.dashboardDist,
        path: 'index.html',
        onFound: (_p, c) => {
          c.header('Cache-Control', 'no-cache');
          c.header('Content-Security-Policy', policy);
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
