import { sweepUnmatched } from './revenue/attribution';
import { config } from './config';
import { stopInOrder } from './stopping';
import { migrate, startFlushing } from './db/clickhouse';
import { sessions } from './ingest/collect';
import { purgeExpired } from './auth/accounts';
import { purgeBrowsers } from './auth/browsers';
import { purgeOAuth } from './auth/oauth';
import { flushUsage, startUsageLoop } from './spend/usage';
import { startFxLoop } from './revenue/fx';
import * as live from './live/live';
import * as indexnow from './growth/indexnow';
import { startAlerts } from './alerts/alerts';
import { startGscLoop } from './gsc/gsc';
import { startAuditLoop } from './audit/audit';
import { startProxyLoop } from './proxy/proxy';
import { sweepDeletedSites } from './sites/purge';
import { startBackupLoop, startCopies } from './ops/backup';
import { purgeJobs, startQueue } from './ops/queue';
import { startBrainNews } from './brain/news';
import { startRulebook } from './brain/rulebook';
import { startLinkMap } from './linkmap/linkmap';
import { startNameAccuracy } from './mentions/accuracy';
import { startGoogleUpdates } from './google/updates';
import { purgeNotice, startNotice } from './notice/notice';
import { buildScripts, createApp } from './app';
import { closeDb } from './db/sql';
import { startDb } from './db/start';
import { startConnectLoop } from './connect/connect';
import { startVercelLoop } from './vercel/vercel';
import { startSemrushLoop } from './connect/semrush';
import { startCheckoutLoop } from './grow/checkout';
import { loadServerKeys } from './ops/keys';
import { purgePool } from './spend/spend';
import { startLookLoop } from './grow/first';
import { startGapsWatch } from './grow/traffic';
import { purgeAiWatch, startAiWatch } from './aiwatch/watch';
import { startBoughtData } from './grow/bought';
import { startClientReports } from './reports/client';
import { startNetworks } from './lib/networks';
import { startRobots } from './robots/keepout';
import { startPlaces } from './lib/places';
import { startRoom } from './ops/room';
import { startSitemapWatch } from './grow/sitemap';
import { purgeMoves, startMaps } from './getfound/map';
import { startProofs } from './getfound/proofs';
import { orElse, tell } from './lib/fellback';
import { sayFailuresTo } from '@ranktape/engine';
import { purgeTickets } from './move/pack';
import { noteStart } from './ops/starts';
import { startShelf } from './rewind/shelf';
import { keepBuild } from './ingest/pins';

// What the shared engine falls back from (a search box that didn't answer, a page that couldn't be read) goes
// to this server's log, in the same words as its own.
sayFailuresTo(tell);

/** Wait for ClickHouse (it may still be starting next to us in Docker). */
async function migrateWithRetry(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      return;
    } catch (e) {
      if (attempt >= 15) throw e;
      console.log(`[startup] waiting for ClickHouse (${(e as Error).message})…`);
      await Bun.sleep(2000);
    }
  }
}

// A background job that fails is logged and tried again on its next run; it never takes the server down.
process.on('unhandledRejection', (e) => console.error('[unhandled]', e instanceof Error ? (e.stack ?? e.message) : e));

await startDb();
await loadServerKeys();
await migrateWithRetry();
const scripts = await buildScripts();
const app = createApp(scripts);
// This build of the tracker gets its own lasting address and a published fingerprint (ingest/pins.ts).
void keepBuild(scripts.trackerJs).catch(orElse(null, '[pins] writing down this tracker build', 'this server'));

const trial = config.trial;
void noteStart(trial).catch((e) =>
  console.error('[starts] this start could not be written down:', (e as Error).message),
);

// Carry visits and the live view over a restart or deploy.
const restoredSessions = trial ? 0 : await sessions.restore();
const restoredLive = trial ? 0 : await live.restoreLive();

const stops: Array<() => unknown> = [live.startLive({ save: !trial })];
let purgeTimer: ReturnType<typeof setInterval> | undefined;
let salesTimer: ReturnType<typeof setInterval> | undefined;
if (!trial) {
  stops.push(
    // Which address is in which town, fetched once a month: visits that come straight to us have nobody else
    // to ask.
    startPlaces(),
    startNetworks(),
    // One robot under many names: visits looked at together, a few minutes after they end
    // (robots/keepout.ts).
    startRobots(),
    // How full the analytics disk is: recordings stop before visits would.
    startRoom(),
    startCopies(),
    startUsageLoop(),
    startFxLoop(),
    indexnow.startIndexNowLoop(),
    startAlerts(),
    startGscLoop(),
    startConnectLoop(),
    // Releases from Vercel that a webhook missed: one read per connected site a day (vercel/vercel.ts).
    startVercelLoop(),
    // Semrush's searches for sites whose owner connected it: once a month each, with the owner's own units.
    startSemrushLoop(),
    startCheckoutLoop(),
    startAuditLoop(),
    startProxyLoop(),
    startBackupLoop(),
    startLookLoop(),
    startGapsWatch(),
    // Buyer questions asked of ChatGPT, Gemini and Google AI Mode, only while bought data is on
    // (aiwatch/watch.ts).
    startAiWatch(),
    // Google Ads' numbers for every site's keywords and Google's results for its followed searches, only
    // while bought data is on, shared and pooled (grow/bought.ts).
    startBoughtData(),
    startClientReports(),
    startSitemapWatch(),
    // Every website's own map: looked over once a day and soon after a new page, and handed to Google
    // (getfound/map.ts).
    startMaps(),
    // Google said yes, and its proof isn't on the site yet: looked for until it is (getfound/proofs.ts).
    startProofs(),
    // Site tests and other work that may wait (ops/queue.ts).
    startQueue(),
    // Once a week, every rulebook claim's page is read again for its quote (brain/rulebook.ts).
    startRulebook(),
    startBrainNews(),
    startLinkMap(),
    // The catalogue of old copies of the web Rewind reads from: once, then one new copy a month
    // (rewind/shelf.ts).
    startShelf(),
    // Once a week, each platform the name finder asks is checked on names whose answer we know
    // (mentions/accuracy.ts).
    startNameAccuracy(),
    // Once a week, Google's ranking-update dates from its Search Status Dashboard (google/updates.ts).
    startGoogleUpdates(),
    // Once a day per site, after 03:00 there: what the brain noticed about yesterday (notice/notice.ts).
    startNotice(),
  );
  const purge = async () => {
    try {
      await purgeExpired();
      await purgeBrowsers();
      await purgeMoves();
      await purgeTickets();
      await purgeOAuth();
      await purgePool();
      await purgeJobs();
      await purgeAiWatch();
      await purgeNotice();
    } catch (e) {
      console.error('[purge]', (e as Error).message);
    }
    void sweepDeletedSites().catch((e) => console.error('[purge] sweep', (e as Error).message));
  };
  await purge();
  purgeTimer = setInterval(purge, 3_600_000);
  salesTimer = setInterval(
    () => void sweepUnmatched().catch((e) => console.error('[revenue] sweep', (e as Error).message)),
    300_000,
  );
}
const stopFlushing = startFlushing();

const server = Bun.serve({
  port: config.port,
  // Live streams send a ping every 15 s; keep idle connections a little longer than that.
  idleTimeout: 60,
  // The biggest thing anyone sends is a finished site test (4 MB). Without a limit, one request could hold
  // 128 MB.
  maxRequestBodySize: 8 * 1024 * 1024,
  fetch: (req, srv) => app.fetch(req, { server: srv }),
});

const gz = (s: string) => (Bun.gzipSync(new TextEncoder().encode(s)).length / 1024).toFixed(1);
console.log(
  `RankTape ${config.version} → ${config.appUrl} (port ${server.port})  tracker ${gz(scripts.trackerJs)} KB · widget ${gz(scripts.widgetJs)} KB gzipped` +
    (restoredSessions || restoredLive ? `  · restored ${restoredSessions} visits, ${restoredLive} live visitors` : '') +
    (trial ? '  · trial copy: no background work, nothing saved over the running one' : ''),
);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[shutdown] ${signal}: saving state…`);
  clearInterval(purgeTimer);
  clearInterval(salesTimer);
  // Visits first, then what only keeps a restart smooth (stopping.ts says why).
  await stopInOrder({
    stopTaking: () => void server.stop(),
    loops: stops,
    visits: stopFlushing,
    snapshots: trial
      ? []
      : [
          ['the open visits', () => sessions.save()],
          ['the live visitors', () => live.saveLive()],
          ['the usage counts', () => flushUsage()],
        ],
    close: closeDb,
  });
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
