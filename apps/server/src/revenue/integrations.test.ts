import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR ??= mkdtempSync(join(tmpdir(), 'rt-integrations-'));

const { createSite } = await import('../db/app');
const { integrationFor, saveIntegration } = await import('./integrations');

/**
 * Two parts of the server can change one connection's settings at the same moment (Vercel: the daily read
 * saves where it got to while the log drain saves that it was made).
 */
test('two changes to one connection at the same moment both stay', async () => {
  const site = await createSite({ domain: `both-${Date.now().toString(36)}.example.com` });
  await saveIntegration(site.id, 'vercel', { secret: 's', config: { via: 'vercel', property: 'prj_1' } });
  await Promise.all([
    saveIntegration(site.id, 'vercel', { config: { drain: { state: 'on', id: 'drn_1' } } }),
    saveIntegration(site.id, 'vercel', { config: { seenUntil: 5, lastSyncAt: 6 } }),
  ]);
  expect((await integrationFor(site.id, 'vercel'))!.config).toMatchObject({
    via: 'vercel',
    property: 'prj_1',
    drain: { state: 'on', id: 'drn_1' },
    seenUntil: 5,
    lastSyncAt: 6,
  });
  // A new secret, at the same moment as a change of settings: both stay too.
  await Promise.all([
    saveIntegration(site.id, 'vercel', { secret: 't', config: { user: 'u' } }),
    saveIntegration(site.id, 'vercel', { config: { lastFound: 2 } }),
  ]);
  expect((await integrationFor(site.id, 'vercel'))!.config).toMatchObject({
    drain: { state: 'on', id: 'drn_1' },
    user: 'u',
    lastFound: 2,
  });
});

/**
 * The payment company's test-mode secret lives inside the settings: other changes keep it, and clearing it
 * clears it.
 */
test('the test-mode secret stays through other changes, and goes only when cleared', async () => {
  const { integrationTestSecret } = await import('./integrations');
  const site = await createSite({ domain: `test-secret-${Date.now().toString(36)}.example.com` });
  const made = await saveIntegration(site.id, 'razorpay', { secret: 'live-1', testSecret: 'test-1' });
  expect(made.has_test_secret).toBe(true);
  expect(made.config).not.toHaveProperty('testSecretEnc');
  await saveIntegration(site.id, 'razorpay', { config: { note: 'x' } });
  await saveIntegration(site.id, 'razorpay', { secret: 'live-2' });
  expect(await integrationTestSecret(made.id)).toBe('test-1');
  const cleared = await saveIntegration(site.id, 'razorpay', { testSecret: null, config: { note: 'y' } });
  expect(cleared.has_test_secret).toBe(false);
  expect(cleared.config).toMatchObject({ note: 'y' });
  expect(await integrationTestSecret(made.id)).toBeNull();
});

/**
 * A store's key from WooCommerce's one click (woo-connect.ts) is kept encrypted the same way, by name: other
 * changes, a new secret and the test-mode secret going all keep it; only clearing it by name removes it, and
 * never another one.
 */
test('a kept-encrypted value stays through other changes, and goes only when it is cleared by name', async () => {
  const { integrationHidden, integrationTestSecret } = await import('./integrations');
  const site = await createSite({ domain: `hidden-${Date.now().toString(36)}.example.com` });
  const made = await saveIntegration(site.id, 'woocommerce', {
    secret: 'live-1',
    testSecret: 'test-1',
    hidden: { wcKeysEnc: 'ck-and-cs' },
    config: { wcStore: 'https://shop.example.com' },
  });
  expect(made.config).not.toHaveProperty('wcKeysEnc');
  await Promise.all([
    saveIntegration(site.id, 'woocommerce', { config: { wcHooks: [1, 2] } }),
    saveIntegration(site.id, 'woocommerce', { secret: 'live-2' }),
  ]);
  await saveIntegration(site.id, 'woocommerce', { testSecret: null });
  expect(await integrationHidden(made.id, 'wcKeysEnc')).toBe('ck-and-cs');
  expect(await integrationTestSecret(made.id)).toBeNull();
  const cleared = await saveIntegration(site.id, 'woocommerce', {
    hidden: { wcKeysEnc: null },
    config: { note: 'gone' },
  });
  expect(await integrationHidden(made.id, 'wcKeysEnc')).toBeNull();
  expect(cleared.config).toMatchObject({ wcStore: 'https://shop.example.com', wcHooks: [1, 2], note: 'gone' });
});
