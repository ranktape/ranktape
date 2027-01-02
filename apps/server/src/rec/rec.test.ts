import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createApp } from '../app';
import { createSite, updateSite, type Site } from '../db/app';
import { recordingBuffer, type RecordingRow } from '../db/clickhouse';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { roomForTests } from '../ops/room';
import { LIMITS } from '../spend/limits';
import { cleanRecPatch, forgetCounts, MAX_VISIT_BYTES, recCount, recExtra } from './rec';
import { extrasFor } from '../widget/widget';
import { boxLabel, keysFromCode, lockBox, newCode, openBox, pack, unpack } from '@ranktape/shared/src/seal';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
let n = 10;

/** A visitor on a page of the site: counted first, the way the tag does it. */
async function visit(site: Site, path = '/pricing'): Promise<{ ua: string; page: string }> {
  // Each visitor is another browser: the visitor id is made from the browser and the address (none here).
  const who = { ua: `${UA} Visitor/${n++}`, page: `https://${site.domain}${path}` };
  const res = await app.fetch(
    new Request('http://localhost:3300/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': who.ua, origin: `https://${site.domain}` },
      body: JSON.stringify({ s: site.domain, t: 'pageview', u: who.page, pid: 'p1' }),
    }),
  );
  expect(res.status).toBe(202);
  return who;
}

function sendBox(
  site: Site,
  who: { ua: string; page: string },
  box: Uint8Array,
  o: { part?: string; n?: number; ua?: string; origin?: string; length?: string } = {},
) {
  const q = `s=${encodeURIComponent(site.domain)}&part=${o.part ?? 'part0001'}&n=${o.n ?? 0}&u=${encodeURIComponent(who.page)}`;
  return app.fetch(
    new Request(`http://localhost:3300/api/rec?${q}`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'user-agent': o.ua ?? who.ua,
        origin: o.origin ?? `https://${site.domain}`,
        'content-length': o.length ?? String(box.length),
      },
      body: box as unknown as BodyInit,
    }),
  );
}

async function owned(domain: string, rate = 1) {
  const user = await createUser({
    email: `${domain.replace(/\W/g, '')}@owner.example`,
    password: 'a long password 123',
  });
  const team = await createTeam('Rec team', user.id);
  const site = await createSite({ domain, teamId: team.id });
  const code = newCode();
  const key = (await keysFromCode(code))!;
  const on = await updateSite(site.id, {
    settings: { ...site.settings, rec: cleanRecPatch({ on: true, key: key.publicKey, rate }, undefined) },
  });
  const admin = (await createApiKey(team.id, 'test', 'write', user.id)).key;
  return { site: on, key, team, admin };
}

const waiting = (): RecordingRow[] => (recordingBuffer as unknown as { rows: RecordingRow[] }).rows;

beforeEach(() => {
  (recordingBuffer as unknown as { rows: RecordingRow[] }).rows = [];
  forgetCounts();
  recCount.used = async () => ({ visits: 0, bytes: 0 });
});

describe('taking a locked box', () => {
  test('a box from a counted visit is kept exactly as sent, tied to that visit, and only the owner key opens it', async () => {
    const { site, key } = await owned('rec-keeps.example');
    const who = await visit(site);
    const events = [{ type: 2, timestamp: 1, data: { text: 'SECRET-TEXT-123' } }];
    const box = await lockBox(key.publicKey, await pack(events), boxLabel(site.domain, 'part0001', 0));
    expect((await sendBox(site, who, box)).status).toBe(204);
    const [row] = waiting();
    expect(row).toBeDefined();
    expect(row!.site_id).toBe(site.id);
    expect(row!.path).toBe('/pricing');
    expect(row!.session_id).toMatch(/^\w{16}$/);
    expect(row!.bytes).toBe(box.length);
    // What we keep says nothing of what's inside.
    expect(JSON.stringify(row)).not.toContain('SECRET');
    expect(Buffer.from(row!.box, 'base64').toString('latin1')).not.toContain('SECRET');
    const opened = await openBox(
      key.pair,
      new Uint8Array(Buffer.from(row!.box, 'base64')),
      boxLabel(site.domain, row!.part, row!.n),
    );
    expect(await unpack(opened)).toEqual(events);
  });

  test('recordings that are off, a page of another site, a robot, a private page or no open visit are all refused', async () => {
    const { site, key } = await owned('rec-refuses.example');
    const who = await visit(site);
    const box = await lockBox(key.publicKey, await pack([{ type: 3 }]), boxLabel(site.domain, 'part0001', 0));
    expect((await sendBox(site, who, box, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await sendBox(site, { ...who, page: 'https://evil.example/pricing' }, box)).status).toBe(403);
    expect(
      (
        await sendBox(site, who, box, {
          ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        })
      ).status,
    ).toBe(403);
    expect((await sendBox(site, { ua: `${UA} Never-counted/1`, page: who.page }, box)).status).toBe(409);
    const hidden = await updateSite(site.id, { settings: { ...site.settings, privatePaths: ['/admin'] } });
    const admin = await visit(hidden, '/pricing');
    expect((await sendBox(hidden, { ...admin, page: `https://${site.domain}/admin/users` }, box)).status).toBe(403);
    const off = await updateSite(site.id, {
      settings: { ...hidden.settings, rec: { ...hidden.settings.rec!, on: false } },
    });
    expect((await sendBox(off, who, box)).status).toBe(403);
    expect(waiting()).toHaveLength(0);
  });

  test('a box too big, with no size, or too small to be a box is never kept', async () => {
    const { site, key } = await owned('rec-sizes.example');
    const who = await visit(site);
    const box = await lockBox(key.publicKey, await pack([{ type: 3 }]), boxLabel(site.domain, 'part0001', 0));
    expect((await sendBox(site, who, box, { length: String(600 * 1024) })).status).toBe(413);
    expect((await sendBox(site, who, box, { length: '0' })).status).toBe(400);
    expect((await sendBox(site, who, new Uint8Array(40))).status).toBe(400);
    expect((await sendBox(site, who, box, { part: 'BAD PART' })).status).toBe(400);
    expect(waiting()).toHaveLength(0);
  });

  test('when the month is used up a new visit is refused, and a visit already recorded still finishes', async () => {
    const { site, key } = await owned('rec-month.example');
    recCount.used = async () => ({ visits: LIMITS.recordings - 1, bytes: 0 });
    const a = await visit(site);
    const b = await visit(site);
    const box = (n: number) => lockBox(key.publicKey, new Uint8Array([1, 2, 3]), boxLabel(site.domain, 'part0001', n));
    expect((await sendBox(site, a, await box(0))).status).toBe(204);
    expect((await sendBox(site, b, await box(0))).status).toBe(429);
    expect((await sendBox(site, a, await box(1), { n: 1 })).status).toBe(204);
    expect(waiting()).toHaveLength(2);
  });
  test('and the same when the gigabytes are full, however few visits filled them', async () => {
    const { site, key } = await owned('rec-room.example');
    recCount.used = async () => ({ visits: 3, bytes: LIMITS.recordingGb * 1024 ** 3 });
    const box = await lockBox(key.publicKey, new Uint8Array([1, 2, 3]), boxLabel(site.domain, 'part0001', 0));
    expect((await sendBox(site, await visit(site), box)).status).toBe(429);
  });

  test('while 32 boxes wait to be saved the server says busy instead of holding more', async () => {
    const { site, key } = await owned('rec-busy.example');
    const who = await visit(site);
    (recordingBuffer as unknown as { rows: unknown[] }).rows = Array.from({ length: 32 }, () => ({ site_id: 'x' }));
    const box = await lockBox(key.publicKey, new Uint8Array([1]), boxLabel(site.domain, 'part0001', 0));
    expect((await sendBox(site, who, box)).status).toBe(429);
  });
});

describe('the disk visits are saved on', () => {
  test('one visit can send 25 MB of recording and no more, however many pieces it is cut in', async () => {
    const { site, key } = await owned('rec-long.example');
    const who = await visit(site);
    const other = await visit(site);
    const box = await lockBox(
      key.publicKey,
      crypto.getRandomValues(new Uint8Array(65_536)),
      boxLabel(site.domain, 'part0001', 0),
    );
    const big = new Uint8Array(500 * 1024);
    big.set(box);
    let kept = 0;
    let last = 0;
    for (let i = 0; i < 60; i++) {
      (recordingBuffer as unknown as { rows: RecordingRow[] }).rows = [];
      last = (await sendBox(site, who, big, { n: i })).status;
      if (last === 204) kept += big.length;
    }
    expect(last).toBe(413);
    expect(kept).toBeGreaterThan(20 * 1024 * 1024);
    expect(kept).toBeLessThanOrEqual(MAX_VISIT_BYTES);
    // Somebody else's visit is still recorded.
    expect((await sendBox(site, other, big)).status).toBe(204);
  });

  test('while less than a fifth of it is free, recordings wait and visits are still taken', async () => {
    const { site, key } = await owned('rec-full.example');
    const who = await visit(site);
    const box = await lockBox(key.publicKey, await pack([{ type: 3 }]), boxLabel(site.domain, 'part0001', 0));
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    try {
      roomForTests({ free: 19, total: 100 });
      expect((await sendBox(site, who, box)).status).toBe(429);
      expect(waiting()).toHaveLength(0);
      await visit(site);
      expect(quiet.mock.calls.filter((c) => String(c[0]).startsWith('[room]')).length).toBe(1);
      roomForTests({ free: 20, total: 100 });
      expect((await sendBox(site, who, box)).status).toBe(204);
      // A fifth of a big disk is far more than visits need: 15 GB is kept for them, and the rest may be used.
      roomForTests({ free: 20e9, total: 228e9 });
      expect((await sendBox(site, who, box, { n: 1 })).status).toBe(204);
      roomForTests({ free: 14e9, total: 228e9 });
      expect((await sendBox(site, who, box, { n: 2 })).status).toBe(429);
      // Not knowing how full it is never stops a recording.
      roomForTests(null);
      expect((await sendBox(site, who, box, { n: 2 })).status).toBe(204);
    } finally {
      roomForTests(null);
      quiet.mockRestore();
    }
  });
});

describe('the owner side', () => {
  const get = (path: string, key?: string) =>
    app.fetch(new Request(`http://localhost:3300${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));

  test('only the team reads recordings: not a stranger, not a share link, not a public dashboard', async () => {
    const { site } = await owned('rec-private.example');
    expect((await get(`/api/sites/${site.id}/recordings`)).status).toBe(401);
    const shared = await updateSite(site.id, {
      settings: { ...site.settings, public: true },
      share_token: 'share-token-123',
    });
    expect((await get(`/api/sites/${shared.id}/recordings`)).status).toBe(403);
    expect((await get(`/api/sites/${shared.id}/recordings/abc?share=share-token-123`)).status).toBe(403);
    expect((await get(`/api/sites/${shared.id}/recordings/abc/part0001`)).status).toBe(403);
  });

  test('turning recordings on needs a real key, and a new key starts a new "since"', () => {
    expect(() => cleanRecPatch({ on: true }, undefined)).toThrow('Make your key first');
    expect(() => cleanRecPatch({ on: true, key: 'not-a-key' }, undefined)).toThrow('not a recording key');
    expect(() => cleanRecPatch({ on: true, key: 'A'.repeat(87), rate: 2 }, undefined)).toThrow('between 1% and 100%');
    const first = cleanRecPatch({ on: true, key: 'A'.repeat(87) }, undefined, 1000);
    expect(first).toEqual({ on: true, key: 'A'.repeat(87), keySince: 1000, rate: 0.25, text: 'show' });
    expect(cleanRecPatch({ rate: 0.5 }, first, 2000).keySince).toBe(1000);
    expect(cleanRecPatch({ key: 'B'.repeat(87) }, first, 3000).keySince).toBe(3000);
  });

  test('the tag on the site is told where to send and which public key to lock with, only while recordings are on', async () => {
    const { site, key } = await owned('rec-extras.example', 0.1);
    expect(extrasFor(site).rec).toEqual(recExtra(site)!);
    expect(extrasFor(site).rec).toMatchObject({ key: key.publicKey, rate: 0.1, text: 'show' });
    expect(extrasFor(site).rec!.src).toEndWith('/js/rec.js');
    const off = await updateSite(site.id, {
      settings: { ...site.settings, rec: { ...site.settings.rec!, on: false } },
    });
    expect(extrasFor(off).rec).toBeUndefined();
  });

  test('an admin turns recordings on and off; a viewer key cannot', async () => {
    const { site, team, admin } = await owned('rec-admin.example');
    const put = (body: unknown, key: string) =>
      app.fetch(
        new Request(`http://localhost:3300/api/sites/${site.id}/recordings`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    const viewer = (await createApiKey(team.id, 'read', 'read', null)).key;
    expect((await put({ on: false }, viewer)).status).toBe(403);
    const res = await put({ on: false }, admin);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { settings: { on: boolean } }).settings.on).toBe(false);
    expect((await put({ rate: 5 }, admin)).status).toBe(400);
  });
});
