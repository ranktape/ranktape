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

sayFailuresTo(tell);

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

process.on('unhandledRejection', (e) => console.error('[unhandled]', e instanceof Error ? (e.stack ?? e.message) : e));

await startDb();
await loadServerKeys();
await migrateWithRetry();
const scripts = await buildScripts();
const app = createApp(scripts);
void keepBuild(scripts.trackerJs).catch(orElse(null, '[pins] writing down this tracker build', 'this server'));

const trial = config.trial;
void noteStart(trial).catch((e) =>
  console.error('[starts] this start could not be written down:', (e as Error).message),
);

const restoredSessions = trial ? 0 : await sessions.restore();
const restoredLive = trial ? 0 : await live.restoreLive();

const stops: Array<() => unknown> = [live.startLive({ save: !trial })];
let purgeTimer: ReturnType<typeof setInterval> | undefined;
let salesTimer: ReturnType<typeof setInterval> | undefined;
if (!trial) {
  stops.push(
    startPlaces(),
    startNetworks(),
    startRobots(),
    startRoom(),
    startCopies(),
    startUsageLoop(),
    startFxLoop(),
    indexnow.startIndexNowLoop(),
    startAlerts(),
    startGscLoop(),
    startConnectLoop(),
    startVercelLoop(),
    startSemrushLoop(),
    startCheckoutLoop(),
    startAuditLoop(),
    startProxyLoop(),
    startBackupLoop(),
    startLookLoop(),
    startGapsWatch(),
    startAiWatch(),
    startBoughtData(),
    startClientReports(),
    startSitemapWatch(),
    startMaps(),
    startProofs(),
    startQueue(),
    startRulebook(),
    startBrainNews(),
    startLinkMap(),
    startShelf(),
    startNameAccuracy(),
    startGoogleUpdates(),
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
  idleTimeout: 60,
  maxRequestBodySize: 8 * 1024 * 1024,
  fetch: (req, srv) => app.fetch(req, { server: srv }),
});

const gz = (s: string) => (Bun.gzipSync(new TextEncoder().encode(s)).length / 1024).toFixed(1);
console.log(
  `RankTape ${config.version} → ${config.appUrl} (port ${server.port})  tracker ${gz(scripts.trackerJs)} KB · widget ${gz(scripts.widgetJs)} KB gzipped` +
    (restoredSessions || restoredLive ? `  · restored ${restoredSessions} visits, ${restoredLive} live visitors` : '') +
    (trial ? '  · trial copy: no background work, nothing saved over the live app' : ''),
);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[shutdown] ${signal}: saving state…`);
  clearInterval(purgeTimer);
  clearInterval(salesTimer);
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
