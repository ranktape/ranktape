import { describe, expect, test } from 'bun:test';
import { b64u, encryptPush, isPushService, unb64u } from './webpush';

/**
 * The example the standard itself gives (RFC 8291, section 5 and appendix A): every key, and the bytes that
 * must come out.
 */
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  receiverPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  receiverPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  senderPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const src = (b: Uint8Array): BufferSource => b as unknown as BufferSource;

async function pair(privateKey: string, publicKey: string): Promise<CryptoKeyPair> {
  const pub = unb64u(publicKey);
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64u(pub.slice(1, 33)),
    y: b64u(pub.slice(33, 65)),
    d: privateKey,
    ext: true,
  };
  return {
    privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', src(pub), { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
}

/** The browser's side, written from the standard and not from our code: opens what we sealed. */
async function open(
  body: Uint8Array,
  receiver: CryptoKeyPair,
  receiverPublic: Uint8Array,
  auth: Uint8Array,
): Promise<string> {
  const salt = body.slice(0, 16);
  const idLen = body[20]!;
  const senderPublic = body.slice(21, 21 + idLen);
  const sealed = body.slice(21 + idLen);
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
        public: await crypto.subtle.importKey(
          'raw',
          src(senderPublic),
          { name: 'ECDH', namedCurve: 'P-256' },
          false,
          [],
        ),
      },
      receiver.privateKey,
      256,
    ),
  );
  const e = new TextEncoder();
  const info = new Uint8Array([...e.encode('WebPush: info\0'), ...receiverPublic, ...senderPublic]);
  const ikm = await hkdf(auth, shared, info, 256);
  const key = await crypto.subtle.importKey(
    'raw',
    src(await hkdf(salt, ikm, e.encode('Content-Encoding: aes128gcm\0'), 128)),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const nonce = await hkdf(salt, ikm, e.encode('Content-Encoding: nonce\0'), 96);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: src(nonce), tagLength: 128 }, key, src(sealed)),
  );
  expect(plain[plain.length - 1]).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

describe('a notification is sealed the way the standard says', () => {
  test("with the standard's own keys, the bytes are the standard's own bytes", async () => {
    const out = await encryptPush(
      new TextEncoder().encode(RFC.plaintext),
      unb64u(RFC.receiverPublic),
      unb64u(RFC.auth),
      { salt: unb64u(RFC.salt), keys: await pair(RFC.senderPrivate, RFC.senderPublic) },
    );
    expect(b64u(out)).toBe(RFC.body);
  });

  test('with fresh keys every time, only the browser it was sealed for can open it', async () => {
    const browser = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', browser.publicKey));
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const text = JSON.stringify({
      web_push: 8030,
      notification: {
        title: 'New payment · example.com',
        body: '$29 from Google',
        navigate: 'https://app.example/?site=example.com',
      },
    });
    const a = await encryptPush(new TextEncoder().encode(text), pub, auth);
    const b = await encryptPush(new TextEncoder().encode(text), pub, auth);
    expect(b64u(a)).not.toBe(b64u(b));
    expect(await open(a, browser, pub, auth)).toBe(text);
    // Another browser, or the same one with another secret, cannot.
    const other = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    await expect(open(a, other, pub, auth)).rejects.toThrow();
    await expect(open(a, browser, pub, crypto.getRandomValues(new Uint8Array(16)))).rejects.toThrow();
  });

  test('what is not a browser subscription, or too long for a notification, is refused', async () => {
    const ok = unb64u(RFC.receiverPublic);
    await expect(encryptPush(new Uint8Array(10), ok.slice(1), unb64u(RFC.auth))).rejects.toThrow(
      'Not a browser subscription',
    );
    await expect(encryptPush(new Uint8Array(10), ok, new Uint8Array(8))).rejects.toThrow('Not a browser subscription');
    await expect(encryptPush(new Uint8Array(3001), ok, unb64u(RFC.auth))).rejects.toThrow('Too long');
    expect(unb64u('not base64 !!').length).toBe(0);
    expect(unb64u('').length).toBe(0);
    expect(b64u(unb64u('BTBZMqHH6r4Tts7J/aSIgg=='))).toBe('BTBZMqHH6r4Tts7J_aSIgg');
  });
});

describe('a notification only ever goes to a browser maker', () => {
  test("Google's, Mozilla's, Apple's and Microsoft's push services", () => {
    for (const u of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://web.push.apple.com/QOk-x',
      'https://wns2-by3p.notify.windows.com/w/?token=x',
    ])
      expect([u, isPushService(u)]).toEqual([u, true]);
  });

  test('never anywhere else, however the address is dressed up', () => {
    for (const u of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://fcm.googleapis.com.evil.example/fcm/send/abc',
      'https://evil.example/fcm.googleapis.com',
      'https://user:pass@fcm.googleapis.com/x',
      'https://169.254.169.254/latest/meta-data/',
      'https://localhost/x',
      'https://notfcm.googleapis.com.example/',
      'https://xfcm.googleapis.com/x',
      'javascript:alert(1)',
      '',
      `https://fcm.googleapis.com/${'x'.repeat(2100)}`,
    ])
      expect([u.slice(0, 60), isPushService(u)]).toEqual([u.slice(0, 60), false]);
    expect(isPushService(null)).toBe(false);
    expect(isPushService({ endpoint: 'https://fcm.googleapis.com/x' })).toBe(false);
  });
});
