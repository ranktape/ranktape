import { describe, expect, test } from 'bun:test';
import { fingerprint, openShare, personalKey, shareCode, SHARE_RE } from './passkey';
import { codeBytes, keysFromCode, lockBox, newCode, toB64 } from './seal';

/** A passkey's secret, as WebAuthn's PRF extension hands it over: 32 bytes. Here, made up. */
const secret = (fill: number) => new Uint8Array(32).fill(fill);

describe('a person’s key from their passkey', () => {
  test('the same secret gives the same key on any device; another secret gives another', async () => {
    const a = await personalKey(secret(1));
    const again = await personalKey(secret(1));
    const b = await personalKey(secret(2));
    expect(a.publicKey).toBe(again.publicKey);
    expect(a.publicKey).not.toBe(b.publicKey);
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    await expect(personalKey(new Uint8Array(16))).rejects.toThrow('32 bytes');
  });

  test('the private half stays inside the browser: a script can use it, never copy it out', async () => {
    const a = await personalKey(secret(3));
    expect(a.pair.privateKey.extractable).toBe(false);
  });
});

describe('shares: a site’s code locked to one person', () => {
  test('the person opens it on a second device and gets the very code and key the owner made', async () => {
    const code = newCode();
    const lock = (await keysFromCode(code))!.publicKey;
    const priya = await personalKey(secret(7));
    const share = await shareCode(code, 'site-1', lock, priya.publicKey);
    expect(share).toMatch(SHARE_RE);
    // Another device with the same synced passkey makes the same key from the same secret.
    const opened = await openShare(await personalKey(secret(7)), share, 'site-1', lock);
    expect(opened.code).toBe(code);
    expect(opened.key.publicKey).toBe(lock);
  });

  test('it opens for nobody else, nowhere else, and not once changed', async () => {
    const code = newCode();
    const lock = (await keysFromCode(code))!.publicKey;
    const priya = await personalKey(secret(7));
    const share = await shareCode(code, 'site-1', lock, priya.publicKey);
    await expect(openShare(await personalKey(secret(8)), share, 'site-1', lock)).rejects.toThrow();
    await expect(openShare(priya, share, 'site-2', lock)).rejects.toThrow();
    const other = (await keysFromCode(newCode()))!.publicKey;
    await expect(openShare(priya, share, 'site-1', other)).rejects.toThrow();
    const bent = share.slice(0, 100) + (share[100] === 'A' ? 'B' : 'A') + share.slice(101);
    await expect(openShare(priya, bent, 'site-1', lock)).rejects.toThrow();
  });

  test('a box planted by someone who knows only the person’s public half, holding another code, is refused', async () => {
    // Our server knows every public half, so it could lock a code of its own choosing under the site's label. The
    // person's browser checks what it opened against the site's key before keeping anything.
    const lock = (await keysFromCode(newCode()))!.publicKey;
    const priya = await personalKey(secret(7));
    const planted = toB64(
      await lockBox(
        priya.publicKey,
        codeBytes(newCode())!,
        new TextEncoder().encode(`omh-share-v1|site-1|${lock}|${priya.publicKey}`),
      ),
    );
    await expect(openShare(priya, planted, 'site-1', lock)).rejects.toThrow('opens another key');
  });

  test('a code that doesn’t open the site’s key is never shared', async () => {
    const priya = await personalKey(secret(7));
    const lock = (await keysFromCode(newCode()))!.publicKey;
    await expect(shareCode(newCode(), 'site-1', lock, priya.publicKey)).rejects.toThrow('doesn’t open');
    await expect(shareCode('not a code', 'site-1', lock, priya.publicKey)).rejects.toThrow('doesn’t open');
  });
});

test('a fingerprint is SHA-256 of the key, its first 5 bytes in the code’s letters (worked out in Python)', async () => {
  // bytes 0..64, base64url; sha256 starts 4b fd 2c 8b 6f: 01001 01111 11110 10010 11001 00010 11011 01111 = 9 F Y J S 2 V F.
  expect(
    await fingerprint('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A'),
  ).toBe('9FYJ-S2VF');
});
