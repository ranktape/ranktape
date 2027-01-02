import { config, useSavedSettings } from '../config';
import { db } from '../db/app';
import { decryptSecret, encryptSecret } from '../lib/crypto';

/**
 * Keys and settings this server itself uses: from .env, or saved on Grow > Connect by the person who runs it.
 * A saved one is stored encrypted, and a secret one is never shown again.
 */
export const SERVER_KEYS = {
  /** one-click logins to other platforms */
  composio: { env: 'COMPOSIO_API_KEY', secret: true },
  smtp: { env: 'SMTP_URL', secret: true },
  /** email through Resend, for who has a key there, and the address it comes from */
  resend: { env: 'RESEND_API_KEY', secret: true },
  email_from: { env: 'EMAIL_FROM', secret: false },
  /** where "Talk to us" writes to */
  contact_email: { env: 'CONTACT_EMAIL', secret: false },
  /** the bucket the daily backups go to */
  backup_url: { env: 'BACKUP_S3_URL', secret: false },
  backup_key: { env: 'BACKUP_S3_KEY', secret: true },
  backup_secret: { env: 'BACKUP_S3_SECRET', secret: true },
  /** bought search data (DataForSEO): the account's login and its API password */
  dataforseo_login: { env: 'DATAFORSEO_LOGIN', secret: false },
  dataforseo_password: { env: 'DATAFORSEO_PASSWORD', secret: true },
  /** "Sign in with Google" */
  google_id: { env: 'GOOGLE_CLIENT_ID', secret: false },
  google_secret: { env: 'GOOGLE_CLIENT_SECRET', secret: true },
  /** '1' once Google has finished its check of us: every note about its warning goes (components/ToGoogle.tsx) */
  google_checked: { env: 'GOOGLE_CHECKED', secret: false },
  /** our Vercel integration: its client id and secret (which also signs Vercel's webhooks), and its URL slug */
  vercel_id: { env: 'VERCEL_CLIENT_ID', secret: false },
  vercel_secret: { env: 'VERCEL_CLIENT_SECRET', secret: true },
  vercel_slug: { env: 'VERCEL_INTEGRATION_SLUG', secret: false },
  /** our app at Supabase (connect/supabase.ts), saved on Grow > Connect by the person who runs this server */
  supabase_id: { env: 'SUPABASE_OAUTH_ID', secret: false },
  supabase_secret: { env: 'SUPABASE_OAUTH_SECRET', secret: true },
  /**
   * our app on GitHub (connect/github.ts), made there with one press: its name in addresses, its sign-in, its
   * webhook's secret
   */
  github_slug: { env: '', secret: false },
  github_id: { env: '', secret: false },
  github_secret: { env: '', secret: true },
  github_hook: { env: '', secret: true },
  /** the one-press apps a real sign-in has worked with (connect/own.ts); customers see only these */
  proved: { env: '', secret: false },
  /** the brain's words written by a small AI model (notice/write.ts): an Anthropic API key */
  anthropic: { env: 'ANTHROPIC_API_KEY', secret: true },
} as const satisfies Record<string, { env: string; secret: boolean }>;
export type ServerKey = keyof typeof SERVER_KEYS;

const saved = new Map<ServerKey, { value: string; at: number }>();
// The settings read what is saved here first (config.ts can't import this file: it would go round in a
// circle).
useSavedSettings((name) => saved.get(name as ServerKey)?.value ?? null);

/** Read once at startup, so asking for a key is instant everywhere after that. */
export async function loadServerKeys(): Promise<void> {
  for (const r of await db.all<{ name: string; value_enc: string; at: number }>(
    'SELECT name, value_enc, at FROM server_keys',
  )) {
    if (!(r.name in SERVER_KEYS)) continue;
    try {
      saved.set(r.name as ServerKey, { value: decryptSecret(r.value_enc), at: Number(r.at) });
    } catch {
      console.error(`[keys] the ${r.name} key could not be read. Save it again in Settings.`);
    }
  }
  await loadOwner();
}

export function serverKey(name: ServerKey): string | null {
  const envName = SERVER_KEYS[name].env;
  return saved.get(name)?.value ?? ((envName && process.env[envName]) || null);
}

export async function setServerKey(name: ServerKey, value: string, now = Date.now()): Promise<void> {
  await db.run(
    'INSERT INTO server_keys (name, value_enc, at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value_enc = excluded.value_enc, at = excluded.at',
    name,
    encryptSecret(value),
    now,
  );
  saved.set(name, { value, at: now });
}

export async function removeServerKey(name: ServerKey): Promise<void> {
  await db.run('DELETE FROM server_keys WHERE name = ?', name);
  saved.delete(name);
}

/** Whether each key is set and when. Never a secret one's value. */
export function serverKeyStates(): Array<{ name: ServerKey; set: boolean; at: number | null; value?: string }> {
  return (Object.keys(SERVER_KEYS) as ServerKey[]).map((name) => {
    const value = serverKey(name);
    return {
      name,
      set: Boolean(value),
      at: saved.get(name)?.at ?? null,
      ...(value && !SERVER_KEYS[name].secret ? { value } : {}),
    };
  });
}

/** When a key was saved on a screen (null: never, or it comes from the server's settings file). */
export const savedAt = (name: ServerKey): number | null => saved.get(name)?.at ?? null;

let firstOwner: string | null = null;

/**
 * Who runs this server, when OWNER_EMAILS doesn't say: the first real account ever made here, as in most apps
 * people host themselves. It's written down once and never worked out again, so it can't pass to a customer
 * if that account goes.
 */
async function loadOwner(): Promise<void> {
  const row = await db.get<{ value_enc: string }>("SELECT value_enc FROM server_keys WHERE name = 'owner'");
  if (row) {
    try {
      firstOwner = decryptSecret(row.value_enc);
    } catch {
      console.error('[keys] the owner could not be read.');
    }
    return;
  }
  const oldest = await db.get<{ email: string }>(
    "SELECT email FROM users WHERE email NOT LIKE '%@example.com' ORDER BY created_at ASC LIMIT 1",
  );
  if (!oldest) return;
  firstOwner = oldest.email.trim().toLowerCase();
  await db.run(
    "INSERT INTO server_keys (name, value_enc, at) VALUES ('owner', ?, ?) ON CONFLICT(name) DO NOTHING",
    encryptSecret(firstOwner),
    Date.now(),
  );
}

export const isOwner = (email: string): boolean => {
  const who = email.trim().toLowerCase();
  return config.ownerEmails.length ? config.ownerEmails.includes(who) : who === firstOwner;
};
