import { describe, expect, test } from 'bun:test';
import { pinPublic, plainFetchError, readCapped, safeFetch } from './safe-fetch';

/** A name server that answers differently each time, the way a DNS rebinding attack does. */
function rebinding(...answers: string[][]) {
  let call = 0;
  return async () =>
    (answers[Math.min(call++, answers.length - 1)] ?? []).map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
}

describe('fetches go to the address that was checked', () => {
  test('a public name is fetched at its checked address, with the real name for Host and the certificate', async () => {
    const t = await pinPublic(
      new URL('https://shop.example/pricing?x=1'),
      'private',
      rebinding(['93.184.215.14'], ['169.254.169.254']),
    );
    expect(t.href).toBe('https://93.184.215.14/pricing?x=1');
    expect(t.host).toBe('shop.example');
    expect(t.tls).toEqual({ serverName: 'shop.example' });
  });

  test('plain http keeps the Host header and needs no certificate name', async () => {
    const t = await pinPublic(new URL('http://shop.example/'), 'private', rebinding(['93.184.215.14']));
    expect(t.href).toBe('http://93.184.215.14/');
    expect(t.host).toBe('shop.example');
    expect(t.tls).toBeUndefined();
  });

  test('a name with any private address is refused', async () => {
    for (const answer of [['10.0.0.5'], ['93.184.215.14', '169.254.169.254'], ['::1'], ['::ffff:127.0.0.1'], []]) {
      await expect(pinPublic(new URL('https://shop.example/'), 'private', rebinding(answer))).rejects.toThrow(
        'private',
      );
    }
  });

  test('IPv4 is preferred, and an IPv6-only name is bracketed', async () => {
    expect(
      (await pinPublic(new URL('https://shop.example/'), 'private', rebinding(['2606:4700::6810:1', '104.16.1.1'])))
        .href,
    ).toBe('https://104.16.1.1/');
    expect((await pinPublic(new URL('https://shop.example/a'), 'private', rebinding(['2606:4700::6810:1']))).href).toBe(
      'https://[2606:4700::6810:1]/a',
    );
  });

  test('address literals are checked without a lookup', async () => {
    const never = async () => {
      throw new Error('no lookup expected');
    };
    expect((await pinPublic(new URL('https://104.16.1.1/x'), 'private', never)).href).toBe('https://104.16.1.1/x');
    await expect(pinPublic(new URL('http://169.254.169.254/latest/meta-data/'), 'private', never)).rejects.toThrow(
      'private',
    );
    await expect(pinPublic(new URL('http://[::1]/'), 'private', never)).rejects.toThrow('private');
  });
});

describe('a private address stays private however it is written', () => {
  const { isPrivateAddress } = require('./safe-fetch') as typeof import('./safe-fetch');
  test('an IPv4 address inside an IPv6 one', () => {
    for (const ip of [
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '::ffff:10.0.0.1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '64:ff9b::a9fe:a9fe',
      '2002:7f00:1::',
      '2002:c0a8:101::1',
      '0:0:0:0:0:ffff:7f00:1',
      '::FFFF:7F00:1',
    ]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });
  test('private IPv6 ranges, the cloud host address, and anything unreadable', () => {
    for (const ip of [
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      'ff02::1',
      '::',
      '::1',
      '2001:db8::1',
      '2001:0:1::1',
      '168.63.129.16',
      '192.0.0.8',
      'not-an-address',
      '1::2::3',
    ]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });
  test('real public addresses still pass', () => {
    for (const ip of [
      '8.8.8.8',
      '93.184.215.14',
      '168.63.129.17',
      '2606:4700::6810:1',
      '2a00:1450:4001:81b::200e',
      '::ffff:8.8.8.8',
      '64:ff9b::808:808',
      '2002:808:808::1',
    ]) {
      expect(isPrivateAddress(ip)).toBe(false);
    }
  });
});

describe('a long page is cut at the limit, not thrown away', () => {
  const pieces = (...sizes: number[]) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        let at = 0;
        for (const n of sizes) {
          c.enqueue(Uint8Array.from({ length: n }, (_, i) => (at + i) % 251));
          at += n;
        }
        c.close();
      },
    });

  test('a first piece bigger than the limit still gives the start of the page', async () => {
    const r = await readCapped(pieces(200_000, 50_000), 120_000);
    expect(r.truncated).toBe(true);
    expect(r.bytes.length).toBe(120_000);
    expect([r.bytes[0], r.bytes[119_999]]).toEqual([0, 119_999 % 251]);
  });

  test('the piece that crosses the limit is kept up to it', async () => {
    const r = await readCapped(pieces(70_000, 70_000, 70_000), 120_000);
    expect(r.truncated).toBe(true);
    expect(r.bytes.length).toBe(120_000);
    expect(r.bytes[70_000]).toBe(70_000 % 251);
  });

  test('a page under the limit comes whole, and exactly at the limit is not called cut', async () => {
    expect(await readCapped(pieces(10, 20), 120_000)).toMatchObject({ truncated: false });
    expect((await readCapped(pieces(10, 20), 120_000)).bytes.length).toBe(30);
    const exact = await readCapped(pieces(60, 60), 120);
    expect([exact.bytes.length, exact.truncated]).toEqual([120, false]);
  });

  test('no body, or no room at all', async () => {
    expect((await readCapped(null, 100)).bytes.length).toBe(0);
    expect(await readCapped(pieces(5), 0)).toMatchObject({ truncated: true });
    expect((await readCapped(pieces(5), 0)).bytes.length).toBe(0);
  });

  test('a title at the start of a huge page is found', async () => {
    const html = new TextEncoder().encode(
      `<!doctype html><html><head><title>Accept a payment</title>${'x'.repeat(500_000)}`,
    );
    const one = new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(html), c.close()) });
    const r = await readCapped(one, 120_000);
    expect(new TextDecoder().decode(r.bytes)).toContain('<title>Accept a payment</title>');
  });
});

describe("a site that can't be opened is explained in plain words", () => {
  const coded = (code: string, message: string) => Object.assign(new TypeError(message), { code });
  // The codes and messages are what Bun 1.4.0 really throws for each case.
  test.each([
    [
      coded('ConnectionRefused', 'Unable to connect. Is the computer able to access the url?'),
      "shop.example didn't answer",
    ],
    [coded('ENOTFOUND', 'getaddrinfo ENOTFOUND shop.example'), "We couldn't find shop.example"],
    [coded('CERT_HAS_EXPIRED', 'certificate has expired'), 'security certificate'],
    [new DOMException('The operation timed out.', 'TimeoutError'), 'took longer than 8 seconds'],
  ])('%s', (raw, words) => {
    const e = plainFetchError(raw, 'shop.example', 8000) as Error & { code?: string };
    expect(e.message).toContain(words);
    expect(e.cause).toBe(raw);
    if (raw instanceof TypeError) expect(e.code).toBe((raw as TypeError & { code: string }).code);
  });

  test('our own refusals are already plain', () => {
    const own = new Error('This address is private and cannot be checked');
    expect(plainFetchError(own, 'shop.example', 8000)).toBe(own);
  });

  test('a real closed port', async () => {
    const was = process.env.ALLOW_PRIVATE_FETCH;
    process.env.ALLOW_PRIVATE_FETCH = '1';
    try {
      await expect(safeFetch('http://127.0.0.1:9/')).rejects.toThrow("127.0.0.1:9 didn't answer");
    } finally {
      if (was === undefined) delete process.env.ALLOW_PRIVATE_FETCH;
      else process.env.ALLOW_PRIVATE_FETCH = was;
    }
  });
});
