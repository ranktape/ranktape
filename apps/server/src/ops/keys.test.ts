import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-keys-'));
delete process.env.OWNER_EMAILS;

const { db } = await import('../db/app');
const { createUser } = await import('../auth/accounts');
const { isOwner, loadServerKeys } = await import('./keys');

describe('who runs this server', () => {
  test('its first real account, written down once, so it can never pass to a customer', async () => {
    // Other tests share this database, so the ages are set here rather than left to the order things ran in.
    await db.run("DELETE FROM server_keys WHERE name = 'owner'");
    const check = await createUser({ email: 'check@example.com', password: 'a long enough password', verified: true });
    const founder = await createUser({
      email: 'founder@shop.test',
      password: 'a long enough password',
      verified: true,
    });
    await createUser({ email: 'customer@shop.test', password: 'a long enough password', verified: true });
    await db.run('UPDATE users SET created_at = 1 WHERE id = ?', check.id);
    await db.run('UPDATE users SET created_at = 2 WHERE id = ?', founder.id);

    await loadServerKeys();
    expect(isOwner('founder@shop.test')).toBe(true);
    expect(isOwner(' FOUNDER@shop.test ')).toBe(true);
    expect(isOwner('customer@shop.test')).toBe(false);
    expect(isOwner('check@example.com')).toBe(false);

    await db.run('DELETE FROM users WHERE id = ?', founder.id);
    await loadServerKeys();
    expect(isOwner('customer@shop.test')).toBe(false);
    expect(isOwner('founder@shop.test')).toBe(true);
  });
});
