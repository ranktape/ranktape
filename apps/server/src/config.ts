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

function appSecret(): string {
  if (env.APP_SECRET) {
    if (env.APP_SECRET.length < 32) throw new Error('APP_SECRET must be at least 32 characters.');
    return env.APP_SECRET;
  }
  if (isProd) throw new Error('APP_SECRET must be set in production (32+ random characters).');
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
const shortUrl = (env.SHORT_URL || `${appUrl}/l`).replace(/\/+$/, '');
const short = new URL(shortUrl);

export type TrustProxy = 'cloudflare' | 'vercel' | 'railway' | 'door' | 'proxy' | 'none' | 'any';

let readSaved: (name: string) => string | null = () => null;
export function useSavedSettings(reader: (name: string) => string | null): void {
  readSaved = reader;
}
const setting = (name: string, envName: string, fallback = ''): string => readSaved(name) || env[envName] || fallback;

export const config = {
  root,
  isProd,
  webMaps: env.WEB_MAPS === '1',
  port,
  version: '0.6.0',
  build: env.RANKTAPE_BUILD || '',
  clickhouseUrl: env.CLICKHOUSE_URL || 'http://127.0.0.1:8123',
  clickhouseDb: env.CLICKHOUSE_DB || 'ranktape',
  clickhouseUser: env.CLICKHOUSE_USER || 'default',
  clickhousePassword: env.CLICKHOUSE_PASSWORD || '',
  clickhouseReadsAtOnce: Math.max(1, Number(env.CLICKHOUSE_READS_AT_ONCE) || 24),
  clickhouseReadsPerSite: Math.max(1, Number(env.CLICKHOUSE_READS_PER_SITE) || 6),
  githubToken: env.GITHUB_TOKEN || '',
  dataDir,
  dashboardDist: resolve(root, 'apps/dashboard/dist'),
  cliTarball: resolve(root, 'packages/cli/ranktape-cli.tgz'),
  cliOnNpm: env.CLI_ON_NPM === '1',
  trackerEntry: resolve(root, 'packages/tracker/src/omh.ts'),
  widgetEntry: resolve(root, 'packages/tracker/src/live.ts'),
  earthEntry: resolve(root, 'packages/tracker/src/earth-embed.ts'),
  viewEntry: resolve(root, 'packages/tracker/src/view.ts'),
  lensEntry: resolve(root, 'packages/tracker/src/lens.ts'),
  recEntry: resolve(root, 'packages/tracker/src/rec.ts'),
  idEntry: resolve(root, 'packages/tracker/src/id.ts'),
  sessionTimeoutMs: 30 * 60 * 1000,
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
  mapUrl: (env.MAP_URL || appUrl).replace(/\/+$/, ''),
  shortHost: short.pathname === '/' || short.pathname === '' ? short.host : null,
  appSecret: appSecret(),
  trustProxy: (env.TRUST_PROXY || (isProd ? 'cloudflare' : 'any')) as TrustProxy,
  devGeo: isProd ? '' : (env.DEV_GEO ?? 'IN,Maharashtra,Mumbai,19.08,72.88'),
  devOrigins: isProd
    ? []
    : ['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${port}`, `http://127.0.0.1:${port}`],

  proxy: {
    target: (env.PROXY_TARGET || (isProd ? '' : 'proxy.ranktape.local')).toLowerCase(),
    cfZoneId: env.CF_SAAS_ZONE_ID || '',
    cfToken: env.CF_SAAS_API_TOKEN || '',
  },

  originSecret: (() => {
    if (env.REQUIRE_ORIGIN_SECRET !== '1') return '';
    const s = env.ORIGIN_SECRET || '';
    if (s.length < 32) throw new Error('REQUIRE_ORIGIN_SECRET=1 needs ORIGIN_SECRET with 32+ characters.');
    return s;
  })(),

  trial: env.TRIAL === '1',

  signupOpen: env.SIGNUP_OPEN === '1',
  demoLogin: env.DEMO_LOGIN === '1',

  get contactEmail(): string {
    return setting('contact_email', 'CONTACT_EMAIL');
  },

  email: {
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
    get checked(): boolean {
      return setting('google_checked', 'GOOGLE_CHECKED') === '1';
    },
    serviceAccount: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  },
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
    api: ((!isProd && env.VERCEL_API_URL) || 'https://api.vercel.com').replace(/\/+$/, ''),
    site: ((!isProd && env.VERCEL_SITE_URL) || 'https://vercel.com').replace(/\/+$/, ''),
  },
  fxUrl: env.FX_URL || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
  pictures: {
    on: env.PICTURES === '1',
  },
  brainAi: {
    get key(): string {
      return setting('anthropic', 'ANTHROPIC_API_KEY');
    },
    model: env.BRAIN_AI_MODEL || 'claude-haiku-5-5',
  },
  backup: {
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
