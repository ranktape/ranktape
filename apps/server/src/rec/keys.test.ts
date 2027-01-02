import { describe, expect, test } from 'bun:test';
import { openShare, personalKey, shareCode } from '@ranktape/shared/src/passkey';
import { codeBytes, keysFromCode, newCode, toB64 } from '@ranktape/shared/src/seal';
import { createApp } from '../app';
import {
  acceptInvite,
  createApiKey,
  createInvite,
  createSession,
  createTeam,
  createUser,
  removeMember,
  type Role,
} from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { config } from '../config';
import { createSite, db, updateSite } from '../db/app';
import { purgeAppData } from '../sites/purge';

/**
 * Recording keys kept with passkeys, end to end through the real routes and the real lock. A passkey's secret
 * is what WebAuthn's PRF extension would hand the browser; here it is made up, and it never goes to the
 * server.
 */

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const RP = new URL(config.appOrigin).hostname;
let n = 0;

async function person(tag: string) {
  const user = await createUser({ email: `${tag}-${stamp}-${++n}@example.com`, password: 'a long test password' });
  const cookie = `rt_s=${await createSession(user.id)}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
  };
  /** Keep a key with a made-up passkey: the browser's half of the work, then the one call to the server. */
  const passkey = async (fill: number) => {
    const secret = new Uint8Array(32).fill(fill);
    const mine = await personalKey(secret);
    const salt = toB64(new Uint8Array(32).fill(fill + 100));
    const r = await call('POST', '/api/keys', {
      credential_id: toB64(new Uint8Array(20).fill(fill)),
      rp_id: RP,
      salt,
      public_key: mine.publicKey,
      name: 'Laptop',
    });
    return { id: r.body.key.id as string, mine, secret, status: r.status };
  };
  return { user, call, passkey };
}

async function workspace() {
  const owner = await person('owner');
  const team = await createTeam('Keys', owner.user.id);
  const site = await createSite({ domain: `keys-${stamp}-${++n}.example.com`, teamId: team.id });
  const code = newCode();
  const lock = (await keysFromCode(code))!.publicKey;
  await updateSite(site.id, {
    settings: { ...site.settings, rec: { on: true, key: lock, keySince: Date.now(), rate: 0.25, text: 'show' } },
  });
  const join = async (role: Role) => {
    const p = await person(role);
    const { token } = await createInvite(team.id, p.user.email, role, owner.user.id);
    await acceptInvite(token, p.user);
    return p;
  };
  return { owner, team, site, code, lock, join };
}

describe('a person keeps a key with their passkey', () => {
  test('kept, listed, asked again with the same passkey, and refused when incomplete or for another website', async () => {
    const p = await person('one');
    const k = await p.passkey(1);
    expect(k.status).toBe(201);
    const list = await p.call('GET', '/api/keys');
    expect(list.body.keys.map((x: { public_key: string }) => x.public_key)).toEqual([k.mine.publicKey]);
    // The same passkey asked again gives the same key: nothing new is kept.
    expect((await p.passkey(1)).status).toBe(200);
    expect((await p.call('GET', '/api/keys')).body.keys.length).toBe(1);
    // The same passkey claiming another key is refused.
    const other = await personalKey(new Uint8Array(32).fill(9));
    expect(
      (
        await p.call('POST', '/api/keys', {
          credential_id: toB64(new Uint8Array(20).fill(1)),
          rp_id: RP,
          salt: toB64(new Uint8Array(32).fill(101)),
          public_key: other.publicKey,
        })
      ).status,
    ).toBe(409);
    expect(
      (await p.call('POST', '/api/keys', { credential_id: 'short', rp_id: RP, salt: 'x', public_key: other.publicKey }))
        .status,
    ).toBe(400);
    expect(
      (
        await p.call('POST', '/api/keys', {
          credential_id: toB64(new Uint8Array(20).fill(2)),
          rp_id: 'evil.example',
          salt: toB64(new Uint8Array(32)),
          public_key: other.publicKey,
        })
      ).body.error,
    ).toContain('another website');
  });

  test('at most ten passkeys a person', async () => {
    const p = await person('many');
    for (let i = 0; i < 10; i++) expect((await p.passkey(20 + i)).status).toBe(201);
    const eleventh = await personalKey(new Uint8Array(32).fill(40));
    const r = await p.call('POST', '/api/keys', {
      credential_id: toB64(new Uint8Array(20).fill(40)),
      rp_id: RP,
      salt: toB64(new Uint8Array(32)),
      public_key: eleventh.publicKey,
    });
    expect(r.status).toBe(400);
  });

  test('never for a key, a connected AI or a guest on a public dashboard', async () => {
    const w = await workspace();
    const { key } = await createApiKey(w.team.id, 'My AI', 'write', w.owner.user.id);
    const asKey = (method: string, path: string) =>
      app.request(path, { method, headers: { Authorization: `Bearer ${key}` } });
    expect((await asKey('GET', '/api/keys')).status).toBe(403);
    expect((await asKey('GET', `/api/sites/${w.site.id}/keys`)).status).toBe(403);
    await updateSite(w.site.id, {
      settings: {
        ...w.site.settings,
        public: true,
        rec: { on: true, key: w.lock, keySince: Date.now(), rate: 0.25, text: 'show' },
      },
    });
    expect((await app.request(`/api/sites/${w.site.id}/keys`)).status).toBe(401);
  });
});

describe('shares: the site key locked to a person', () => {
  test('the owner keeps the key with their passkey and opens it again on another device', async () => {
    const w = await workspace();
    const k = await w.owner.passkey(3);
    const box = await shareCode(w.code, w.site.id, w.lock, k.mine.publicKey);
    expect(
      (await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, { key_id: k.id, lock_key: w.lock, box }))
        .status,
    ).toBe(201);
    const got = await w.owner.call('GET', `/api/sites/${w.site.id}/keys`);
    expect(got.body.lock).toBe(w.lock);
    expect(got.body.mine.length).toBe(1);
    // Another device: the synced passkey gives the same secret, so the same key, which opens the share.
    const opened = await openShare(
      await personalKey(k.secret),
      got.body.mine[0].box,
      w.site.id,
      got.body.mine[0].lock_key,
    );
    expect(opened.code).toBe(w.code);
    expect(opened.key.publicKey).toBe(w.lock);
  });

  test('an admin gives a viewer the key; a viewer can keep their own but give nobody else theirs', async () => {
    const w = await workspace();
    const viewer = await w.join('viewer');
    const vk = await viewer.passkey(5);
    const ok = await w.owner.passkey(6);
    // The viewer sees no team list; the admin sees the viewer's passkey, not yet holding the key.
    expect((await viewer.call('GET', `/api/sites/${w.site.id}/keys`)).body.team).toEqual([]);
    const before = await w.owner.call('GET', `/api/sites/${w.site.id}/keys`);
    const theirs = before.body.team.find((m: { user_id: string }) => m.user_id === viewer.user.id);
    expect(theirs.keys.map((x: { id: string; holds: boolean }) => [x.id, x.holds])).toEqual([[vk.id, false]]);
    // A viewer can't give the key to the owner's passkey.
    const toOwner = await shareCode(w.code, w.site.id, w.lock, ok.mine.publicKey);
    expect(
      (
        await viewer.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
          key_id: ok.id,
          lock_key: w.lock,
          box: toOwner,
        })
      ).status,
    ).toBe(403);
    // The owner gives it to the viewer; the viewer opens it with their own passkey.
    const toViewer = await shareCode(w.code, w.site.id, w.lock, theirs.keys[0].public_key);
    expect(
      (
        await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
          key_id: vk.id,
          lock_key: w.lock,
          box: toViewer,
        })
      ).status,
    ).toBe(201);
    const mine = (await viewer.call('GET', `/api/sites/${w.site.id}/keys`)).body.mine;
    expect((await openShare(vk.mine, mine[0].box, w.site.id, w.lock)).code).toBe(w.code);
    const after = await w.owner.call('GET', `/api/sites/${w.site.id}/keys`);
    expect(after.body.team.find((m: { user_id: string }) => m.user_id === viewer.user.id).keys[0].holds).toBe(true);
  });

  test('refused: an old site key, no site key, a box that isn’t one, and a passkey from outside the workspace', async () => {
    const w = await workspace();
    const k = await w.owner.passkey(11);
    const box = await shareCode(w.code, w.site.id, w.lock, k.mine.publicKey);
    const stale = (await keysFromCode(newCode()))!.publicKey;
    expect(
      (await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, { key_id: k.id, lock_key: stale, box }))
        .status,
    ).toBe(409);
    expect(
      (
        await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
          key_id: k.id,
          lock_key: w.lock,
          box: 'nope',
        })
      ).status,
    ).toBe(400);
    const stranger = await person('stranger');
    const sk = await stranger.passkey(12);
    const toStranger = await shareCode(w.code, w.site.id, w.lock, sk.mine.publicKey);
    expect(
      (
        await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
          key_id: sk.id,
          lock_key: w.lock,
          box: toStranger,
        })
      ).status,
    ).toBe(404);
    // and the stranger can't read the site's shares at all
    expect((await stranger.call('GET', `/api/sites/${w.site.id}/keys`)).status).toBe(404);
    const bare = await createSite({ domain: `bare-${stamp}.example.com`, teamId: w.team.id });
    expect(
      (await w.owner.call('POST', `/api/sites/${bare.id}/keys/shares`, { key_id: k.id, lock_key: w.lock, box })).status,
    ).toBe(400);
  });

  test('removing someone takes their key back; deleting a passkey, an account or a site leaves nothing behind', async () => {
    const w = await workspace();
    const viewer = await w.join('viewer');
    const vk = await viewer.passkey(13);
    await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
      key_id: vk.id,
      lock_key: w.lock,
      box: await shareCode(w.code, w.site.id, w.lock, vk.mine.publicKey),
    });
    expect((await db.all('SELECT id FROM key_shares WHERE user_id = ?', viewer.user.id)).length).toBe(1);
    await removeMember(w.team.id, viewer.user.id);
    expect((await db.all('SELECT id FROM key_shares WHERE user_id = ?', viewer.user.id)).length).toBe(0);
    expect((await viewer.call('GET', `/api/sites/${w.site.id}/keys`)).status).toBe(404);
    expect((await viewer.call('GET', `/api/sites/${w.site.id}/recordings`)).status).toBe(404);

    const ok = await w.owner.passkey(14);
    await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
      key_id: ok.id,
      lock_key: w.lock,
      box: await shareCode(w.code, w.site.id, w.lock, ok.mine.publicKey),
    });
    expect((await w.owner.call('DELETE', `/api/keys/${ok.id}`)).status).toBe(200);
    expect((await db.all('SELECT id FROM key_shares WHERE key_id = ?', ok.id)).length).toBe(0);

    const leaver = await person('leaver');
    await leaver.passkey(15);
    await deleteAccount(leaver.user);
    expect((await db.all('SELECT id FROM passkey_keys WHERE user_id = ?', leaver.user.id)).length).toBe(0);

    // A deleted site's shares go with it.
    const sk = await w.owner.passkey(18);
    await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
      key_id: sk.id,
      lock_key: w.lock,
      box: await shareCode(w.code, w.site.id, w.lock, sk.mine.publicKey),
    });
    expect((await db.all('SELECT id FROM key_shares WHERE site_id = ?', w.site.id)).length).toBeGreaterThan(0);
    await purgeAppData(w.site.id);
    expect((await db.all('SELECT id FROM key_shares WHERE site_id = ?', w.site.id)).length).toBe(0);
  });
});

test('a copy of our whole key store opens nothing: no code, no secret, no private half in it', async () => {
  const w = await workspace();
  const viewer = await w.join('viewer');
  const keys = [await w.owner.passkey(16), await viewer.passkey(17)];
  for (const k of keys)
    await w.owner.call('POST', `/api/sites/${w.site.id}/keys/shares`, {
      key_id: k.id,
      lock_key: w.lock,
      box: await shareCode(w.code, w.site.id, w.lock, k.mine.publicKey),
    });
  const dump = JSON.stringify([await db.all('SELECT * FROM passkey_keys'), await db.all('SELECT * FROM key_shares')]);
  // The code, written or as bytes, and the passkeys' secrets are nowhere in it.
  for (const needle of [
    w.code,
    w.code.replace(/-/g, ''),
    toB64(codeBytes(w.code)!),
    ...keys.map((k) => toB64(k.secret)),
  ])
    expect(dump.includes(needle)).toBe(false);
  // Everything stored, tried as a passkey secret, opens no share.
  const shares = await db.all<{ box: string; lock_key: string; site_id: string }>(
    'SELECT box, lock_key, site_id FROM key_shares WHERE site_id = ?',
    w.site.id,
  );
  const stored = await db.all<{ salt: string; credential_id: string; public_key: string }>(
    'SELECT salt, credential_id, public_key FROM passkey_keys',
  );
  for (const s of stored)
    for (const guess of [s.salt, s.credential_id]) {
      const bytes = new TextEncoder().encode(guess).slice(0, 32);
      const tryKey = await personalKey(bytes.length === 32 ? bytes : new Uint8Array(32));
      for (const sh of shares) await expect(openShare(tryKey, sh.box, sh.site_id, sh.lock_key)).rejects.toThrow();
    }
});
