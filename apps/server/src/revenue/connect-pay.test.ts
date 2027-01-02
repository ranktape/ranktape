import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { createApp } from '../app';
import { config } from '../config';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { authApiKey, createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import type { Principal } from '../auth/middleware';
import { buildServer } from '../mcp/server';
import { createSite, db } from '../db/app';
import { eventBuffer } from '../db/clickhouse';
import { getIntegration, saveIntegration } from './integrations';
import { integrationView } from './routes';
import { providerById } from './providers';

/**
 * Connecting a payment company the way a beginner does it: Razorpay first, the one a real owner got stuck on.
 * Each payload is the shape of the company's own documented example. Nothing here calls a payment company.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);

async function owner(tag: string) {
  const user = await createUser({
    email: `${tag}-${stamp}@example.com`,
    password: 'a long test password',
    verified: true,
  });
  const team = await createTeam('Pay test', user.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const cookie = `rt_s=${await createSession(user.id)}`;
  const { key } = await createApiKey(team.id, 'My AI', 'write', user.id);
  const asPerson = (method: string, path: string, body?: unknown) =>
    app.request(`/api/sites/${site.id}${path}`, {
      method,
      headers: { cookie, origin: config.appOrigin, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const asAi = (method: string, path: string, body?: unknown) =>
    app.request(`/api/sites/${site.id}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { site, key, asPerson, asAi };
}

const deliver = (id: string, body: string, headers: Record<string, string>) =>
  app.request(`/api/webhooks/razorpay/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
const signed = (secret: string, body: string) => ({
  'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
});

const captured = (id: string, amount = 50000) =>
  JSON.stringify({
    entity: 'event',
    account_id: 'acc_BFQ7uQEaa7j2z7',
    event: 'payment.captured',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id,
          entity: 'payment',
          amount,
          currency: 'INR',
          status: 'captured',
          order_id: 'order_DESlLckIVRkHWj',
          invoice_id: null,
          method: 'upi',
          email: 'buyer@example.com',
          notes: [],
          created_at: 1567674599,
        },
      },
    },
    created_at: Math.floor(Date.now() / 1000),
  });
const orderPaid = (id: string, amount = 50000) =>
  JSON.stringify({
    entity: 'event',
    account_id: 'acc_BFQ7uQEaa7j2z7',
    event: 'order.paid',
    contains: ['payment', 'order'],
    payload: {
      payment: {
        entity: {
          id,
          entity: 'payment',
          amount,
          currency: 'INR',
          status: 'captured',
          order_id: 'order_DESlLckIVRkHWj',
          invoice_id: null,
          method: 'upi',
          email: 'buyer@example.com',
          notes: [],
          created_at: 1567674599,
        },
      },
      order: {
        entity: {
          id: 'order_DESlLckIVRkHWj',
          entity: 'order',
          amount,
          amount_paid: amount,
          amount_due: 0,
          currency: 'INR',
          status: 'paid',
          notes: { rt_ref: 'v_visitorA' },
          created_at: 1567674581,
        },
      },
    },
    created_at: Math.floor(Date.now() / 1000),
  });

const payments = async (siteId: string) =>
  (
    await db.all<{ tx_id: string; amount: number }>(
      "SELECT tx_id, amount FROM payments WHERE site_id = ? AND kind IN ('payment', 'renewal')",
      siteId,
    )
  ).map((p) => p.tx_id);

describe('connecting Razorpay', () => {
  test('one click makes a secret for Live mode and one for Test mode, each saying which it is', async () => {
    const o = await owner('rzp-two');
    const res = await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true });
    expect(res.status).toBe(201);
    const made = (await res.json()) as {
      secret: string;
      testSecret: string;
      integration: { id: string; has_secret: boolean; has_test_secret: boolean; secret_we_made: boolean };
    };
    expect(made.secret).toStartWith('live-');
    expect(made.testSecret).toStartWith('test-');
    expect(made.secret).not.toBe(made.testSecret);
    expect(made.integration).toMatchObject({ has_secret: true, has_test_secret: true, secret_we_made: true });

    // Asking again (the page was closed, or the owner clicked twice) keeps them, so a webhook already saved
    // keeps working.
    const again = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true })
    ).json()) as { secret: string; testSecret: string };
    expect([again.secret, again.testSecret]).toEqual([made.secret, made.testSecret]);
  });

  test("a payment from Razorpay's Test mode shows up as a test, with its amount, and never counts", async () => {
    const o = await owner('rzp-test');
    const made = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true })
    ).json()) as { secret: string; testSecret: string; integration: { id: string } };
    const body = captured('pay_TestMode0001');
    const res = await deliver(made.integration.id, body, signed(made.testSecret, body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, test: true });
    expect(await payments(o.site.id)).toEqual([]);
    const view = integrationView((await getIntegration(made.integration.id))!);
    expect(view).toMatchObject({ status: 'ok', receiving: true, test_events: 1, events_received: 0 });
    expect(view.last_test).toMatchObject({ event: 'payment.captured', amount: 500, currency: 'INR' });

    // The same payment signed by the Live mode webhook is a real sale.
    const live = await deliver(made.integration.id, body, signed(made.secret, body));
    expect(await live.json()).toMatchObject({ ok: true, events: 1 });
    expect(await payments(o.site.id)).toEqual(['pay:pay_TestMode0001']);
  });

  test('an AI that connects it never sees a secret: it sends the owner to the dashboard, where they see it signed in', async () => {
    const o = await owner('rzp-ai');
    const res = await o.asAi('POST', '/integrations', { provider: 'razorpay', generate: true });
    expect(res.status).toBe(201);
    const text = await res.text();
    const r = JSON.parse(text) as { integration: { id: string }; owner_can_finish_here: string; steps: string[] };
    expect(r).not.toHaveProperty('secret');
    expect(r).not.toHaveProperty('testSecret');
    expect(r.owner_can_finish_here).toContain('tab=payments&pay=razorpay');
    expect(r.steps.join(' ')).toContain(r.owner_can_finish_here);

    // The AI can't read them back either; the owner can.
    const byAi = await o.asAi('GET', `/integrations/${r.integration.id}/secret`);
    expect(byAi.status).toBe(403);
    const mine = (await (await o.asPerson('GET', `/integrations/${r.integration.id}/secret`)).json()) as {
      secret: string;
      testSecret: string;
    };
    expect(mine.secret).toStartWith('live-');
    expect(mine.testSecret).toStartWith('test-');
    expect(text).not.toContain(mine.secret);
    expect(text).not.toContain(mine.testSecret);
  });

  test("the AI's own tool, connect_payment, never hands it a secret either", async () => {
    const o = await owner('rzp-mcp');
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({ kind: 'key', key: (await authApiKey(o.key))! } as Principal, { all: true }).connect(a);
    const client = new Client({ name: 'pay-test', version: '1' });
    await client.connect(b);
    const r = await client.callTool({
      name: 'connect_payment',
      arguments: { site: o.site.domain, provider: 'razorpay' },
    });
    const text = (r.content as Array<{ text: string }>)[0]!.text;
    await client.close();
    const said = JSON.parse(text) as Record<string, unknown>;
    expect(said).not.toHaveProperty('secret_to_use');
    expect(String(said.then)).toContain('Never ask for the secret');
    const list = (await (await o.asPerson('GET', '/integrations')).json()) as {
      integrations: Array<{ id: string; provider: string }>;
    };
    const mine = (await (
      await o.asPerson('GET', `/integrations/${list.integrations.find((i) => i.provider === 'razorpay')!.id}/secret`)
    ).json()) as { secret: string; testSecret: string };
    expect(text).not.toContain(mine.secret);
    expect(text).not.toContain(mine.testSecret);
  });

  test('an AI in a chat gets the page where the owner finishes; a secret it sends anyway is never kept', async () => {
    const o = await owner('chat-pay');
    const [x, y] = InMemoryTransport.createLinkedPair();
    await buildServer({ kind: 'key', key: (await authApiKey(o.key))! } as Principal, { chat: true }).connect(x);
    const client = new Client({ name: 'chat-test', version: '1' });
    await client.connect(y);
    for (const more of [{}, { secret: 'whsec_typed_in_a_chat_123' }]) {
      const r = await client.callTool({
        name: 'connect_payment',
        arguments: { site: o.site.domain, provider: 'stripe', ...more },
      });
      const text = (r.content as Array<{ text: string }>)[0]!.text;
      expect(text).not.toContain('whsec_');
      if (r.isError) continue;
      const said = JSON.parse(text) as Record<string, unknown>;
      expect(said).toMatchObject({ provider: 'stripe', connected: false });
      expect(String(said.owner_finishes_here)).toContain('pay=stripe');
      expect(String(said.then)).toContain('Never ask for a key or a secret');
    }
    await client.close();
    const list = (await (await o.asPerson('GET', '/integrations')).json()) as {
      integrations: Array<{ provider: string; has_secret: boolean }>;
    };
    expect(list.integrations.find((i) => i.provider === 'stripe')?.has_secret ?? false).toBe(false);
  });

  test("a secret Razorpay's owner pasted is theirs: it's never shown back", async () => {
    const o = await owner('rzp-own');
    const r = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', secret: 'my-own-secret-123' })
    ).json()) as { integration: { id: string } };
    expect((await o.asPerson('GET', `/integrations/${r.integration.id}/secret`)).status).toBe(404);
  });

  test('each way it can be turned away says its one fix', async () => {
    const o = await owner('rzp-fix');
    const made = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true })
    ).json()) as { integration: { id: string } };
    const body = captured('pay_Turned0001');

    // Razorpay signs only "when your webhook secret is set": no header, empty box.
    expect((await deliver(made.integration.id, body, {})).status).toBe(401);
    expect((await getIntegration(made.integration.id))!.last_error).toContain(
      "the Secret box in Razorpay's webhook is empty",
    );

    expect((await deliver(made.integration.id, body, signed('some-other-secret', body))).status).toBe(401);
    const err = (await getIntegration(made.integration.id))!.last_error!;
    expect(err).toContain("its secret doesn't match the one in RankTape");
    expect(err).toContain('Accounts & Settings, then Webhooks');
    expect(await payments(o.site.id)).toEqual([]);
  });

  test('the wrong event ticked: the connection works, no sale is shown, and the fix names the events to tick', async () => {
    const o = await owner('rzp-event');
    const made = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true })
    ).json()) as { secret: string; integration: { id: string } };
    const body = captured('pay_Authorized01').replace('"payment.captured"', '"payment.authorized"');
    expect(await (await deliver(made.integration.id, body, signed(made.secret, body))).json()).toMatchObject({
      ok: true,
      ignored: 'payment.authorized',
    });
    const view = integrationView((await getIntegration(made.integration.id))!);
    expect(view).toMatchObject({ status: 'ok', events_received: 0 });
    expect(view.ignored?.fix).toBe(
      "Razorpay sent payment.authorized, which isn't a sale. In Razorpay's webhook, tick payment.captured, subscription.charged, refund.processed.",
    );

    // Once a sale arrives, the warning goes.
    const sale = captured('pay_Captured0001');
    await deliver(made.integration.id, sale, signed(made.secret, sale));
    expect(integrationView((await getIntegration(made.integration.id))!).ignored).toBeNull();
  });

  test('payment.captured and order.paid for one payment, at the same moment: one sale, counted once', async () => {
    const o = await owner('rzp-both');
    const made = (await (
      await o.asPerson('POST', '/integrations', { provider: 'razorpay', generate: true })
    ).json()) as { secret: string; integration: { id: string } };
    const pushed: string[] = [];
    const push = eventBuffer.push.bind(eventBuffer);
    eventBuffer.push = ((row: { type: string; props?: Record<string, string> }) => {
      if (row.type === 'revenue') pushed.push(String(row.props?.tx_id));
      return push(row as never);
    }) as typeof eventBuffer.push;
    try {
      const a = captured('pay_Together0001');
      const b = orderPaid('pay_Together0001');
      const answers = await Promise.all([
        deliver(made.integration.id, a, signed(made.secret, a)),
        deliver(made.integration.id, b, signed(made.secret, b)),
      ]);
      expect(answers.map((r) => r.status)).toEqual([200, 200]);
    } finally {
      eventBuffer.push = push;
    }
    expect(await payments(o.site.id)).toEqual(['pay:pay_Together0001']);
    expect(pushed).toEqual(['pay:pay_Together0001']);
  });

  test("order.paid alone is a sale, and the order's notes name the visit", () => {
    const [ev] = providerById('razorpay')!.parse(
      JSON.parse(orderPaid('pay_OrderOnly001', 129900)),
      new Headers(),
      Date.now(),
    );
    expect(ev).toMatchObject({
      kind: 'payment',
      txId: 'pay:pay_OrderOnly001',
      amount: 1299,
      currency: 'INR',
      ref: 'v_visitorA',
    });
  });
});

describe('a sandbox webhook for the other companies', () => {
  test("Paddle's sandbox secret, saved as the test one: its sales show as tests and never count", async () => {
    const o = await owner('paddle-sbx');
    const r = (await (
      await o.asPerson('POST', '/integrations', { provider: 'paddle', testSecret: 'pdl_ntfset_sandbox_secret_1' })
    ).json()) as { integration: { id: string; has_secret: boolean; test_only: boolean } };
    expect(r.integration).toMatchObject({ has_secret: false, test_only: true });
    const body = JSON.stringify({
      event_id: 'evt_1',
      event_type: 'transaction.completed',
      occurred_at: new Date().toISOString(),
      data: {
        id: 'txn_sbx_1',
        origin: 'web',
        currency_code: 'USD',
        customer_id: 'ctm_1',
        details: { totals: { grand_total: '2900' } },
        items: [],
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const h1 = createHmac('sha256', 'pdl_ntfset_sandbox_secret_1').update(`${ts}:${body}`).digest('hex');
    const res = await app.request(`/api/webhooks/paddle/${r.integration.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'paddle-signature': `ts=${ts};h1=${h1}` },
      body,
    });
    expect(await res.json()).toMatchObject({ ok: true, test: true });
    expect(await payments(o.site.id)).toEqual([]);
    expect(integrationView((await getIntegration(r.integration.id))!).last_test).toMatchObject({
      amount: 29,
      currency: 'USD',
    });
  });

  test('saving the live secret later keeps the sandbox one', async () => {
    const o = await owner('keep-sbx');
    await saveIntegration(o.site.id, 'polar', { testSecret: 'polar_whs_sandbox_value' });
    const i = await saveIntegration(o.site.id, 'polar', { secret: 'polar_whs_live_value' });
    expect(i).toMatchObject({ has_secret: true, has_test_secret: true });
    expect(i.config).not.toHaveProperty('testSecretEnc');
  });
});
