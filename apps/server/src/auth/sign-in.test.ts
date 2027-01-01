import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { config } from '../config';
import { db } from '../db/app';
import { renderHtml, renderText, sentForTests } from '../lib/email';
import { findUserByEmail } from './accounts';
import { pretendLeaks } from './leaked';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
let ips = 10;

class Browser {
  jar = new Map<string, { v: string; path: string }>();
  ip = `203.0.113.${ips++}`;
  ua =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  async req(method: string, path: string, body?: unknown) {
    const h: Record<string, string> = { 'x-forwarded-for': this.ip, 'user-agent': this.ua };
    const cookies = [...this.jar].filter(([, c]) => path.startsWith(c.path)).map(([k, c]) => `${k}=${c.v}`);
    if (cookies.length) h.cookie = cookies.join('; ');
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET') h.origin = config.appOrigin;
    const res = await app.fetch(
      new Request('http://localhost:3300' + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const s of res.headers.getSetCookie()) {
      const [kv, ...rest] = s.split('; ');
      const at = kv!.indexOf('=');
      const v = kv!.slice(at + 1);
      if (!v || rest.includes('Max-Age=0')) this.jar.delete(kv!.slice(0, at));
      else this.jar.set(kv!.slice(0, at), { v, path: rest.find((x) => x.startsWith('Path='))?.slice(5) ?? '/' });
    }
    return { status: res.status, to: res.headers.get('location'), json: (await res.json().catch(() => null)) as any };
  }
  get signedIn() {
    return this.jar.has('omh_s');
  }
}

const mailsTo = (email: string) => sentForTests.filter((m) => m.to === email);
const last = (email: string) => mailsTo(email).at(-1)!;
const linkIn = (email: string) => new URL(last(email).action!.url).searchParams.get('in')!;
const soon = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
let n = 0;
const address = (tag: string) => `${tag}.${++n}@door-check.com`;
const PASSWORD = 'three plain words here';

async function member(tag: string): Promise<{ b: Browser; email: string }> {
  const b = new Browser();
  const email = address(tag);
  await b.req('POST', '/api/auth/magic', { email });
  const r = await b.req('POST', '/api/auth/code', { code: last(email).code });
  expect(r.status).toBe(200);
  return { b, email };
}

describe('a code by email', () => {
  test('a new person types six numbers and has an account, with a proven inbox', async () => {
    const b = new Browser();
    const email = address('new');
    expect((await b.req('POST', '/api/auth/magic', { email, next: '/?view=grow' })).json).toEqual({
      ok: true,
      message: 'Check your inbox for your code.',
    });
    expect(b.signedIn).toBe(false);
    const mail = last(email);
    expect(mail.code).toMatch(/^\d{6}$/);
    expect(mail.subject.startsWith(mail.code!)).toBe(true);
    const r = await b.req('POST', '/api/auth/code', { code: `${mail.code!.slice(0, 3)} ${mail.code!.slice(3)}` });
    expect(r.json).toMatchObject({ isNew: true, passkeys: 0, next: `${config.appUrl}/?view=grow`, user: { email } });
    expect(b.signedIn).toBe(true);
    expect((await findUserByEmail(email))!.email_verified_at).not.toBeNull();
  });

  test('five wrong tries end a code, however many come at once', async () => {
    const b = new Browser();
    const email = address('guess');
    await b.req('POST', '/api/auth/magic', { email });
    const code = last(email).code!;
    const tries = await Promise.all(
      Array.from({ length: 8 }, () => b.req('POST', '/api/auth/code', { code: wrong(code) })),
    );
    expect(tries.filter((t) => t.status === 400).length).toBeLessThanOrEqual(4);
    expect(tries.some((t) => t.status === 410)).toBe(true);
    expect((await b.req('POST', '/api/auth/code', { code })).status).toBe(410);
    expect(b.signedIn).toBe(false);
  });

  test('the numbers open nothing in another browser', async () => {
    const [asker, stranger] = [new Browser(), new Browser()];
    const email = address('elsewhere');
    await asker.req('POST', '/api/auth/magic', { email });
    await stranger.req('POST', '/api/auth/magic', { email: address('own') });
    expect((await stranger.req('POST', '/api/auth/code', { code: last(email).code })).status).toBe(400);
    expect((await new Browser().req('POST', '/api/auth/code', { code: last(email).code })).status).toBe(410);
    expect((await asker.req('POST', '/api/auth/code', { code: last(email).code })).status).toBe(200);
  });

  test('asked for twice, both mails work, and using one uses up the other', async () => {
    const b = new Browser();
    const email = address('twice');
    await b.req('POST', '/api/auth/magic', { email });
    const first = last(email);
    await b.req('POST', '/api/auth/magic', { email });
    const second = last(email);
    expect((await b.req('POST', '/api/auth/code', { code: first.code })).status).toBe(200);
    const link = new URL(second.action!.url).searchParams.get('in')!;
    expect((await b.req('POST', '/api/auth/link', { in: link })).status).toBe(410);
  });

  test('it runs out after a quarter of an hour', async () => {
    const b = new Browser();
    const email = address('late');
    await b.req('POST', '/api/auth/magic', { email });
    await db.run('UPDATE auth_tokens SET expires_at = ? WHERE email = ?', Date.now() - 1, email);
    expect((await b.req('POST', '/api/auth/code', { code: last(email).code })).status).toBe(410);
  });

  test('our database alone opens nothing: neither the numbers nor the link are in it', async () => {
    const email = address('kept');
    await new Browser().req('POST', '/api/auth/magic', { email });
    const row = JSON.stringify(await db.all('SELECT * FROM auth_tokens WHERE email = ?', email));
    expect(row).not.toContain(last(email).code!);
    expect(row).not.toContain(linkIn(email));
  });
});

describe("the mail's button", () => {
  test('a virus scanner opening it uses nothing up; the person still gets in', async () => {
    const email = address('scanned');
    await new Browser().req('POST', '/api/auth/magic', { email });
    const link = linkIn(email);
    const scanner = new Browser();
    for (let i = 0; i < 3; i++) expect((await scanner.req('GET', `/api/auth/link?in=${link}`)).status).toBe(200);
    expect((await scanner.req('GET', `/api/auth/magic?token=${link}`)).to).toBe(`${config.appUrl}/?in=${link}`);
    expect(scanner.signedIn).toBe(false);
    const phone = new Browser();
    expect((await phone.req('GET', `/api/auth/link?in=${link}`)).json).toEqual({
      email,
      purpose: 'sign_in',
      here: false,
    });
    expect((await phone.req('POST', '/api/auth/link', { in: link })).status).toBe(200);
    expect(phone.signedIn).toBe(true);
    expect((await new Browser().req('POST', '/api/auth/link', { in: link })).status).toBe(410);
  });

  test('in the browser that asked, there is nothing left to ask', async () => {
    const b = new Browser();
    const email = address('same');
    await b.req('POST', '/api/auth/magic', { email });
    expect((await b.req('GET', `/api/auth/link?in=${linkIn(email)}`)).json.here).toBe(true);
  });

  test('after signing in it only ever goes to our own pages', async () => {
    for (const next of ['https://evil.example/', '//evil.example', 'evil']) {
      const b = new Browser();
      const email = address('next');
      await b.req('POST', '/api/auth/magic', { email, next });
      const r = await b.req('POST', '/api/auth/code', { code: last(email).code });
      expect(new URL(r.json.next).origin).toBe(new URL(config.appUrl).origin);
    }
  });
});

describe('a forgotten password', () => {
  test('a code, a new password, signed in; every other browser is out and the old one is dead', async () => {
    const { b, email } = await member('forgot');
    expect((await b.req('POST', '/api/auth/password', { password: PASSWORD })).status).toBe(200);
    const lost = new Browser();
    await lost.req('POST', '/api/auth/forgot', { email });
    expect(last(email).subject).toContain('new password');
    const { json } = await lost.req('POST', '/api/auth/code', { code: last(email).code });
    expect(json.email).toBe(email);
    expect(lost.signedIn).toBe(false);
    expect((await lost.req('POST', '/api/auth/reset', { token: json.choose, password: 'short' })).json.code).toBe(
      'password',
    );
    expect(
      (await lost.req('POST', '/api/auth/reset', { token: json.choose, password: 'another three words' })).status,
    ).toBe(200);
    expect(lost.signedIn).toBe(true);
    expect((await b.req('GET', '/api/auth/me')).json.user).toBeNull();
    expect((await new Browser().req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(401);
    expect(
      (await new Browser().req('POST', '/api/auth/reset', { token: json.choose, password: 'one more time please' }))
        .status,
    ).toBe(410);
    await soon();
    expect(last(email).subject).toBe('Your password was changed');
  });

  test('no account there: the same answer on screen, and a mail that opens one', async () => {
    const b = new Browser();
    const email = address('nobody');
    const known = await member('somebody');
    const a1 = await b.req('POST', '/api/auth/forgot', { email });
    const a2 = await b.req('POST', '/api/auth/forgot', { email: known.email });
    expect(a1).toEqual(a2);
    expect(last(email).title).toBe('Type this, and you are in');
  });

  test('a stolen password is refused, and a list that is down stops nobody', async () => {
    const { b } = await member('leak');
    const print = createHash('sha1').update('correct horse battery').digest('hex').toUpperCase();
    const asked: string[] = [];
    pretendLeaks(async (p) => (asked.push(p), `${print.slice(5)}:4021\r\n0000000000000000000000000000000000A:0`));
    expect((await b.req('POST', '/api/auth/password', { password: 'correct horse battery' })).json.error).toContain(
      'stolen',
    );
    expect(asked).toEqual([print.slice(0, 5)]);
    pretendLeaks(async () => Promise.reject(new Error('down')));
    expect((await b.req('POST', '/api/auth/password', { password: 'correct horse battery' })).status).toBe(200);
    pretendLeaks(null);
  });
});

describe('someone else signs in', () => {
  test('a letter for a browser we never saw, none for a known one, and "It wasn\'t me" locks it to the inbox', async () => {
    const { b, email } = await member('watch');
    await b.req('POST', '/api/auth/password', { password: PASSWORD });
    await soon();
    const before = mailsTo(email).length;
    await b.req('POST', '/api/auth/logout');
    await b.req('POST', '/api/auth/login', { email, password: PASSWORD });
    await soon();
    expect(mailsTo(email)).toHaveLength(before);
    const thief = new Browser();
    thief.ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    expect((await thief.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
    await soon();
    const letter = last(email);
    expect(letter.title).toBe('Was this you?');
    expect(letter.text).toContain('Windows');
    const team = (await thief.req('GET', '/api/auth/me')).json.teams[0].id;
    const key = (await thief.req('POST', `/api/teams/${team}/keys`, { name: 'back door', scope: 'read' })).json;
    expect(key).toBeTruthy();
    const token = new URL(letter.action!.url).searchParams.get('notme')!;
    expect((await new Browser().req('POST', '/api/auth/not-me', { token })).json).toEqual({ ok: true, email });
    for (const x of [thief, b]) expect((await x.req('GET', '/api/auth/me')).json.user).toBeNull();
    expect((await new Browser().req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(401);
    const live = await db.get<{ n: number }>(
      'SELECT count(*) AS n FROM api_keys WHERE team_id = ? AND revoked_at IS NULL',
      team,
    );
    expect(Number(live!.n)).toBe(0);
    expect((await new Browser().req('POST', '/api/auth/not-me', { token })).status).toBe(410);
    await soon();
    expect(last(email).title).toBe('Everyone is signed out');
  });

  test('where I am signed in: this browser first, any other can be put out, and nobody can touch a stranger’s', async () => {
    const { b, email } = await member('doors');
    const phone = new Browser();
    await phone.req('POST', '/api/auth/magic', { email });
    await phone.req('POST', '/api/auth/code', { code: last(email).code });
    const { browsers } = (await b.req('GET', '/api/auth/doors')).json;
    expect(browsers.map((x: any) => x.here)).toEqual([true, false]);
    const other = await member('stranger');
    expect((await other.b.req('DELETE', `/api/auth/doors/${browsers[1].id}`)).status).toBe(404);
    expect((await phone.req('GET', '/api/auth/me')).json.user).not.toBeNull();
    expect((await b.req('DELETE', `/api/auth/doors/${browsers[1].id}`)).status).toBe(200);
    expect((await phone.req('GET', '/api/auth/me')).json.user).toBeNull();
    expect((await b.req('GET', '/api/auth/me')).json.user).not.toBeNull();
  });

  test('signing in again in one browser ends the sign-in it had: one browser, one line', async () => {
    const { b, email } = await member('again');
    const old = b.jar.get('omh_s')!;
    b.jar.delete('omh_s');
    await b.req('POST', '/api/auth/magic', { email });
    expect((await b.req('POST', '/api/auth/code', { code: last(email).code })).status).toBe(200);
    expect((await b.req('GET', '/api/auth/doors')).json.browsers.length).toBe(1);
    const copy = new Browser();
    copy.jar.set('omh_s', old);
    expect((await copy.req('GET', '/api/auth/me')).json.user).toBeNull();
  });
});

const sha = (d: Uint8Array | string) => createHash('sha256').update(d).digest();
const b64 = (d: Uint8Array) => Buffer.from(d).toString('base64url');
function cbor(v: unknown): Buffer {
  const head = (major: number, len: number) =>
    len < 24
      ? Buffer.from([(major << 5) | len])
      : len < 256
        ? Buffer.from([(major << 5) | 24, len])
        : Buffer.from([(major << 5) | 25, len >> 8, len & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  const m = v as Map<unknown, unknown>;
  return Buffer.concat([head(5, m.size), ...[...m].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
class Phone {
  id = randomBytes(32);
  keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  count = 0;
  constructor(private o: { origin?: string; rp?: string; person?: boolean } = {}) {}
  private client = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: this.o.origin ?? config.appOrigin, crossOrigin: false }));
  private data(attested: boolean): Buffer {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(++this.count);
    const flags = 1 | (this.o.person === false ? 0 : 4) | (attested ? 64 : 0);
    const head = Buffer.concat([sha(this.o.rp ?? new URL(config.appUrl).hostname), Buffer.from([flags]), n]);
    if (!attested) return head;
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    );
    return Buffer.concat([head, Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]);
  }
  make(o: { challenge: string }) {
    const obj = cbor(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', this.data(true)],
      ]),
    );
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.client('webauthn.create', o.challenge)),
        attestationObject: b64(obj),
        transports: ['internal'],
      },
    };
  }
  answer(o: { challenge: string }, key: KeyObject = this.keys.privateKey) {
    const auth = this.data(false);
    const client = this.client('webauthn.get', o.challenge);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(client),
        authenticatorData: b64(auth),
        signature: b64(sign('sha256', Buffer.concat([auth, sha(client)]), key)),
      },
    };
  }
}

describe('a passkey', () => {
  let owner: { b: Browser; email: string };
  const phone = new Phone();
  beforeAll(async () => {
    owner = await member('face');
    const start = await owner.b.req('POST', '/api/auth/passkeys/start');
    expect(start.json.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    const made = await owner.b.req('POST', '/api/auth/passkeys', { answer: phone.make(start.json), name: 'My phone' });
    expect(made.status).toBe(201);
    await soon();
  });

  test('it was made, its owner was told, and only its public half is kept', async () => {
    expect(last(owner.email).text).toContain('My phone');
    expect((await owner.b.req('GET', '/api/auth/doors')).json.passkeys).toMatchObject([
      { name: 'My phone', used_at: null },
    ]);
    const kept = JSON.stringify(await db.all('SELECT * FROM passkeys'));
    expect(kept).not.toContain(phone.keys.privateKey.export({ format: 'jwk' }).d as string);
  });

  const signIn = async (b: Browser, answer: (o: { challenge: string }) => unknown) => {
    const o = (await b.req('POST', '/api/auth/passkey/start')).json;
    expect(o.allowCredentials ?? []).toEqual([]);
    return b.req('POST', '/api/auth/passkey', answer(o));
  };

  test('it signs its owner in, with no email typed', async () => {
    const b = new Browser();
    const r = await signIn(b, (o) => phone.answer(o));
    expect(r.json.user.email).toBe(owner.email);
    expect(b.signedIn).toBe(true);
  });

  test('refused: another key, a copy of our page, no face shown, an old answer, a stranger’s passkey', async () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    expect((await signIn(new Browser(), (o) => phone.answer(o, other))).status).toBe(401);
    for (const bad of [
      { origin: 'https://app.ranktape.com.evil.example' },
      { rp: 'evil.example' },
      { person: false },
    ]) {
      const fake = new Phone(bad);
      fake.id = phone.id;
      fake.keys = phone.keys;
      fake.count = 1000;
      expect((await signIn(new Browser(), (o) => fake.answer(o))).status).toBe(401);
    }
    const b = new Browser();
    const o = (await b.req('POST', '/api/auth/passkey/start')).json;
    const ask = b.jar.get('rt_pk')!;
    const answer = phone.answer(o);
    expect((await b.req('POST', '/api/auth/passkey', answer)).status).toBe(200);
    const replay = new Browser();
    replay.jar.set('rt_pk', ask);
    expect((await replay.req('POST', '/api/auth/passkey', answer)).status).toBe(401);
    expect((await signIn(new Browser(), (x) => new Phone().answer(x))).status).toBe(401);
  });

  test('taken off, it opens nothing; and nobody can take off a stranger’s', async () => {
    const { passkeys } = (await owner.b.req('GET', '/api/auth/doors')).json;
    const stranger = await member('taker');
    expect((await stranger.b.req('DELETE', `/api/auth/passkeys/${passkeys[0].id}`)).status).toBe(404);
    expect((await owner.b.req('DELETE', `/api/auth/passkeys/${passkeys[0].id}`)).status).toBe(200);
    expect((await signIn(new Browser(), (o) => phone.answer(o))).status).toBe(401);
  });
});

test('every letter reads in plain text too, with its numbers and its button', () => {
  const m = last('new.1@door-check.com');
  for (const say of [renderText(m), renderHtml(m)]) {
    expect(say).toContain(m.code!);
    expect(say).toContain(new URL(m.action!.url).searchParams.get('in')!);
  }
});
