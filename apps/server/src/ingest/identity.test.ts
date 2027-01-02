import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-identity-'));

const { createSite, db, updateSite } = await import('../db/app');
const { processHit } = await import('./collect');
const { emailHash, getProfile, identify, identityOf, userForVisitor, userKeysOf, visitorsForUser } = await import(
  './identity'
);
const { emailKey, identityLabel, userKey } = await import('@ranktape/shared/src/identity');
const { fromB64, keysFromCode, lockBox, newCode, openBox, toB64 } = await import('@ranktape/shared/src/seal');

const owner = (await keysFromCode(newCode()))!;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const T0 = Date.UTC(2026, 11, 22, 6, 0, 0);
let siteId = '';

const opens = async (box: string, key: string) =>
  JSON.parse(new TextDecoder().decode(await openBox(owner.pair, fromB64(box), identityLabel(key))));

/** Everything kept about signed-in people, as one text: a readable id or detail would show up in it. */
const everything = async () =>
  JSON.stringify([await db.all('SELECT * FROM profiles'), await db.all('SELECT * FROM identities')]);

beforeAll(async () => {
  const s = await createSite({ domain: 'sealed.test', timezone: 'UTC' });
  await updateSite(s.id, {
    settings: { ...s.settings, rec: { on: false, key: owner.publicKey, keySince: T0, rate: 0.1, text: 'show' } },
  });
  await createSite({ domain: 'nokey.test', timezone: 'UTC' });
  siteId = s.id;
});

describe('a signed-in user, as it arrives', () => {
  test("sealed in the browser: the fingerprint, the email's fingerprint, roles and box are taken as they are", async () => {
    const uk = await userKey('user_1');
    const bx = toB64(
      await lockBox(
        owner.publicKey,
        new TextEncoder().encode(JSON.stringify({ id: 'user_1', traits: { name: 'Asha' } })),
        identityLabel(uk),
      ),
    );
    const who = await identityOf({ uk, eh: await emailKey('a@x.io'), ro: ['Admin', 'bad<role>', 'seller'], bx }, null);
    expect(who).toEqual({ key: uk, email: await emailKey('a@x.io'), roles: ['admin', 'seller'], box: bx });
    expect(await opens(who!.box!, uk)).toEqual({ id: 'user_1', traits: { name: 'Asha' } });
  });

  test('a fingerprint that is not one, or a box that is not one, is refused', async () => {
    expect(await identityOf({ uk: 'user_1' }, null)).toBeNull();
    expect(await identityOf({ uk: 'A'.repeat(64) }, null)).toBeNull();
    const uk = await userKey('user_2');
    expect((await identityOf({ uk, bx: 'short' }, null))?.box).toBeNull();
    expect((await identityOf({ uk, bx: 'x'.repeat(12_001) }, null))?.box).toBeNull();
    expect((await identityOf({ uk, eh: 'someone@x.io' }, null))?.email).toBeNull();
  });

  test('from an older script: locked here with the owner key, tied to the fingerprint, and the id is never kept', async () => {
    const who = (await identityOf(
      { uid: ' user_3 ', p: { name: 'Ravi', email: 'Ravi@X.io', role: 'buyer' } },
      owner.publicKey,
    ))!;
    const key = await userKey('user_3');
    expect(who.key).toBe(key);
    expect(who.email).toBe(await emailKey('ravi@x.io'));
    expect(who.email).toBe(emailHash('ravi@x.io'));
    expect(who.roles).toEqual(['buyer']);
    expect(await opens(who.box!, key)).toEqual({
      id: 'user_3',
      traits: { name: 'Ravi', email: 'Ravi@X.io', role: 'buyer' },
    });
    // A box can't be moved onto another user: it opens only under its own fingerprint.
    await expect(openBox(owner.pair, fromB64(who.box!), identityLabel(await userKey('user_4')))).rejects.toThrow();
  });

  test('from an older script on a site with no key: no box at all', async () => {
    const who = (await identityOf({ uid: 'user_5', p: { name: 'Noor' } }, null))!;
    expect(who.box).toBeNull();
    expect(await identityOf({ uid: 'two words' }, owner.publicKey)).toBeNull();
  });
});

describe('what is kept', () => {
  test('an identify hit from an older script leaves no readable id or detail anywhere, and the visit carries the fingerprint', async () => {
    const ctx = (now: number) => ({ ua: UA + ' Sealed/1', ip: '203.0.113.20', country: 'IN', now });
    await processHit({ s: 'sealed.test', t: 'pageview', u: 'https://sealed.test/', pid: 'p1' }, ctx(T0));
    const hit = await processHit(
      {
        s: 'sealed.test',
        t: 'identify',
        u: 'https://sealed.test/',
        pid: 'p1',
        uid: 'user_42',
        p: { name: 'Asha Rao', plan: 'pro' },
      },
      ctx(T0 + 1000),
    );
    expect(hit.ok).toBe(true);
    const next = await processHit(
      { s: 'sealed.test', t: 'pageview', u: 'https://sealed.test/app', pid: 'p2' },
      ctx(T0 + 2000),
    );
    const key = await userKey('user_42');
    expect(next.ok && next.event?.user_id).toBe(key);
    const all = await everything();
    expect(all).not.toContain('user_42');
    expect(all).not.toContain('Asha');
    const p = (await getProfile(siteId, key))!;
    expect(await opens(p.box, key)).toEqual({ id: 'user_42', traits: { name: 'Asha Rao', plan: 'pro' } });
  });

  test('a newer box replaces the older one; roles stay until the app sends others', async () => {
    const key = await userKey('user_7');
    await identify(
      siteId,
      'v7',
      (await identityOf({ uid: 'user_7', p: { name: 'Old', role: 'admin' } }, owner.publicKey))!,
      T0,
    );
    await identify(siteId, 'v7', (await identityOf({ uk: key }, owner.publicKey))!, T0 + 1000);
    expect((await getProfile(siteId, key))!.roles).toEqual(['admin']);
    await identify(
      siteId,
      'v7b',
      (await identityOf({ uid: 'user_7', p: { name: 'New' } }, owner.publicKey))!,
      T0 + 2000,
    );
    const p = (await getProfile(siteId, key))!;
    expect((await opens(p.box, key)).traits.name).toBe('New');
    expect(p.roles).toEqual(['admin']);
    expect((await visitorsForUser(siteId, key)).sort()).toEqual(['v7', 'v7b']);
  });

  test('a request can name someone by the fingerprint or by the app’s own id', async () => {
    const key = await userKey('user_8');
    expect(await userKeysOf(key)).toEqual([key, await userKey(key)]);
    expect(await userKeysOf('user_8')).toEqual([key]);
    expect(await userKeysOf('two words')).toEqual([]);
  });
});

describe('a new visitor of a website that names nobody', () => {
  const nobody = async (domain: string) => (await createSite({ domain, timezone: 'UTC' })).id;
  /** How many questions about names go to the accounts database while `fn` runs. */
  const questions = async (fn: () => Promise<unknown>): Promise<number> => {
    const get = db.get.bind(db);
    let n = 0;
    db.get = ((sql: string, ...a: unknown[]) => (/FROM identities/.test(sql) && n++, get(sql, ...a))) as typeof db.get;
    try {
      await fn();
    } finally {
      db.get = get as typeof db.get;
    }
    return n;
  };

  test('asks once for the website, not once for each of them', async () => {
    const id = await nobody('nobody-named.test');
    expect(
      await questions(async () => {
        await Promise.all(Array.from({ length: 20 }, (_, i) => userForVisitor(id, `v${i}`)));
        for (let i = 20; i < 50; i++) expect(await userForVisitor(id, `v${i}`)).toBe('');
      }),
    ).toBe(1);
  });

  test('the first name counts at once, also for somebody who was here before it', async () => {
    const id = await nobody('first-name.test');
    expect(await userForVisitor(id, 'early')).toBe('');
    const key = await userKey('user_first');
    await identify(id, 'early', { key, email: null, roles: [], box: null }, T0);
    expect(await userForVisitor(id, 'early')).toBe(key);
    // On another of their computers, which this server hasn't met since it started: the table knows it.
    await db.run(
      'INSERT INTO identities (site_id, visitor_id, user_id, updated_at, sealed) VALUES (?, ?, ?, ?, true)',
      id,
      'other-computer',
      key,
      T0,
    );
    expect(await userForVisitor(id, 'other-computer')).toBe(key);
  });

  test('a name that came in by another door is found within ten minutes, and no visitor waits for the asking', async () => {
    const id = await nobody('moved-here.test');
    const now = Date.now();
    expect(await userForVisitor(id, 'a', now)).toBe('');
    const key = await userKey('user_moved');
    await db.run(
      'INSERT INTO identities (site_id, visitor_id, user_id, updated_at, sealed) VALUES (?, ?, ?, ?, true)',
      id,
      'moved',
      key,
      T0,
    );
    expect(await userForVisitor(id, 'b', now + 599_000)).toBe('');
    await userForVisitor(id, 'c', now + 601_000);
    await Bun.sleep(50);
    expect(await userForVisitor(id, 'moved', now + 602_000)).toBe(key);
  });

  test('when the accounts database is away, a website known to name nobody goes on, and one that isn’t known is not guessed', async () => {
    const [known, fresh] = [await nobody('known-away.test'), await nobody('fresh-away.test')];
    const now = Date.now();
    await userForVisitor(known, 'a', now);
    const get = db.get;
    db.get = (() => Promise.reject(new Error('away'))) as unknown as typeof db.get;
    try {
      expect(await userForVisitor(known, 'b', now + 601_000)).toBe('');
      await Bun.sleep(5);
      expect(await userForVisitor(known, 'c', now + 602_000)).toBe('');
      await expect(userForVisitor(fresh, 'a', now)).rejects.toThrow('away');
    } finally {
      db.get = get;
    }
    expect(await userForVisitor(fresh, 'a', now)).toBe('');
  });
});
