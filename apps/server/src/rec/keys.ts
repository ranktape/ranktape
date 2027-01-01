import { Hono } from 'hono';
import { SHARE_RE } from '@ranktape/shared/src/passkey';
import { db, type Site } from '../db/app';
import { listMembers, roleIn, ROLE_RANK } from '../auth/accounts';
import type { AppEnv } from '../auth/middleware';
import { personOnly, siteAccess } from '../auth/middleware';
import { config } from '../config';
import { randomId } from '../lib/crypto';
import { HttpError, readJson } from '../lib/http';
import { PUBLIC_KEY_RE } from '@ranktape/shared/src/seal';

export const MOST_PASSKEYS = 10;
const MOST_SHARES = 300;

const CREDENTIAL_RE = /^[A-Za-z0-9_-]{16,1400}$/;
const SALT_RE = /^[A-Za-z0-9_-]{43}$/;
const ID_RE = /^[A-Za-z0-9]{6,32}$/;

interface PasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  rp_id: string;
  salt: string;
  public_key: string;
  name: string;
  created_at: number;
}

const shown = (k: PasskeyRow) => ({
  id: k.id,
  credential_id: k.credential_id,
  rp_id: k.rp_id,
  salt: k.salt,
  public_key: k.public_key,
  name: k.name,
  created_at: Number(k.created_at),
});

function ourSiteName(rp: string): boolean {
  const hosts = [config.appOrigin, ...config.devOrigins].map((o) => (URL.canParse(o) ? new URL(o).hostname : ''));
  return hosts.includes(rp);
}

export const keyRoutes = new Hono<AppEnv>();

keyRoutes.get('/', async (c) => {
  const user = personOnly(c, 'see the passkeys that keep recording keys');
  const rows = await db.all<PasskeyRow>('SELECT * FROM passkey_keys WHERE user_id = ? ORDER BY created_at', user.id);
  return c.json({ keys: rows.map(shown) });
});

keyRoutes.post('/', async (c) => {
  const user = personOnly(c, 'keep recording keys with a passkey');
  const b = ((await readJson(c)) ?? {}) as Record<string, unknown>;
  const credential = String(b.credential_id ?? '');
  const rp = String(b.rp_id ?? '');
  const salt = String(b.salt ?? '');
  const publicKey = String(b.public_key ?? '');
  const name = String(b.name ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!CREDENTIAL_RE.test(credential) || !SALT_RE.test(salt) || !PUBLIC_KEY_RE.test(publicKey))
    throw new HttpError(400, 'That passkey key isn’t complete.');
  if (!ourSiteName(rp)) throw new HttpError(400, 'That passkey belongs to another website.');
  const have = await db.all<PasskeyRow>('SELECT * FROM passkey_keys WHERE user_id = ?', user.id);
  const same = have.find((k) => k.credential_id === credential);
  if (same) {
    if (same.public_key !== publicKey || same.salt !== salt)
      throw new HttpError(409, 'This passkey already keeps a different key. Remove it first.');
    return c.json({ key: shown(same) });
  }
  if (have.length >= MOST_PASSKEYS)
    throw new HttpError(400, `Keep at most ${MOST_PASSKEYS} passkeys. Remove one first.`);
  const row: PasskeyRow = {
    id: randomId(16),
    user_id: user.id,
    credential_id: credential,
    rp_id: rp,
    salt,
    public_key: publicKey,
    name,
    created_at: Date.now(),
  };
  await db.run(
    'INSERT INTO passkey_keys (id, user_id, credential_id, rp_id, salt, public_key, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    row.id,
    row.user_id,
    row.credential_id,
    row.rp_id,
    row.salt,
    row.public_key,
    row.name,
    row.created_at,
  );
  return c.json({ key: shown(row) }, 201);
});

keyRoutes.delete('/:id', async (c) => {
  const user = personOnly(c, 'remove a passkey');
  const id = c.req.param('id');
  const row = ID_RE.test(id)
    ? await db.get<PasskeyRow>('SELECT * FROM passkey_keys WHERE id = ? AND user_id = ?', id, user.id)
    : undefined;
  if (!row) throw new HttpError(404, 'Passkey not found');
  await db.together([
    ['DELETE FROM key_shares WHERE key_id = ?', id],
    ['DELETE FROM passkey_keys WHERE id = ?', id],
  ]);
  return c.json({ ok: true });
});

export const siteKeyRoutes = new Hono<AppEnv>();

interface ShareRow {
  id: string;
  site_id: string;
  key_id: string;
  user_id: string;
  lock_key: string;
  box: string;
}

const lockOf = (site: Site) => site.settings.rec?.key ?? '';

siteKeyRoutes.get('/:site/keys', async (c) => {
  const user = personOnly(c, 'open recording keys');
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  const lock = lockOf(site);
  const mine = await db.all<ShareRow>(
    'SELECT id, key_id, lock_key, box FROM key_shares WHERE site_id = ? AND user_id = ? ORDER BY created_at DESC',
    site.id,
    user.id,
  );
  if (ROLE_RANK[role] < ROLE_RANK.admin || !site.team_id) return c.json({ lock, mine, team: [] });
  const members = await listMembers(site.team_id);
  const keys = members.length
    ? await db.all<PasskeyRow>(
        `SELECT * FROM passkey_keys WHERE user_id IN (${members.map(() => '?').join(', ')}) ORDER BY created_at`,
        ...members.map((m) => m.id),
      )
    : [];
  const held = new Set(
    (
      await db.all<{ key_id: string }>(
        'SELECT key_id FROM key_shares WHERE site_id = ? AND lock_key = ?',
        site.id,
        lock,
      )
    ).map((r) => r.key_id),
  );
  const team = members.map((m) => ({
    user_id: m.id,
    name: m.name || m.email,
    you: m.id === user.id,
    keys: keys
      .filter((k) => k.user_id === m.id)
      .map((k) => ({
        id: k.id,
        public_key: k.public_key,
        name: k.name,
        created_at: Number(k.created_at),
        holds: !!lock && held.has(k.id),
      })),
  }));
  return c.json({ lock, mine, team });
});

siteKeyRoutes.post('/:site/keys/shares', async (c) => {
  const user = personOnly(c, 'give a recording key');
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  const b = ((await readJson(c)) ?? {}) as Record<string, unknown>;
  const keyId = String(b.key_id ?? '');
  const lock = String(b.lock_key ?? '');
  const box = String(b.box ?? '');
  if (!lockOf(site)) throw new HttpError(400, 'This site has no recording key yet.');
  if (lock !== lockOf(site)) throw new HttpError(409, 'The site’s recording key changed. Open the page again.');
  if (!SHARE_RE.test(box)) throw new HttpError(400, 'That isn’t a locked key.');
  const key = ID_RE.test(keyId)
    ? await db.get<PasskeyRow>('SELECT * FROM passkey_keys WHERE id = ?', keyId)
    : undefined;
  if (!key || !site.team_id || !(await roleIn(site.team_id, key.user_id)))
    throw new HttpError(404, 'Passkey not found');
  if (key.user_id !== user.id && ROLE_RANK[role] < ROLE_RANK.admin)
    throw new HttpError(403, 'Only an admin can give the key to someone else.', 'forbidden');
  const count =
    (await db.get<{ n: number }>('SELECT count(*) AS n FROM key_shares WHERE site_id = ?', site.id))?.n ?? 0;
  if (Number(count) >= MOST_SHARES)
    throw new HttpError(400, 'This site holds as many keys as it can. Remove old passkeys first.');
  const id = randomId(16);
  await db.together([
    ['DELETE FROM key_shares WHERE site_id = ? AND key_id = ? AND lock_key = ?', site.id, key.id, lock],
    [
      'INSERT INTO key_shares (id, site_id, key_id, user_id, lock_key, box, shared_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      site.id,
      key.id,
      key.user_id,
      lock,
      box,
      user.id,
      Date.now(),
    ],
  ]);
  return c.json({ id }, 201);
});

siteKeyRoutes.delete('/:site/keys/shares/:id', async (c) => {
  const user = personOnly(c, 'take back a recording key');
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  const id = c.req.param('id');
  const row = ID_RE.test(id)
    ? await db.get<ShareRow>('SELECT * FROM key_shares WHERE id = ? AND site_id = ?', id, site.id)
    : undefined;
  if (!row) throw new HttpError(404, 'Key not found');
  if (row.user_id !== user.id && ROLE_RANK[role] < ROLE_RANK.admin)
    throw new HttpError(403, 'Only an admin can take back someone else’s key.', 'forbidden');
  await db.run('DELETE FROM key_shares WHERE id = ?', id);
  return c.json({ ok: true });
});
