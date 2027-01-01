import { config, useSavedSettings } from '../config';
import { db } from '../db/app';
import { decryptSecret, encryptSecret } from '../lib/crypto';

export const SERVER_KEYS = {
  composio: { env: 'COMPOSIO_API_KEY', secret: true },
  smtp: { env: 'SMTP_URL', secret: true },
  resend: { env: 'RESEND_API_KEY', secret: true },
  email_from: { env: 'EMAIL_FROM', secret: false },
  contact_email: { env: 'CONTACT_EMAIL', secret: false },
  backup_url: { env: 'BACKUP_S3_URL', secret: false },
  backup_key: { env: 'BACKUP_S3_KEY', secret: true },
  backup_secret: { env: 'BACKUP_S3_SECRET', secret: true },
  dataforseo_login: { env: 'DATAFORSEO_LOGIN', secret: false },
  dataforseo_password: { env: 'DATAFORSEO_PASSWORD', secret: true },
  google_id: { env: 'GOOGLE_CLIENT_ID', secret: false },
  google_secret: { env: 'GOOGLE_CLIENT_SECRET', secret: true },
  google_checked: { env: 'GOOGLE_CHECKED', secret: false },
  vercel_id: { env: 'VERCEL_CLIENT_ID', secret: false },
  vercel_secret: { env: 'VERCEL_CLIENT_SECRET', secret: true },
  vercel_slug: { env: 'VERCEL_INTEGRATION_SLUG', secret: false },
  supabase_id: { env: 'SUPABASE_OAUTH_ID', secret: false },
  supabase_secret: { env: 'SUPABASE_OAUTH_SECRET', secret: true },
  github_slug: { env: '', secret: false },
  github_id: { env: '', secret: false },
  github_secret: { env: '', secret: true },
  github_hook: { env: '', secret: true },
  proved: { env: '', secret: false },
  anthropic: { env: 'ANTHROPIC_API_KEY', secret: true },
} as const satisfies Record<string, { env: string; secret: boolean }>;
export type ServerKey = keyof typeof SERVER_KEYS;

const saved = new Map<ServerKey, { value: string; at: number }>();
useSavedSettings((name) => saved.get(name as ServerKey)?.value ?? null);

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

export const savedAt = (name: ServerKey): number | null => saved.get(name)?.at ?? null;

let firstOwner: string | null = null;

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
