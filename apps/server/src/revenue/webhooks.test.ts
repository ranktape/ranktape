import { beforeAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { createApp } from '../app';
import { createSite, deleteSite, updateSite } from '../db/app';
import { getIntegration, integrationSecret, markIntegration, saveIntegration } from './integrations';
import { looksLikeApiKey, PROVIDERS } from './providers';
import { proveConnection } from './routes';
import { db, POSTGRES_TYPES } from '../db/sql';
import { endpointsReport, endpointsSummary, forgetEndpoints } from '../ops/endpoints';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request('http://localhost:3300' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    }),
  );

let woo = '';
let stripe = '';
let empty = '';

beforeAll(async () => {
  const site = await createSite({ domain: 'hooks.example' });
  woo = (await saveIntegration(site.id, 'woocommerce', { secret: 'woo-secret' })).id;
  stripe = (await saveIntegration(site.id, 'stripe', { secret: 'whsec_test' })).id;
  empty = (await saveIntegration(site.id, 'razorpay', {})).id;
});

describe('saving a signing secret', () => {
  test('a connection made without a secret keeps the secret that arrives later, and the same webhook address', async () => {
    const site = await createSite({ domain: 'late-secret.example' });
    const first = await saveIntegration(site.id, 'dodo', {});
    expect(first.has_secret).toBe(false);
    const saved = await saveIntegration(site.id, 'dodo', { secret: 'whsec_later_value' });
    expect(saved.id).toBe(first.id);
    expect(saved.has_secret).toBe(true);
    expect(await integrationSecret(first.id)).toBe('whsec_later_value');
    // Saving something else leaves it alone.
    expect((await saveIntegration(site.id, 'dodo', { config: { a: 1 } })).has_secret).toBe(true);
  });

  test('a true or false travels the same way on every database driver', async () => {
    expect(POSTGRES_TYPES.boolean.serialize(1)).toBe('t');
    expect(POSTGRES_TYPES.boolean.serialize(true)).toBe('t');
    expect(POSTGRES_TYPES.boolean.serialize(0)).toBe('f');
    expect(POSTGRES_TYPES.boolean.serialize(false)).toBe('f');
    expect((await db.get<{ x: number }>('SELECT CASE WHEN ? THEN 1 ELSE 0 END AS x', 1))?.x).toBe(1);
    expect((await db.get<{ x: number }>('SELECT CASE WHEN ? THEN 1 ELSE 0 END AS x', 0))?.x).toBe(0);
  });
});

describe('who can see the payment list', () => {
  const list = (id: string) => app.fetch(new Request(`http://localhost:3300/api/sites/${id}/integrations`));

  test('a public dashboard still keeps payments to the team', async () => {
    const site = await createSite({ domain: 'open-pay.example' });
    await updateSite(site.id, { settings: { ...site.settings, public: true } });
    await saveIntegration(site.id, 'stripe', { secret: 'whsec_hidden' });
    const res = await list(site.id);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('whsec_hidden');
  });

  test('a private site refuses strangers', async () => {
    const site = await createSite({ domain: 'closed-pay.example' });
    expect((await list(site.id)).status).toBe(401);
  });
});

describe('does this webhook still lead somewhere', () => {
  const ask = (path: string) => app.fetch(new Request('http://localhost:3300' + path));

  test('yes for a live connection, no for an unknown one, no once its site is removed, and nothing changes', async () => {
    const site = await createSite({ domain: 'gone-later.example' });
    const id = (await saveIntegration(site.id, 'dodo', { secret: 'whsec_live' })).id;
    const live = await ask(`/api/webhooks/dodo/${id}`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ connected: true });
    expect(await getIntegration(id)).toMatchObject({ last_error: null, events_received: 0 });

    // the wrong company, or an id we never gave out
    expect(await (await ask(`/api/webhooks/stripe/${id}`)).json()).toEqual({ connected: false });
    const unknown = await ask('/api/webhooks/dodo/nothing-here-1');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ connected: false });

    await deleteSite(site.id);
    const gone = await ask(`/api/webhooks/dodo/${id}`);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ connected: false });
  });
});

describe('payment webhooks', () => {
  test("WooCommerce's unsigned setup ping is answered without a false error", async () => {
    const res = await post(`/api/webhooks/woocommerce/${woo}`, 'webhook_id=7', {
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ping: true });
    expect(await getIntegration(woo)).toMatchObject({ last_error: null, events_received: 0 });
  });

  test('anything else unsigned is refused and shown to the owner', async () => {
    const res = await post(
      `/api/webhooks/woocommerce/${woo}`,
      JSON.stringify({ id: 1, status: 'completed', total: '999.00' }),
    );
    expect(res.status).toBe(401);
    // Unsigned is not a wrong secret: "re-copy the secret" would send the owner to fix the wrong thing.
    expect((await getIntegration(woo))!.last_error).toContain("it came without WooCommerce's signature");
    expect((await getIntegration(woo))!.events_received).toBe(0);
  });

  test('test-mode payments prove the connection but are never counted', async () => {
    const body = JSON.stringify({
      id: 'evt_1',
      type: 'checkout.session.completed',
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', amount_total: 5000, currency: 'usd' } },
    });
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', 'whsec_test').update(`${t}.${body}`).digest('hex');
    const res = await post(`/api/webhooks/stripe/${stripe}`, body, { 'stripe-signature': `t=${t},v1=${sig}` });
    expect(await res.json()).toMatchObject({ ok: true, test: true });
    expect(await getIntegration(stripe)).toMatchObject({ status: 'ok', test_events: 1, events_received: 0 });
  });

  test('no secret yet: the provider is asked to retry later; unknown hooks are 404', async () => {
    expect((await post(`/api/webhooks/razorpay/${empty}`, '{}')).status).toBe(503);
    expect((await post('/api/webhooks/stripe/nope', '{}')).status).toBe(404);
    expect((await post(`/api/webhooks/stripe/${woo}`, '{}')).status).toBe(404);
  });
});

describe('proving that a connection works', () => {
  const send = ((url: string, init: RequestInit) => app.fetch(new Request(url, init))) as unknown as typeof fetch;

  test("what we sign is what each company's check accepts, and only with that secret", () => {
    const raw = '{"ranktape_self_check":true}';
    const now = Date.now();
    for (const p of PROVIDERS) {
      const headers = new Headers(p.sign(raw, 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==', now));
      expect([p.id, p.verify(headers, raw, 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==', now)]).toEqual([p.id, true]);
      expect([p.id, p.verify(headers, raw, 'whsec_b3RoZXItc2VjcmV0LXZhbHVlLWhlcmU=', now)]).toEqual([p.id, false]);
      expect([p.id, p.verify(headers, raw + ' ', 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==', now)]).toEqual([
        p.id,
        false,
      ]);
    }
  });

  test('every company: a saved secret passes through the real webhook door, and nothing is recorded', async () => {
    const site = await createSite({ domain: 'prove-it.example.com', teamId: null });
    for (const p of PROVIDERS) {
      const saved = await saveIntegration(site.id, p.id, { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' });
      expect([p.id, await proveConnection(saved, send)]).toEqual([p.id, { ok: true }]);
      const after = (await getIntegration(saved.id))!;
      expect([p.id, after.status, after.test_events, after.events_received, after.last_event_at]).toEqual([
        p.id,
        saved.status,
        0,
        0,
        saved.last_event_at,
      ]);
    }
  });

  test('no secret, an unreachable address or an error each say so in words', async () => {
    const site = await createSite({ domain: 'prove-it-2.example.com', teamId: null });
    const none = await saveIntegration(site.id, 'dodo', {});
    expect((await proveConnection(none, send)).problem).toContain("isn't saved yet");
    const dodo = await saveIntegration(site.id, 'dodo', { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' });
    const down = (async () => {
      throw new Error('connect refused');
    }) as unknown as typeof fetch;
    expect((await proveConnection(dodo, down)).problem).toContain("can't be reached");
    const broken = (async () => new Response('Bad gateway', { status: 502 })) as unknown as typeof fetch;
    expect((await proveConnection(dodo, broken)).problem).toContain('502');
  });

  test("a saved secret this server can't open says so, on the check and on the next payment", async () => {
    const site = await createSite({ domain: 'prove-it-4.example.com', teamId: null });
    const dodo = await saveIntegration(site.id, 'dodo', { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' });
    await markIntegration(dodo.id, { ok: true });
    // Sealed with an APP_SECRET this server no longer has: the seal doesn't check out.
    await db.run(
      'UPDATE integrations SET secret_enc = ? WHERE id = ?',
      `v1.${'A'.repeat(16)}.${'B'.repeat(16)}.${'C'.repeat(22)}`,
      dodo.id,
    );
    const sealed = (await getIntegration(dodo.id))!;
    expect(sealed.has_secret).toBe(true);
    expect((await proveConnection(sealed, send)).problem).toContain("can't open the saved");
    expect((await post(`/api/webhooks/dodo/${dodo.id}`, '{"type":"payment.succeeded"}')).status).toBe(503);
    const after = (await getIntegration(dodo.id))!;
    expect([after.status, after.last_error]).toEqual(['error', expect.stringContaining('Paste it again from Dodo')]);
    // Pasting it again starts over.
    expect(await saveIntegration(site.id, 'dodo', { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' })).toMatchObject({
      status: 'waiting',
      last_error: null,
    });
  });

  test("with a test secret too, a live secret this server can't open still says so, and no real sale is refused for good", async () => {
    const site = await createSite({ domain: 'prove-it-5.example.com', teamId: null });
    const live = 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==';
    const test = 'whsec_dGVzdC1zZWNyZXQtdmFsdWUtaGVyZQ==';
    const dodo = await saveIntegration(site.id, 'dodo', { secret: live, testSecret: test });
    await markIntegration(dodo.id, { ok: true });
    await db.run(
      'UPDATE integrations SET secret_enc = ? WHERE id = ?',
      `v1.${'A'.repeat(16)}.${'B'.repeat(16)}.${'C'.repeat(22)}`,
      dodo.id,
    );
    const sealed = (await getIntegration(dodo.id))!;
    // The test secret still opens, but that must not make the check pass while every real sale is turned
    // away.
    expect((await proveConnection(sealed, send)).problem).toContain("can't open the saved");
    const dodoP = PROVIDERS.find((p) => p.id === 'dodo')!;
    // A real sale, signed with the live secret we can't open: "try again later" (503), never "invalid" (401),
    // so the company keeps it and sends it again once the owner pastes the secret.
    const sale =
      '{"type":"payment.succeeded","data":{"payment_id":"pay_sealed_1","total_amount":500,"currency":"USD"}}';
    expect((await post(`/api/webhooks/dodo/${dodo.id}`, sale, dodoP.sign(sale, live, Date.now()))).status).toBe(503);
    // The company's test mode still works, and never counts, but the warning stays.
    const trial =
      '{"type":"payment.succeeded","data":{"payment_id":"pay_sealed_test","total_amount":500,"currency":"USD"}}';
    expect((await post(`/api/webhooks/dodo/${dodo.id}`, trial, dodoP.sign(trial, test, Date.now()))).status).toBe(200);
    const after = (await getIntegration(dodo.id))!;
    expect([after.status, after.last_error]).toEqual(['error', expect.stringContaining('Paste it again from Dodo')]);
  });

  test("a site another copy of the server added a moment ago is not told it's gone", async () => {
    const id = 'site-from-another-copy';
    await db.run(
      'INSERT INTO sites (id, domain, name, timezone, currency, created_at, team_id, public_key, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      'another-copy.example.com',
      'Another copy',
      'UTC',
      'USD',
      Date.now(),
      null,
      'pk-from-another-copy',
      '{}',
    );
    const dodo = await saveIntegration(id, 'dodo', { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' });
    expect(await proveConnection(dodo, send)).toEqual({ ok: true });
  });

  test('a self check with the wrong signature is refused like any other event', async () => {
    const site = await createSite({ domain: 'prove-it-3.example.com', teamId: null });
    const dodo = await saveIntegration(site.id, 'dodo', { secret: 'whsec_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw==' });
    const raw = '{"ranktape_self_check":true}';
    const forged = PROVIDERS.find((p) => p.id === 'dodo')!.sign(
      raw,
      'whsec_b3RoZXItc2VjcmV0LXZhbHVlLWhlcmU=',
      Date.now(),
    );
    expect((await post(`/api/webhooks/dodo/${dodo.id}`, raw, forged)).status).toBe(401);
  });
});

describe('connecting by hand, in the dashboard', () => {
  test('API keys pasted by mistake are recognised, webhook secrets are not', () => {
    for (const key of [
      'sk_live_abc',
      'sk_test_abc',
      'rk_live_abc',
      'pk_live_abc',
      'rzp_live_abc',
      'pdl_live_apikey_abc',
      'polar_oat_abc',
      'cfsk_ma_prod_abc',
      'shpat_abc',
      'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    ])
      expect([key, looksLikeApiKey(key)]).toEqual([key, true]);
    for (const secret of [
      'whsec_c2VjcmV0',
      'a-chosen-secret-value',
      'pdl_ntfset_abc',
      'polar_whs_abc',
      'd41d8cd98f00b204e9800998ecf8427e',
    ])
      expect([secret, looksLikeApiKey(secret)]).toEqual([secret, false]);
  });

  test('a payment that arrives before the secret is turned away for a retry, and the owner is told', async () => {
    const site = await createSite({ domain: 'waiting-for-secret.example.com', teamId: null });
    const dodo = await saveIntegration(site.id, 'dodo', {});
    const res = await post(`/api/webhooks/dodo/${dodo.id}`, '{"type":"payment.succeeded"}', {
      'webhook-id': 'x',
      'webhook-timestamp': '1',
      'webhook-signature': 'v1,x',
    });
    expect(res.status).toBe(503);
    const after = (await getIntegration(dodo.id))!;
    expect(Number(after.config.lastAttemptAt)).toBeGreaterThan(0);
    expect(after.status).toBe('waiting');
    expect(after.events_received).toBe(0);
  });

  test("a payment waiting for the owner's secret is not our server failing", async () => {
    // Dodo retries for days while an owner is half-way through setup. Each "try later" is on purpose, so the
    // endpoint watch must not call the route failing or count it as our error, or one owner's unfinished
    // setup sets off an alarm.
    const site = await createSite({ domain: 'half-set-up.example.com', teamId: null });
    const dodo = await saveIntegration(site.id, 'dodo', {});
    forgetEndpoints();
    for (let i = 0; i < 12; i++) {
      const res = await post(`/api/webhooks/dodo/${dodo.id}`, '{"type":"payment.succeeded"}', {
        'webhook-id': `x${i}`,
        'webhook-timestamp': '1',
        'webhook-signature': 'v1,x',
      });
      expect(res.status).toBe(503);
    }
    const s = endpointsSummary();
    expect(s.errors5m).toBe(0);
    expect(s.failing).toEqual([]);
    expect(endpointsReport().routes.find((r) => r.route === 'POST /api/webhooks/dodo/:id')).toMatchObject({
      calls: 12,
      errors: 0,
      waiting: 12,
      failing: false,
    });
  });
});

describe('who paid, and where they came from', () => {
  test("a payment opens with the buyer's story, and the list narrows to one source", async () => {
    const { createSession, createTeam, createUser } = await import('../auth/accounts');
    const { config } = await import('../config');
    const user = await createUser({
      email: 'buyer-story@example.com',
      password: 'a long enough password',
      verified: true,
    });
    const team = await createTeam('Buyer story team', user.id);
    const site = await createSite({ domain: 'buyer-story.example', teamId: team.id });
    const cookie = `rt_s=${await createSession(user.id)}`;
    const call = (path: string, init: RequestInit = {}) =>
      app.fetch(
        new Request(`http://localhost:3300/api/sites/${site.id}${path}`, {
          ...init,
          headers: { 'content-type': 'application/json', cookie, origin: config.appOrigin, ...(init.headers ?? {}) },
        }),
      );
    const made = await call('/payments', {
      method: 'POST',
      body: JSON.stringify({
        txId: 'order-77',
        amount: 29,
        currency: 'USD',
        product: 'Pro plan',
        customerId: 'cus_Buyer77',
      }),
    });
    expect(made.status).toBe(201);

    const one = (await (await call('/payments/api/api%3Aorder-77?period=30d')).json()) as Record<string, unknown>;
    expect(one).toMatchObject({
      provider: 'api',
      tx_id: 'api:order-77',
      name: 'Pro plan',
      amount_site: 29,
      customer_payments: 1,
      customer_total: 29,
      attributed: 'none',
    });
    // Not tied to a visit: a name for the buyer (the one on the chart), but no made-up visit or visitor to
    // open, and the stored row never goes out as it is.
    expect(one.who).toBeTruthy();
    expect(one.visitor_id).toBeNull();
    expect(one.session_id).toBeNull();
    expect(one).not.toHaveProperty('touch');

    const all = (await (await call('/payments?period=30d')).json()) as { payments: Array<Record<string, unknown>> };
    expect(all.payments.map((p) => p.tx_id)).toContain('api:order-77');
    const none = (await (await call('/payments?period=30d&source=Google')).json()) as { payments: unknown[] };
    expect(none.payments).toEqual([]);
    const unlinked = (await (await call('/payments?period=30d&source=Unattributed')).json()) as {
      payments: Array<Record<string, unknown>>;
    };
    expect(unlinked.payments.map((p) => p.tx_id)).toEqual(['api:order-77']);
    // A dashboard row by any visit detail: "Unknown" country holds the payment with no visit, Switzerland
    // none.
    const noPlace = (await (await call('/payments?period=30d&country=')).json()) as {
      payments: Array<Record<string, unknown>>;
    };
    expect(noPlace.payments.map((p) => p.tx_id)).toEqual(['api:order-77']);
    const swiss = (await (await call('/payments?period=30d&country=CH')).json()) as { payments: unknown[] };
    expect(swiss.payments).toEqual([]);

    expect((await call('/payments/api/nothing-here?period=30d')).status).toBe(404);
  });

  test('a share link never opens one payment', async () => {
    const site = await createSite({ domain: 'shared-pay.example' });
    await updateSite(site.id, { settings: { ...site.settings, public: true, share: { live: true, money: true } } });
    const res = await app.fetch(new Request(`http://localhost:3300/api/sites/${site.id}/payments/stripe/pi_123`));
    expect([401, 403]).toContain(res.status);
  });
});
