import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { tell } from './lib/fellback';

const root = resolve(import.meta.dir, '../../..');
const env = process.env;
const isProd = env.NODE_ENV === 'production';
const port = Number(env.PORT || 3300);
const dataDir = resolve(root, env.DATA_DIR || '.data');
mkdirSync(dataDir, { recursive: true });

/** Secret used to sign sessions and encrypt stored API secrets. Required in production. */
function appSecret(): string {
  if (env.APP_SECRET) {
    if (env.APP_SECRET.length < 32) throw new Error('APP_SECRET must be at least 32 characters.');
    return env.APP_SECRET;
  }
  if (isProd) throw new Error('APP_SECRET must be set in production (32+ random characters).');
  // Local development: create one and keep it, so logins and stored secrets survive restarts.
  const file = resolve(dataDir, 'dev-secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const s = randomBytes(32).toString('hex');
  writeFileSync(file, s, { mode: 0o600 });
  return s;
}

function savedPublicUrl(): string {
  if (isProd || env.NODE_ENV === 'test') return '';
  try {
    return readFileSync(resolve(dataDir, 'public-url'), 'utf8').trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      tell('[config] reading the saved public address', 'this computer', e);
    return '';
  }
}

const appUrl = (env.APP_URL || savedPublicUrl() || `http://localhost:${port}`).replace(/\/+$/, '');
/** Base for short links: a dedicated domain (https://rt.link) or a path on the app (…/l). */
const shortUrl = (env.SHORT_URL || `${appUrl}/l`).replace(/\/+$/, '');
const short = new URL(shortUrl);

export type TrustProxy = 'cloudflare' | 'vercel' | 'railway' | 'door' | 'proxy' | 'none' | 'any';

/**
 * Settings that can also be saved on a screen (Grow > Connect) by the person who runs this server. They're
 * kept encrypted in the app database (ops/keys.ts), and a saved one wins over the environment.
 */
let readSaved: (name: string) => string | null = () => null;
export function useSavedSettings(reader: (name: string) => string | null): void {
  readSaved = reader;
}
const setting = (name: string, envName: string, fallback = ''): string => readSaved(name) || env[envName] || fallback;

export const config = {
  root,
  isProd,
  /**
   * The public maps of the web (who links to whom, and old copies of every website): gigabytes to read, so a
   * server can go without.
   */
  webMaps: env.WEB_MAPS === '1',
  port,
  version: (JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string }).version,
  /**
   * The commit this image was built from (deploy.yml passes it to deploy/Dockerfile); empty when run from the
   * code.
   */
  build: env.RANKTAPE_BUILD || '',
  clickhouseUrl: env.CLICKHOUSE_URL || 'http://127.0.0.1:8123',
  clickhouseDb: env.CLICKHOUSE_DB || 'ranktape',
  clickhouseUser: env.CLICKHOUSE_USER || 'default',
  clickhousePassword: env.CLICKHOUSE_PASSWORD || '',
  /**
   * Reports the database works on at once (db/line.ts). Keep it under the database's own limit (40 in
   * deploy/clickhouse/ranktape.xml) minus the 4 places saving visits uses, so a visit always finds one.
   */
  clickhouseReadsAtOnce: Math.max(1, Number(env.CLICKHOUSE_READS_AT_ONCE) || 24),
  /** Of those, how many one website may hold at once, so one huge site's slow reports never fill the line. */
  clickhouseReadsPerSite: Math.max(1, Number(env.CLICKHOUSE_READS_PER_SITE) || 6),
  /**
   * optional: a GitHub token without any scope lifts the account checks from 60 to 5,000 an hour
   * (mentions/handles.ts)
   */
  githubToken: env.GITHUB_TOKEN || '',
  dataDir,
  dashboardDist: resolve(root, 'apps/dashboard/dist'),
  /** the `ranktape` CLI as an npm tarball, so `npx <this address>` works before and without npm */
  cliTarball: resolve(root, 'packages/cli/ranktape-cli.tgz'),
  /** 1 = `npx ranktape` is published on npm: show that shorter command */
  cliOnNpm: env.CLI_ON_NPM === '1',
  trackerEntry: resolve(root, 'packages/tracker/src/rt.ts'),
  widgetEntry: resolve(root, 'packages/tracker/src/live.ts'),
  earthEntry: resolve(root, 'packages/tracker/src/earth-embed.ts'),
  viewEntry: resolve(root, 'packages/tracker/src/view.ts'),
  lensEntry: resolve(root, 'packages/tracker/src/lens.ts'),
  recEntry: resolve(root, 'packages/tracker/src/rec.ts'),
  idEntry: resolve(root, 'packages/tracker/src/id.ts'),
  /** inactivity gap that starts a new session */
  sessionTimeoutMs: 30 * 60 * 1000,
  /**
   * robots posing as people are turned away (ingest/posing.ts). KEEP_ROBOTS_OUT=0 counts them again, if it
   * ever errs.
   */
  keepRobotsOut: env.KEEP_ROBOTS_OUT !== '0',

  appUrl,
  demoSiteUrl: `http://localhost:${env.DEMO_PORT || 3400}`,
  appOrigin: new URL(appUrl).origin,
  oldOrigins: (env.OLD_APP_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new URL(s).origin)
    .filter((o) => o !== new URL(appUrl).origin),
  shortUrl,
  /** where the maps we keep for websites live (getfound/map.ts): /map/<key>/ on this address */
  mapUrl: (env.MAP_URL || appUrl).replace(/\/+$/, ''),
  /** set when short links live on their own domain: requests to this host are treated as short codes */
  shortHost: short.pathname === '/' || short.pathname === '' ? short.host : null,
  appSecret: appSecret(),
  /**
   * Which proxy headers to trust for visitor IP + location. cloudflare (production default) · vercel · none ·
   * any (local development only)
   */
  trustProxy: (env.TRUST_PROXY || (isProd ? 'cloudflare' : 'any')) as TrustProxy,
  /**
   * where local (localhost) visitors appear on the globe while developing:
   * "IN,Maharashtra,Mumbai,19.08,72.88"
   */
  devGeo: isProd ? '' : (env.DEV_GEO ?? 'IN,Maharashtra,Mumbai,19.08,72.88'),
  /** origins allowed to make logged-in changes (besides APP_URL) */
  devOrigins: isProd
    ? []
    : ['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${port}`, `http://127.0.0.1:${port}`],

  /**
   * Customers' own tracking domains: they point a name at `target`, and Cloudflare for SaaS issues the
   * certificate. Off in production until PROXY_TARGET is set.
   */
  proxy: {
    target: (env.PROXY_TARGET || (isProd ? '' : 'proxy.ranktape.local')).toLowerCase(),
    cfZoneId: env.CF_SAAS_ZONE_ID || '',
    cfToken: env.CF_SAAS_API_TOKEN || '',
  },

  /**
   * When a host gives the app its own public address (Railway), only requests carrying this secret are
   * answered, so nobody can go around the .vercel.app address. Behind Caddy, Caddy checks it instead.
   */
  originSecret: (() => {
    if (env.REQUIRE_ORIGIN_SECRET !== '1') return '';
    const s = env.ORIGIN_SECRET || '';
    if (s.length < 32) throw new Error('REQUIRE_ORIGIN_SECRET=1 needs ORIGIN_SECRET with 32+ characters.');
    return s;
  })(),

  trial: env.TRIAL === '1',

  signupOpen: env.SIGNUP_OPEN === '1',
  /** one-click read-only demo login (for the public demo and local development) */
  demoLogin: env.DEMO_LOGIN === '1',

  /** where "Talk to us" writes to; empty hides it: an address nobody reads is worse than none */
  get contactEmail(): string {
    return setting('contact_email', 'CONTACT_EMAIL');
  },

  email: {
    /** Who our emails come from: an address on a domain verified at Resend. Never a domain that isn't yours. */
    get from(): string {
      return setting('email_from', 'EMAIL_FROM', isProd ? '' : 'RankTape <hello@example.com>');
    },
    get resendKey(): string {
      return setting('resend', 'RESEND_API_KEY');
    },
    get smtpUrl(): string {
      return setting('smtp', 'SMTP_URL');
    },
  },
  /** who runs this server: they see its key screen */
  ownerEmails: (env.OWNER_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
  google: {
    get clientId(): string {
      return setting('google_id', 'GOOGLE_CLIENT_ID');
    },
    get clientSecret(): string {
      return setting('google_secret', 'GOOGLE_CLIENT_SECRET');
    },
    /**
     * Google has checked this app. Until then it shows its own warning to whoever connects Search Console,
     * and lets 100 people do it.
     */
    get checked(): boolean {
      return setting('google_checked', 'GOOGLE_CHECKED') === '1';
    },
    /**
     * a service account's JSON key, as is or base64: lets customers connect Search Console by adding one
     * address
     */
    serviceAccount: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  },
  /**
   * Our Vercel integration (vercel/): its client id and secret from Vercel's Integration Console, and its URL
   * slug (vercel.com/integrations/<slug>). The secret also signs Vercel's webhooks. Off until the three are
   * in .env.
   */
  vercel: {
    get clientId(): string {
      return setting('vercel_id', 'VERCEL_CLIENT_ID');
    },
    get clientSecret(): string {
      return setting('vercel_secret', 'VERCEL_CLIENT_SECRET');
    },
    get slug(): string {
      return setting('vercel_slug', 'VERCEL_INTEGRATION_SLUG');
    },
    /** A stand-in Vercel for the browser check. Never in production: the secret goes there. */
    api: ((!isProd && env.VERCEL_API_URL) || 'https://api.vercel.com').replace(/\/+$/, ''),
    site: ((!isProd && env.VERCEL_SITE_URL) || 'https://vercel.com').replace(/\/+$/, ''),
  },
  fxUrl: env.FX_URL || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
  /** Release pictures (pictures/): PICTURES=1 says a picture worker with a browser runs somewhere. */
  pictures: {
    on: env.PICTURES === '1',
  },
  /** The brain's words written by a small AI model, checked by code (notice/write.ts). No key: templates only. */
  brainAi: {
    get key(): string {
      return setting('anthropic', 'ANTHROPIC_API_KEY');
    },
    model: env.BRAIN_AI_MODEL || 'claude-haiku-5-5',
  },
  backup: {
    /** S3-compatible bucket for the daily backups, e.g. a Cloudflare R2 bucket URL */
    get s3Url(): string {
      return setting('backup_url', 'BACKUP_S3_URL');
    },
    get s3Key(): string {
      return setting('backup_key', 'BACKUP_S3_KEY');
    },
    get s3Secret(): string {
      return setting('backup_secret', 'BACKUP_S3_SECRET');
    },
  },
};
