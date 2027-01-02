import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite } from '../db/app';
import { saveIntegration } from '../revenue/integrations';

/** The visitor notice says the site takes payments only when a payment company is connected, not any platform. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);

describe("the visitor notice's payments line", () => {
  test('Search Console or Vercel connected is not a payment; Stripe is', async () => {
    const owner = await createUser({ email: `notice-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', owner.id);
    const site = await createSite({ domain: `notice-${stamp}.example.com`, teamId: team.id });
    const cookie = `rt_s=${await createSession(owner.id)}`;
    const facts = async () => {
      const r = await app.request(`/api/sites/${site.id}/notice`, {
        headers: { Cookie: cookie, Origin: config.appOrigin },
      });
      expect(r.status).toBe(200);
      return ((await r.json()) as { facts: { payments: boolean } }).facts;
    };
    expect((await facts()).payments).toBe(false);
    await saveIntegration(site.id, 'gsc', {
      secret: 'refresh-token',
      config: { via: 'oauth', property: `sc-domain:${site.domain}` },
    });
    await saveIntegration(site.id, 'vercel', { secret: 'token', config: { via: 'own' } });
    expect((await facts()).payments).toBe(false);
    await saveIntegration(site.id, 'stripe', { secret: 'whsec_test' });
    expect((await facts()).payments).toBe(true);
  });
});
