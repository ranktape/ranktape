import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { config } from '../config';
import { createSite } from '../db/app';
import { serviceAccount, serviceAccountEmail, serviceAccountToken } from '../lib/google';
import { integrationFor, integrationSecret } from '../revenue/integrations';
import { connectByServiceAccount, findOwnProperty, revokeGsc, syncGsc } from './gsc';

/** Connecting Search Console by adding this server's Google address, against a stand-in for Google. */
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const EMAIL = 'ranktape-reader@ranktape-test.iam.gserviceaccount.com';
const KEY = JSON.stringify({
  type: 'service_account',
  client_email: EMAIL,
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
});

/**
 * Google: hands out a token for a correctly signed note, and only shows properties that this address was
 * added to.
 */
function google(allowed: Record<string, string>, opts: { searchStatus?: number } = {}) {
  const asked: string[] = [];
  const signIns: Array<Record<string, any>> = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    if (url === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
      const [head, claims, signature] = body.get('assertion')!.split('.');
      const good = createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature!, 'base64url');
      if (!good) return new Response('{"error":"invalid_grant"}', { status: 400 });
      signIns.push(JSON.parse(Buffer.from(claims!, 'base64url').toString()));
      return Response.json({ access_token: 'sa-token', expires_in: 3600 });
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sa-token');
    if (url.includes('/searchAnalytics/')) return new Response('{}', { status: opts.searchStatus ?? 200 });
    const property = decodeURIComponent(url.split('/sites/')[1] ?? '');
    return allowed[property]
      ? Response.json({ siteUrl: property, permissionLevel: allowed[property] })
      : new Response('{}', { status: 403 });
  }) as unknown as typeof fetch;
  return { fetcher, asked, signIns };
}

const yes = async () => true;
const before = config.google.serviceAccount;

beforeAll(() => {
  config.google.serviceAccount = KEY;
});
afterAll(() => {
  config.google.serviceAccount = before;
});

describe("this server's Google address", () => {
  test('the key can be given as is or as base64, and a broken one is not a crash', () => {
    expect(serviceAccount(KEY)?.client_email).toBe(EMAIL);
    expect(serviceAccount(Buffer.from(KEY).toString('base64'))?.client_email).toBe(EMAIL);
    expect(serviceAccount('not a key')).toBeNull();
    expect(serviceAccount('')).toBeNull();
    expect(serviceAccountEmail()).toBe(EMAIL);
  });

  test('it signs in with a note signed by its key, read-only, and reuses the token', async () => {
    const g = google({});
    const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
    expect(await serviceAccountToken(scope, g.fetcher, 1_000_000_000_000)).toBe('sa-token');
    expect(await serviceAccountToken(scope, g.fetcher, 1_000_000_000_000 + 1000)).toBe('sa-token');
    expect(g.signIns.length).toBe(1);
    expect(g.signIns[0]!.iss).toBe(EMAIL);
    expect(g.signIns[0]!.scope).toBe(scope);
    expect(g.signIns[0]!.aud).toBe('https://oauth2.googleapis.com/token');
  });
});

describe('finding the site in Search Console', () => {
  test('its own property, whichever form it has, whole-domain first', async () => {
    expect(
      await findOwnProperty(
        'clipfen.com',
        'sa-token',
        google({ 'sc-domain:clipfen.com': 'siteRestrictedUser', 'https://clipfen.com/': 'siteOwner' }).fetcher,
      ),
    ).toBe('sc-domain:clipfen.com');
    expect(
      await findOwnProperty(
        'www.clipfen.com',
        'sa-token',
        google({ 'https://www.clipfen.com/': 'siteFullUser' }).fetcher,
      ),
    ).toBe('https://www.clipfen.com/');
    expect(
      await findOwnProperty('clipfen.com', 'sa-token', google({ 'http://clipfen.com/': 'siteRestrictedUser' }).fetcher),
    ).toBe('http://clipfen.com/');
  });

  test("someone else's site, an unverified property or a parent domain never match", async () => {
    expect(
      await findOwnProperty('clipfen.com', 'sa-token', google({ 'sc-domain:other.com': 'siteOwner' }).fetcher),
    ).toBeNull();
    expect(
      await findOwnProperty(
        'clipfen.com',
        'sa-token',
        google({ 'sc-domain:clipfen.com': 'siteUnverifiedUser' }).fetcher,
      ),
    ).toBeNull();
    expect(
      await findOwnProperty('tenant.saas.com', 'sa-token', google({ 'sc-domain:saas.com': 'siteOwner' }).fetcher),
    ).toBeNull();
  });

  test('it never asks for the list of properties, which holds every customer', async () => {
    const g = google({ 'sc-domain:clipfen.com': 'siteRestrictedUser' });
    await findOwnProperty('clipfen.com', 'sa-token', g.fetcher);
    expect(g.asked.some((u) => u.endsWith('/sites') || u.endsWith('/sites/'))).toBe(false);
  });
});

describe('connecting a site', () => {
  test("a site that isn't proven gets nowhere, even if Google would agree", async () => {
    const site = await createSite({ domain: 'not-proven.example.com', teamId: null });
    const g = google({ 'sc-domain:not-proven.example.com': 'siteOwner' });
    const r = await connectByServiceAccount(site, async () => false, g.fetcher);
    expect(r).toMatchObject({ connected: false, reason: 'prove_site' });
    expect(g.asked.length).toBe(0);
    expect(await integrationFor(site.id, 'gsc')).toBeNull();
  });

  test('before the address is added, it says exactly what to do and saves nothing', async () => {
    const site = await createSite({ domain: 'not-added.example.com', teamId: null });
    const r = await connectByServiceAccount(site, yes, google({}).fetcher);
    expect(r).toMatchObject({ connected: false, reason: 'not_added' });
    expect((r as { message: string }).message).toContain(EMAIL);
    expect(await integrationFor(site.id, 'gsc')).toBeNull();
  });

  test('once it is added: connected, with no Google password or token stored for the customer', async () => {
    const site = await createSite({ domain: 'added.example.com', teamId: null });
    expect(
      await connectByServiceAccount(site, yes, google({ 'sc-domain:added.example.com': 'siteRestrictedUser' }).fetcher),
    ).toEqual({ connected: true, property: 'sc-domain:added.example.com' });
    const i = (await integrationFor(site.id, 'gsc'))!;
    expect(i.has_secret).toBe(true);
    expect(i.status).toBe('ok');
    expect(i.config).toMatchObject({
      via: 'service',
      property: 'sc-domain:added.example.com',
      account: EMAIL,
      canSubmit: false,
      initialSyncDone: false,
    });
    expect(await integrationSecret(i.id)).toBe('service-account');
  });

  test('if the owner removes the address later, the site says how to fix it', async () => {
    const site = await createSite({ domain: 'removed-later.example.com', teamId: null });
    await connectByServiceAccount(
      site,
      yes,
      google({ 'sc-domain:removed-later.example.com': 'siteRestrictedUser' }).fetcher,
    );
    await expect(syncGsc(site, { days: 1, fetcher: google({}, { searchStatus: 403 }).fetcher })).rejects.toThrow();
    const i = (await integrationFor(site.id, 'gsc'))!;
    expect(i.status).toBe('error');
    expect(i.last_error).toContain(EMAIL);
    expect(i.last_error).toContain('Add it back');
  });

  test('disconnecting does not call Google to revoke a token we never had', async () => {
    const site = await createSite({ domain: 'disconnect.example.com', teamId: null });
    await connectByServiceAccount(
      site,
      yes,
      google({ 'sc-domain:disconnect.example.com': 'siteRestrictedUser' }).fetcher,
    );
    const real = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (async () => {
      called++;
      return new Response('{}');
    }) as unknown as typeof fetch;
    try {
      await revokeGsc(site.id);
    } finally {
      globalThis.fetch = real;
    }
    expect(called).toBe(0);
    expect(await integrationFor(site.id, 'gsc')).toBeNull();
  });
});
