import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-push-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { config } = await import('../config');
const { createApiKey, createSession, createTeam, createUser, deleteSession } = await import('../auth/accounts');
const { deleteAccount } = await import('../auth/erase');
const { createAlert, deliver, listAlerts } = await import('../alerts/alerts');
const { deviceLabel, notePayload, notifyPeople } = await import('./devices');
const { b64u, forgetPushKeys, pushPublicKey, unb64u, usePushSender } = await import('./webpush');

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));
const src = (b: Uint8Array): BufferSource => b as unknown as BufferSource;

/** A browser: its own keys, and the address its maker's push service gave it. */
async function browser(name: string, host = 'fcm.googleapis.com') {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = {
    endpoint: `https://${host}/fcm/send/${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    keys: { p256dh: b64u(pub), auth: b64u(auth) },
  };
  /** What the browser reads out of the bytes the push service hands it. */
  const read = async (
    body: Uint8Array,
  ): Promise<{ web_push: number; notification: { title: string; body: string; navigate: string; tag?: string } }> => {
    const salt = body.slice(0, 16);
    const theirs = body.slice(21, 21 + body[20]!);
    const hkdf = async (s: Uint8Array, ikm: Uint8Array, info: Uint8Array, bits: number) =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: src(s), info: src(info) },
          await crypto.subtle.importKey('raw', src(ikm), 'HKDF', false, ['deriveBits']),
          bits,
        ),
      );
    const shared = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'ECDH',
          public: await crypto.subtle.importKey('raw', src(theirs), { name: 'ECDH', namedCurve: 'P-256' }, false, []),
        },
        keys.privateKey,
        256,
      ),
    );
    const e = new TextEncoder();
    const ikm = await hkdf(auth, shared, new Uint8Array([...e.encode('WebPush: info\0'), ...pub, ...theirs]), 256);
    const key = await crypto.subtle.importKey(
      'raw',
      src(await hkdf(salt, ikm, e.encode('Content-Encoding: aes128gcm\0'), 128)),
      'AES-GCM',
      false,
      ['decrypt'],
    );
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: src(await hkdf(salt, ikm, e.encode('Content-Encoding: nonce\0'), 96)), tagLength: 128 },
        key,
        src(body.slice(21 + body[20]!)),
      ),
    );
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
  };
  return { sub, read };
}

/** Stands in for the push services: keeps what was sent, answers what the test says. */
function pushServices(answer: (url: string) => number = () => 201) {
  const sent: Array<{ url: string; body: Uint8Array; headers: Record<string, string> }> = [];
  usePushSender(async (url, body, headers) => {
    sent.push({ url, body, headers });
    return answer(url);
  });
  return sent;
}

let n = 0;
const made: string[] = [];
async function person(
  tag: string,
  ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
) {
  const user = await createUser({
    email: `push-${tag}-${++n}-${Date.now()}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.push(user.id);
  const token = await createSession(user.id);
  const headers = {
    'content-type': 'application/json',
    cookie: `rt_s=${token}`,
    origin: config.appOrigin,
    'user-agent': ua,
  };
  return { user, token, headers };
}
const devicesOf = async (userId: string) =>
  await db.all<{ endpoint: string; fails: number; last_ok_at: number | null }>(
    'SELECT endpoint, fails, last_ok_at FROM push_devices WHERE user_id = ? ORDER BY created_at',
    userId,
  );

afterEach(() => usePushSender());
afterAll(async () => {
  for (const id of made) {
    await db.run('DELETE FROM push_devices WHERE user_id = ?', id);
    await db.run('DELETE FROM memberships WHERE user_id = ?', id);
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
    await db.run('DELETE FROM users WHERE id = ?', id);
  }
});

describe('switching notifications on for a browser', () => {
  test('only a signed-in person can, and only for a real browser address', async () => {
    expect((await call('/api/push')).status).toBe(401);
    expect(
      (await call('/api/push/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))
        .status,
    ).toBeGreaterThanOrEqual(401);

    const p = await person('on');
    const first = (await (await call('/api/push', { headers: p.headers })).json()) as {
      key: string;
      devices: unknown[];
    };
    expect(unb64u(first.key).length).toBe(65);
    expect(first.devices).toEqual([]);

    const phone = await browser('phone');
    for (const bad of [
      {},
      { endpoint: 'https://evil.example/x', keys: phone.sub.keys },
      { endpoint: 'http://169.254.169.254/latest', keys: phone.sub.keys },
      { endpoint: phone.sub.endpoint, keys: { p256dh: 'short', auth: phone.sub.keys.auth } },
      { endpoint: phone.sub.endpoint, keys: { p256dh: phone.sub.keys.p256dh, auth: 'AAAA' } },
    ]) {
      const r = await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(bad) });
      expect(r.status).toBe(400);
    }
    expect(await devicesOf(p.user.id)).toEqual([]);

    const ok = await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(phone.sub) });
    expect(ok.status).toBe(200);
    const list = ((await ok.json()) as { devices: Array<{ label: string; id: string }> }).devices;
    expect(list.map((d) => d.label)).toEqual(['Safari on iPhone']);
    // The address and the keys never come back out.
    expect(JSON.stringify(list)).not.toContain('fcm.googleapis.com');
    expect(JSON.stringify(list)).not.toContain(phone.sub.keys.auth);

    // The same browser again is the same device.
    await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(phone.sub) });
    expect((await devicesOf(p.user.id)).length).toBe(1);
  });

  test('a key or a connected AI can never switch notifications on, or see the devices', async () => {
    const p = await person('key');
    const team = await createTeam('Key team', p.user.id);
    const { key } = await createApiKey(team.id, 'My AI', 'write', p.user.id);
    const asKey = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
    const phone = await browser('keyphone');
    expect((await call('/api/push', { headers: asKey })).status).toBe(403);
    const r = await call('/api/push/devices', { method: 'POST', headers: asKey, body: JSON.stringify(phone.sub) });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { code: string }).code).toBe('user_required');
    expect(
      (
        await call('/api/push/test', {
          method: 'POST',
          headers: asKey,
          body: JSON.stringify({ endpoint: phone.sub.endpoint }),
        })
      ).status,
    ).toBe(403);
    expect(await devicesOf(p.user.id)).toEqual([]);
    // From another website's page, a signed-in browser is refused too.
    const cross = await call('/api/push/devices', {
      method: 'POST',
      headers: { ...p.headers, origin: 'https://evil.example' },
      body: JSON.stringify(phone.sub),
    });
    expect(cross.status).toBe(403);
    expect(await devicesOf(p.user.id)).toEqual([]);
  });

  test('one person keeps their ten newest devices', async () => {
    const p = await person('many');
    const { saveDevice, readSubscription } = await import('./devices');
    const { sha256Hex } = await import('../lib/crypto');
    const first = await browser('many-0');
    for (let i = 0; i < 12; i++) {
      const b = i === 0 ? first : await browser(`many-${i}`);
      await saveDevice(p.user.id, sha256Hex(p.token), readSubscription(b.sub)!, 'Chrome on Mac', 1_000 + i);
    }
    const kept = await devicesOf(p.user.id);
    expect(kept.length).toBe(10);
    expect(kept.map((d) => d.endpoint)).not.toContain(first.sub.endpoint);
  });

  test('"Send a test" reaches this browser, sealed for it, and says where pressing it leads', async () => {
    const p = await person('test');
    const phone = await browser('testphone');
    await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(phone.sub) });
    const sent = pushServices();
    const r = await call('/api/push/test', {
      method: 'POST',
      headers: p.headers,
      body: JSON.stringify({ endpoint: phone.sub.endpoint }),
    });
    expect(await r.json()).toEqual({ ok: true });
    expect(sent.length).toBe(1);
    expect(sent[0]!.url).toBe(phone.sub.endpoint);
    expect(sent[0]!.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '86400', Urgency: 'normal' });
    const note = await phone.read(sent[0]!.body);
    expect(note.web_push).toBe(8030);
    expect(note.notification.title).toBe('Notifications are on');
    expect(note.notification.navigate.startsWith(config.appUrl)).toBe(true);
    // A browser that isn't switched on is told so.
    const other = await browser('stranger');
    expect(
      (
        await call('/api/push/test', {
          method: 'POST',
          headers: p.headers,
          body: JSON.stringify({ endpoint: other.sub.endpoint }),
        })
      ).status,
    ).toBe(404);
  });

  test('the push service can check the message is from us, and the same keys are used after a restart', async () => {
    const p = await person('signed');
    const phone = await browser('signed', 'updates.push.services.mozilla.com');
    await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(phone.sub) });
    const sent = pushServices();
    await call('/api/push/test', {
      method: 'POST',
      headers: p.headers,
      body: JSON.stringify({ endpoint: phone.sub.endpoint }),
    });
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(sent[0]!.headers.Authorization!)!;
    expect(m).not.toBeNull();
    const [, head, body, sig, k] = m;
    expect(k).toBe(await pushPublicKey());
    const claims = JSON.parse(new TextDecoder().decode(unb64u(body!))) as { aud: string; exp: number; sub: string };
    expect(claims.aud).toBe('https://updates.push.services.mozilla.com');
    expect(claims.sub).toBe(config.appUrl);
    expect(claims.exp - Date.now() / 1000).toBeGreaterThan(3600);
    expect(claims.exp - Date.now() / 1000).toBeLessThanOrEqual(24 * 3600);
    const key = await crypto.subtle.importKey('raw', src(unb64u(k!)), { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'verify',
    ]);
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        src(unb64u(sig!)),
        src(new TextEncoder().encode(`${head}.${body}`)),
      ),
    ).toBe(true);

    forgetPushKeys();
    expect(await pushPublicKey()).toBe(k!);
    // The private half is kept sealed, never as it is.
    const kept = (await db.get<{ v: string }>("SELECT v FROM kv WHERE k = 'push:vapid'"))!.v;
    expect(kept).not.toContain('"d"');
  });

  test('switching off, and signing out of that browser, both stop it', async () => {
    const p = await person('off');
    const phone = await browser('offphone');
    const laptop = await browser('offlaptop');
    await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(phone.sub) });
    await call('/api/push/devices', { method: 'POST', headers: p.headers, body: JSON.stringify(laptop.sub) });
    const off = await call('/api/push/devices', {
      method: 'DELETE',
      headers: p.headers,
      body: JSON.stringify({ endpoint: phone.sub.endpoint }),
    });
    expect(((await off.json()) as { devices: unknown[] }).devices.length).toBe(1);
    expect((await devicesOf(p.user.id)).map((d) => d.endpoint)).toEqual([laptop.sub.endpoint]);

    expect((await call('/api/auth/logout', { method: 'POST', headers: p.headers })).status).toBe(200);
    expect(await devicesOf(p.user.id)).toEqual([]);
  });
});

describe('who is told', async () => {
  const owner = await person('owner');
  const mate = await person(
    'mate',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  );
  const outsider = await person('outsider');
  const team = await createTeam('Push team', owner.user.id);
  await db.run(
    'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    team.id,
    mate.user.id,
    'member',
    Date.now(),
  );
  const site = await createSite({ domain: 'push-shop.example', teamId: team.id });
  const ownerPhone = await browser('owner-phone');
  const matePc = await browser('mate-pc');
  const outsiderPhone = await browser('outsider-phone');
  await call('/api/push/devices', { method: 'POST', headers: owner.headers, body: JSON.stringify(ownerPhone.sub) });
  await call('/api/push/devices', { method: 'POST', headers: mate.headers, body: JSON.stringify(matePc.sub) });
  await call('/api/push/devices', {
    method: 'POST',
    headers: outsider.headers,
    body: JSON.stringify(outsiderPhone.sub),
  });
  const note = {
    title: 'New payment · push-shop.example',
    body: '$29 from Google\nPlan: Pro\n\nthird\nfourth\nfifth line is left out',
    url: `${config.appUrl}/?site=push-shop.example&view=revenue`,
  };

  test('the people named, on their own devices, and nobody outside the workspace', async () => {
    const sent = pushServices();
    expect(
      await notifyPeople(team.id, [owner.user.email.toUpperCase(), outsider.user.email, 'nobody@example.com'], note),
    ).toBe(1);
    expect(sent.map((s) => s.url)).toEqual([ownerPhone.sub.endpoint]);
    const got = await ownerPhone.read(sent[0]!.body);
    expect(got.notification).toMatchObject({
      title: 'New payment · push-shop.example',
      body: '$29 from Google\nPlan: Pro\nthird\nfourth',
      navigate: note.url,
    });
    // Sealed for that phone: another device cannot read it.
    await expect(matePc.read(sent[0]!.body)).rejects.toThrow();
    expect((await devicesOf(owner.user.id))[0]!.last_ok_at).toBeGreaterThan(0);

    sent.length = 0;
    expect(await notifyPeople(team.id, [owner.user.email, mate.user.email], note)).toBe(2);
    expect(sent.map((s) => s.url).sort()).toEqual([ownerPhone.sub.endpoint, matePc.sub.endpoint].sort());
    expect(await notifyPeople(null, [owner.user.email], note)).toBe(0);
    expect(await notifyPeople(team.id, [], note)).toBe(0);
  });

  test('an alert that emails someone also reaches their devices, and says so', async () => {
    const { alert } = await createAlert(
      site,
      { kind: 'revenue', config: { minAmount: 0 }, channels: [{ type: 'email', to: [owner.user.email] }] },
      owner.user.id,
    );
    const sent = pushServices();
    const delivered = await deliver(site, alert, {
      title: 'New payment',
      text: '$29 · Pro plan\nFrom Google',
      view: 'revenue',
    });
    expect(delivered).toContain('device');
    expect(sent.length).toBe(1);
    const got = await ownerPhone.read(sent[0]!.body);
    expect(got.notification.title).toBe('New payment · push-shop.example');
    expect(got.notification.navigate).toBe(`${config.appUrl}/?site=push-shop.example&view=revenue`);
    // A payment never takes the place of the one before; a traffic spike does.
    expect(got.notification.tag).toBeUndefined();
    const { alert: spike } = await createAlert(
      site,
      { kind: 'traffic_spike', config: {}, channels: [{ type: 'email', to: [owner.user.email] }] },
      owner.user.id,
    );
    sent.length = 0;
    await deliver(site, spike, { title: 'Traffic spike', text: '120 visits in 15 min' });
    expect((await ownerPhone.read(sent[0]!.body)).notification.tag).toBe(`${site.id}:traffic_spike`);
    const row = await db.get<{ delivered: string }>(
      'SELECT delivered FROM alert_events WHERE alert_id = ? ORDER BY at DESC LIMIT 1',
      alert.id,
    );
    expect(JSON.parse(row!.delivered)).toContain('device');
    expect((await listAlerts(site.id)).length).toBeGreaterThanOrEqual(2);
  });

  test('with no email service, an alert never says it was sent by email', async () => {
    const { pretendNoEmail } = await import('../lib/email');
    const { alert } = await createAlert(
      site,
      { kind: 'ai_referral', config: {}, channels: [{ type: 'email', to: [owner.user.email] }] },
      owner.user.id,
    );
    pushServices();
    pretendNoEmail(true);
    try {
      expect(await deliver(site, alert, { title: 'New AI assistant', text: 'ChatGPT sent a visitor' })).toEqual([
        'device',
      ]);
      // Nobody reached at all is said as it is: not delivered.
      usePushSender(async () => 500);
      expect(await deliver(site, alert, { title: 'New AI assistant', text: 'ChatGPT sent a visitor' })).toEqual([]);
    } finally {
      pretendNoEmail(false);
    }
  });

  test('someone who left the workspace, was paused, or whose sign-in ended is not told', async () => {
    const sent = pushServices();
    await db.run('DELETE FROM memberships WHERE team_id = ? AND user_id = ?', team.id, mate.user.id);
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(0);
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      team.id,
      mate.user.id,
      'member',
      Date.now(),
    );
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(1);

    await db.run('UPDATE users SET suspended_at = ? WHERE id = ?', Date.now(), mate.user.id);
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(0);
    await db.run('UPDATE users SET suspended_at = NULL WHERE id = ?', mate.user.id);

    // The sign-in ends without the browser being asked (signed out everywhere, or it ran out).
    await deleteSession(mate.token);
    sent.length = 0;
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(0);
    expect(sent).toEqual([]);
    // Signing in again on another browser doesn't bring the old device back.
    const again = await createSession(mate.user.id);
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(0);
    // Switching on there reaches the new browser only, and the device that can never be reached again is
    // cleared away.
    expect((await devicesOf(mate.user.id)).length).toBe(1);
    const tablet = await browser('mate-tablet');
    await call('/api/push/devices', {
      method: 'POST',
      headers: { ...mate.headers, cookie: `rt_s=${again}` },
      body: JSON.stringify(tablet.sub),
    });
    expect((await devicesOf(mate.user.id)).map((d) => d.endpoint)).toEqual([tablet.sub.endpoint]);
    expect(await notifyPeople(team.id, [mate.user.email], note)).toBe(1);
    expect(sent.map((x) => x.url)).toEqual([tablet.sub.endpoint]);
    await deleteSession(again);
  });

  test('a browser that dropped its subscription is forgotten; one that cannot be reached is tried a few times, then forgotten', async () => {
    const gone = await person('gone');
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      team.id,
      gone.user.id,
      'member',
      Date.now(),
    );
    const a = await browser('gone-a');
    const b = await browser('gone-b');
    await call('/api/push/devices', { method: 'POST', headers: gone.headers, body: JSON.stringify(a.sub) });
    await call('/api/push/devices', { method: 'POST', headers: gone.headers, body: JSON.stringify(b.sub) });
    pushServices((url) => (url === a.sub.endpoint ? 410 : 503));
    expect(await notifyPeople(team.id, [gone.user.email], note)).toBe(0);
    expect((await devicesOf(gone.user.id)).map((d) => [d.endpoint, d.fails])).toEqual([[b.sub.endpoint, 1]]);
    for (let i = 0; i < 6; i++) await notifyPeople(team.id, [gone.user.email], note);
    expect((await devicesOf(gone.user.id))[0]!.fails).toBe(7);
    // Reached again: the count starts over.
    pushServices(() => 201);
    expect(await notifyPeople(team.id, [gone.user.email], note)).toBe(1);
    expect((await devicesOf(gone.user.id))[0]!.fails).toBe(0);
    pushServices(() => 500);
    for (let i = 0; i < 8; i++) await notifyPeople(team.id, [gone.user.email], note);
    expect(await devicesOf(gone.user.id)).toEqual([]);
  });

  test('a push service that never answers does not hold up an alert', async () => {
    const before = (await devicesOf(owner.user.id))[0]!.fails;
    usePushSender(async () => {
      throw new Error('timed out');
    });
    expect(await notifyPeople(team.id, [owner.user.email], note)).toBe(0);
    expect((await devicesOf(owner.user.id))[0]!.fails).toBe(before + 1);
  });

  test('erasing an account takes its devices with it', async () => {
    const leaving = await person('leaving');
    const phone = await browser('leaving-phone');
    await call('/api/push/devices', { method: 'POST', headers: leaving.headers, body: JSON.stringify(phone.sub) });
    expect((await devicesOf(leaving.user.id)).length).toBe(1);
    await deleteAccount(leaving.user);
    expect(await devicesOf(leaving.user.id)).toEqual([]);
  });
});

describe('a test alert', async () => {
  const { reachedAll } = await import('../alerts/routes');
  test('counts as arrived when the people were reached by email or on a device, and every other place answered', () => {
    const email = { type: 'email' };
    const slack = { type: 'slack' };
    expect(reachedAll([email], ['device'])).toBe(true);
    expect(reachedAll([email], ['email', 'device'])).toBe(true);
    expect(reachedAll([email], ['email'])).toBe(true);
    expect(reachedAll([email], [])).toBe(false);
    expect(reachedAll([email, slack], ['device'])).toBe(false);
    expect(reachedAll([email, slack], ['slack', 'device'])).toBe(true);
    expect(reachedAll([slack, slack], ['slack'])).toBe(false);
    expect(reachedAll([slack, slack], ['slack', 'slack'])).toBe(true);
    expect(reachedAll([], [])).toBe(false);
  });
});

describe('what a notification says', () => {
  test('a few short lines, never the whole report, and nothing but a title when there is nothing else', () => {
    const long = JSON.parse(
      notePayload({
        title: `  ${'T'.repeat(300)}  `,
        body: `${'x'.repeat(500)}\n\n\nsecond\nthird\nfourth\nfifth`,
        url: 'https://app.example/',
      }),
    ) as { notification: { title: string; body: string } };
    expect(long.notification.title.length).toBeLessThanOrEqual(110);
    expect(long.notification.body.split('\n').length).toBe(4);
    expect(long.notification.body.length).toBeLessThanOrEqual(420);
    expect(JSON.parse(notePayload({ title: '', body: '', url: 'https://app.example/' })).notification).toMatchObject({
      title: 'RankTape',
      body: '',
    });
    expect(
      new TextEncoder().encode(
        notePayload({
          title: 'é'.repeat(300),
          body: '日本語'.repeat(400),
          url: `https://app.example/?${'q'.repeat(300)}`,
        }),
      ).length,
    ).toBeLessThan(3000);
  });

  test('a device is named in plain words', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      ),
    ).toBe('Edge on Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome on Android');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0')).toBe(
      'Firefox on Mac',
    );
    expect(deviceLabel('')).toBe('A browser');
  });
});
