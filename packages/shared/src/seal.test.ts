import { describe, expect, test } from 'bun:test';
import { boxLabel, codeBytes, keysFromCode, lockBox, newCode, openBox, pack, unpack, PUBLIC_KEY_RE } from './seal';

describe('the lock on a recording', () => {
  test('a code is 32 random bytes, and reading it back forgives how people type', () => {
    const code = newCode();
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){12}[0-9A-HJKMNP-TV-Z]{4}$/);
    const bytes = codeBytes(code)!;
    expect(bytes.length).toBe(32);
    expect(codeBytes(code.toLowerCase().replace(/-/g, ' '))).toEqual(bytes);
    expect(codeBytes(code.replace(/0/g, 'O').replace(/1/g, 'l'))).toEqual(bytes);
    expect(codeBytes(code.slice(0, -1))).toBeNull();
    expect(codeBytes('not a code')).toBeNull();
    expect(newCode()).not.toBe(code);
  });

  test('the same code gives the same key on any device, and the private half stays in the browser', async () => {
    const code = newCode();
    const a = (await keysFromCode(code))!;
    const b = (await keysFromCode(code.toLowerCase()))!;
    expect(a.publicKey).toMatch(PUBLIC_KEY_RE);
    expect(b.publicKey).toBe(a.publicKey);
    expect(a.pair.privateKey.extractable).toBe(false);
    expect((await keysFromCode(newCode()))!.publicKey).not.toBe(a.publicKey);
  });

  test('a box opens only with the owner key, for the same site, page load and number', async () => {
    const owner = (await keysFromCode(newCode()))!;
    const stranger = (await keysFromCode(newCode()))!;
    const plain = new TextEncoder().encode('Ada typed nothing; the page said SECRET-TEXT-123');
    const label = boxLabel('example.com', 'part1', 0);
    const box = await lockBox(owner.publicKey, plain, label);
    expect(new TextDecoder().decode(box)).not.toContain('SECRET');
    expect(new TextDecoder().decode(await openBox(owner.pair, box, label))).toBe(new TextDecoder().decode(plain));
    await expect(openBox(stranger.pair, box, label)).rejects.toThrow();
    await expect(openBox(owner.pair, box, boxLabel('example.com', 'part1', 1))).rejects.toThrow();
    await expect(openBox(owner.pair, box, boxLabel('example.com', 'part2', 0))).rejects.toThrow();
    await expect(openBox(owner.pair, box, boxLabel('other.com', 'part1', 0))).rejects.toThrow();
    const changed = box.slice();
    changed[changed.length - 1]! ^= 1;
    await expect(openBox(owner.pair, changed, label)).rejects.toThrow();
    // Two boxes of the same words look nothing alike: each has its own one-time key.
    const again = await lockBox(owner.publicKey, plain, label);
    expect(again).not.toEqual(box);
  });

  test('events are squeezed before they are locked, and come back the same', async () => {
    const events = Array.from({ length: 200 }, (_, i) => ({
      type: 3,
      timestamp: 1_700_000_000_000 + i,
      data: { source: 1, positions: [{ x: i, y: i * 2 }] },
    }));
    const packed = await pack(events);
    expect(packed.length).toBeLessThan(JSON.stringify(events).length / 4);
    expect(await unpack(packed)).toEqual(events);
  });
});
