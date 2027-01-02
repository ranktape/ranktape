import { db } from '../db/app';
import { decryptSecret, encryptSecret, randomId } from '../lib/crypto';
import { tell } from '../lib/fellback';

type IntegrationStatus = 'waiting' | 'ok' | 'error';

export interface Integration {
  id: string;
  site_id: string;
  provider: string;
  config: Record<string, unknown>;
  status: IntegrationStatus;
  has_secret: boolean;
  /** a second secret, for the payment company's test-mode webhook: what it signs is a test and never counts */
  has_test_secret: boolean;
  created_at: number;
  updated_at: number;
  last_event_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
  events_received: number;
  test_events: number;
}

interface Row extends Omit<Integration, 'config' | 'has_secret'> {
  config: string;
  secret_enc: string | null;
}

function fromRow(r: Row): Integration {
  const { secret_enc, config, ...rest } = r;
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(config);
  } catch (e) {
    // We wrote it ourselves, so unreadable means something broke: empty settings stand in.
    tell("[integrations] reading a connection's settings", r.id, e);
  }
  // Anything stored encrypted (a name ending in Enc: the test secret, a store's API key) never leaves this
  // file.
  const shown = Object.fromEntries(Object.entries(parsed).filter(([k]) => !k.endsWith('Enc')));
  return {
    ...rest,
    config: shown,
    has_secret: !!secret_enc,
    has_test_secret: typeof parsed.testSecretEnc === 'string',
  };
}

export async function listIntegrations(siteId: string): Promise<Integration[]> {
  return (await db.all<Row>('SELECT * FROM integrations WHERE site_id = ? ORDER BY created_at', siteId)).map(fromRow);
}

export async function getIntegration(id: string): Promise<Integration | null> {
  const r = await db.get<Row>('SELECT * FROM integrations WHERE id = ?', id);
  return r ? fromRow(r) : null;
}

export async function integrationFor(siteId: string, provider: string): Promise<Integration | null> {
  const r = await db.get<Row>('SELECT * FROM integrations WHERE site_id = ? AND provider = ?', siteId, provider);
  return r ? fromRow(r) : null;
}

/** The decrypted secret (server side only). */
export async function integrationSecret(id: string): Promise<string | null> {
  const r = await db.get<{ secret_enc: string | null }>('SELECT secret_enc FROM integrations WHERE id = ?', id);
  if (!r?.secret_enc) return null;
  try {
    return decryptSecret(r.secret_enc);
  } catch (e) {
    // Sealed with another APP_SECRET: the owner pastes it again (proveConnection says so).
    tell('[revenue] opening a saved secret', id, e);
    return null;
  }
}

/** The secret of the payment company's test-mode webhook, when there is one (server side only). */
export function integrationTestSecret(id: string): Promise<string | null> {
  return integrationHidden(id, 'testSecretEnc');
}

/** A value kept encrypted in the settings (a name ending in Enc), decrypted, server side only. */
export async function integrationHidden(id: string, key: `${string}Enc`): Promise<string | null> {
  const r = await db.get<{ config: string }>('SELECT config FROM integrations WHERE id = ?', id);
  try {
    const enc = r ? (JSON.parse(r.config) as Record<string, unknown>)[key] : undefined;
    return typeof enc === 'string' ? decryptSecret(enc) : null;
  } catch (e) {
    console.error('[integrations] a saved secret could not be read', id, key, (e as Error).message);
    return null;
  }
}

/**
 * The stored settings merged with a change, inside one statement. Its two values: the names to take out, as a
 * JSON list (the test-mode secret, or a kept-encrypted value being cleared), then the change as JSON. Both
 * are sent as text and turned into JSON here (`?::text::jsonb`): sent into a `jsonb` slot, the driver
 * (postgres.js, prepared) would make the text a JSON string, and "[]" or "{…}" would arrive as a string.
 * Written out in full (no pieces joined at runtime) so sql-statements.test.ts checks it.
 */
const MERGED = `(((CASE WHEN config IS NULL OR config = '' THEN '{}'::jsonb ELSE config::jsonb END) - ARRAY(SELECT jsonb_array_elements_text(?::text::jsonb))) || ?::text::jsonb)::text`;

/**
 * Create, or update in place (same id, so the webhook URL never changes). testSecret is the secret of a
 * second webhook the payment company keeps for test mode; it's kept encrypted like the first, inside config.
 */
export async function saveIntegration(
  siteId: string,
  provider: string,
  patch: {
    secret?: string | null;
    testSecret?: string | null;
    config?: Record<string, unknown>;
    hidden?: Record<`${string}Enc`, string | null>;
  },
  now = Date.now(),
): Promise<Integration> {
  const existing = await integrationFor(siteId, provider);
  const enc = patch.secret === undefined ? undefined : patch.secret ? encryptSecret(patch.secret) : null;
  // When the secret was saved: from then on, silence from the payment company means something.
  const stamp = {
    ...(enc ? { secretAt: now } : {}),
    ...(patch.testSecret ? { testSecretEnc: encryptSecret(patch.testSecret), testSecretAt: now } : {}),
    ...sealed(patch.hidden),
  };
  if (!existing) {
    const id = randomId(16);
    await db.run(
      'INSERT INTO integrations (id, site_id, provider, secret_enc, config, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      siteId,
      provider,
      enc ?? null,
      JSON.stringify({ ...(patch.config ?? {}), ...stamp }),
      'waiting',
      now,
      now,
    );
    return (await getIntegration(id))!;
  }
  // Merged by the database in the same statement, not read here and written back: two changes at the same
  // moment (a read saving where it got to while a drain saves that it was made) each keep the other's. A
  // saved secret (a name ending in Enc) stays unless this change clears it.
  const changes = JSON.stringify({ ...(patch.config ?? {}), ...stamp });
  const gone = JSON.stringify([
    ...(patch.testSecret === null ? ['testSecretEnc'] : []),
    ...Object.entries(patch.hidden ?? {}).flatMap(([k, v]) => (v === null ? [k] : [])),
  ]);
  if (enc === undefined)
    await db.run(
      `UPDATE integrations SET config = ${MERGED}, updated_at = ? WHERE id = ?`,
      gone,
      changes,
      now,
      existing.id,
    );
  // A new secret starts over: the next good delivery proves it works.
  else
    await db.run(
      `UPDATE integrations SET secret_enc = ?, config = ${MERGED}, updated_at = ?, status = 'waiting', last_error = NULL WHERE id = ?`,
      enc,
      gone,
      changes,
      now,
      existing.id,
    );
  return (await getIntegration(existing.id))!;
}

/** Values to keep encrypted, sealed; a null one is left out (saveIntegration removes it). */
function sealed(hidden: Record<string, string | null> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(hidden ?? {}).flatMap(([k, v]) => (v ? [[k, encryptSecret(v)]] : [])));
}

export async function deleteIntegration(siteId: string, id: string): Promise<boolean> {
  return (await db.run('DELETE FROM integrations WHERE site_id = ? AND id = ?', siteId, id)).changes > 0;
}

/** Record the outcome of a delivery. A bad signature only flips the status if we never saw a good one. */
export async function markIntegration(
  id: string,
  r: { ok: true; test?: boolean; sale?: boolean } | { ok: false; error: string },
  now = Date.now(),
): Promise<void> {
  if (r.ok) {
    // events_received counts deliveries that carried a sale or a refund: a signed event that isn't one (a
    // failed payment, an event we don't read) proves the connection, but is no sale to show.
    const sale = !r.test && r.sale !== false;
    await db.run(
      `UPDATE integrations SET status = 'ok', last_event_at = ?, events_received = events_received + ?, test_events = test_events + ? WHERE id = ?`,
      now,
      sale ? 1 : 0,
      r.test ? 1 : 0,
      id,
    );
  } else {
    await db.run(
      `UPDATE integrations SET last_error = ?, last_error_at = ?, status = CASE WHEN status = 'ok' THEN 'ok' ELSE 'error' END WHERE id = ?`,
      r.error.slice(0, 300),
      now,
      id,
    );
  }
}

export async function setIntegrationStatus(
  id: string,
  status: IntegrationStatus,
  error: string | null = null,
  now = Date.now(),
): Promise<void> {
  await db.run(
    'UPDATE integrations SET status = ?, last_error = ?, last_error_at = COALESCE(?::bigint, last_error_at), updated_at = ? WHERE id = ?',
    status,
    error,
    error ? now : null,
    now,
    id,
  );
}
