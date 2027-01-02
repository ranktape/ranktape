import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PaymentEvent } from './providers';

// The currency module opens the app database: use a throwaway one.
process.env.DATA_DIR ??= mkdtempSync(join(tmpdir(), 'rt-test-'));
const { isTestEvent, providerById } = await import('./providers');

const NOW = Date.UTC(2026, 10, 2, 10, 0, 0);
const T = Math.floor(NOW / 1000);
const hmac = (key: string | Buffer, data: string, enc: 'hex' | 'base64') =>
  createHmac('sha256', key).update(data).digest(enc);
const headers = (h: Record<string, string>) => new Headers(h);
const p = (id: string) => providerById(id)!;
const parse = (id: string, body: unknown, h: Record<string, string> = {}): PaymentEvent[] =>
  p(id).parse(body, headers(h), NOW);

describe('webhook signatures', () => {
  const raw = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

  test('Stripe: valid, tampered, stale, rotated secrets', () => {
    const secret = 'whsec_test';
    const ok = `t=${T},v1=${hmac(secret, `${T}.${raw}`, 'hex')}`;
    expect(p('stripe').verify(headers({ 'stripe-signature': ok }), raw, secret, NOW)).toBe(true);
    expect(p('stripe').verify(headers({ 'stripe-signature': ok }), raw + ' ', secret, NOW)).toBe(false);
    expect(p('stripe').verify(headers({ 'stripe-signature': ok }), raw, secret, NOW + 10 * 60_000)).toBe(false);
    // During a secret roll Stripe signs with both the old and the new secret.
    const rolled = `t=${T},v1=${'0'.repeat(64)},v1=${hmac(secret, `${T}.${raw}`, 'hex')}`;
    expect(p('stripe').verify(headers({ 'stripe-signature': rolled }), raw, secret, NOW)).toBe(true);
    expect(p('stripe').verify(headers({}), raw, secret, NOW)).toBe(false);
  });

  test('Paddle', () => {
    const secret = 'pdl_ntfset_test';
    const sig = `ts=${T};h1=${hmac(secret, `${T}:${raw}`, 'hex')}`;
    expect(p('paddle').verify(headers({ 'paddle-signature': sig }), raw, secret, NOW)).toBe(true);
    expect(p('paddle').verify(headers({ 'paddle-signature': sig }), raw, 'other', NOW)).toBe(false);
  });

  test('Standard Webhooks: Dodo (whsec_ base64 key) and Polar (plain key)', () => {
    const key = Buffer.from('dodo-secret-bytes-0123456789');
    const dodoSecret = 'whsec_' + key.toString('base64');
    const sign = (k: string | Buffer, ts = T) =>
      headers({
        'webhook-id': 'msg_1',
        'webhook-timestamp': String(ts),
        'webhook-signature': `v1,${hmac(k, `msg_1.${ts}.${raw}`, 'base64')}`,
      });
    expect(p('dodo').verify(sign(key), raw, dodoSecret, NOW)).toBe(true);
    expect(p('polar').verify(sign('polar-secret'), raw, 'polar-secret', NOW)).toBe(true);
    expect(p('polar').verify(sign('polar-secret', T - 3600), raw, 'polar-secret', NOW)).toBe(false);
    expect(p('dodo').verify(sign('wrong'), raw, dodoSecret, NOW)).toBe(false);
  });

  test('Razorpay and Lemon Squeezy (hex), Shopify and WooCommerce (base64)', () => {
    expect(p('razorpay').verify(headers({ 'x-razorpay-signature': hmac('s', raw, 'hex') }), raw, 's', NOW)).toBe(true);
    expect(
      p('lemonsqueezy').verify(headers({ 'x-signature': hmac('s', raw, 'hex').toUpperCase() }), raw, 's', NOW),
    ).toBe(true);
    expect(p('shopify').verify(headers({ 'x-shopify-hmac-sha256': hmac('s', raw, 'base64') }), raw, 's', NOW)).toBe(
      true,
    );
    expect(
      p('woocommerce').verify(headers({ 'x-wc-webhook-signature': hmac('s', raw, 'base64') }), raw, 's', NOW),
    ).toBe(true);
    expect(p('shopify').verify(headers({ 'x-shopify-hmac-sha256': hmac('s', raw, 'base64') }), raw, 'x', NOW)).toBe(
      false,
    );
  });

  test('Cashfree: millisecond or second timestamps, stale rejected', () => {
    for (const ts of [String(NOW), String(T)]) {
      expect(
        p('cashfree').verify(
          headers({ 'x-webhook-signature': hmac('s', ts + raw, 'base64'), 'x-webhook-timestamp': ts }),
          raw,
          's',
          NOW,
        ),
      ).toBe(true);
    }
    const old = String(NOW - 3600_000);
    expect(
      p('cashfree').verify(
        headers({ 'x-webhook-signature': hmac('s', old + raw, 'base64'), 'x-webhook-timestamp': old }),
        raw,
        's',
        NOW,
      ),
    ).toBe(false);
  });
});

describe('Stripe events', () => {
  const ev = (type: string, object: Record<string, unknown>) => ({
    type,
    created: T,
    livemode: true,
    data: { object },
  });

  test('one-time Checkout payment: major units, ref from client_reference_id', () => {
    const [e] = parse(
      'stripe',
      ev('checkout.session.completed', {
        id: 'cs_1',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 2900,
        currency: 'usd',
        client_reference_id: 'v_abc123',
        payment_intent: 'pi_1',
        customer: 'cus_1',
      }),
    );
    expect(e).toMatchObject({
      kind: 'payment',
      txId: 'pi_1',
      amount: 29,
      currency: 'USD',
      ref: 'v_abc123',
      customerId: 'cus_1',
      at: NOW,
    });
  });

  test('zero-decimal currencies are not divided by 100', () => {
    const [e] = parse(
      'stripe',
      ev('checkout.session.completed', {
        id: 'cs_2',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 2900,
        currency: 'jpy',
        payment_intent: 'pi_2',
      }),
    );
    expect(e!.amount).toBe(2900);
  });

  test('subscription Checkout only links the customer; the invoice carries the money', () => {
    const [link] = parse(
      'stripe',
      ev('checkout.session.completed', {
        id: 'cs_3',
        mode: 'subscription',
        customer: 'cus_3',
        subscription: 'sub_3',
        client_reference_id: 'v_x1y2z3w4',
      }),
    );
    expect(link).toMatchObject({ kind: 'link', amount: 0, subscriptionId: 'sub_3', ref: 'v_x1y2z3w4' });
    const [first] = parse(
      'stripe',
      ev('invoice.paid', {
        id: 'in_1',
        amount_paid: 4900,
        currency: 'usd',
        customer: 'cus_3',
        billing_reason: 'subscription_create',
        parent: { subscription_details: { subscription: 'sub_3', metadata: {} } },
      }),
    );
    expect(first).toMatchObject({ kind: 'payment', txId: 'in:in_1', amount: 49, subscriptionId: 'sub_3' });
    const [renewal] = parse(
      'stripe',
      ev('invoice.paid', {
        id: 'in_2',
        amount_paid: 4900,
        currency: 'usd',
        customer: 'cus_3',
        billing_reason: 'subscription_cycle',
        parent: { subscription_details: { subscription: 'sub_3' } },
      }),
    );
    expect(renewal!.kind).toBe('renewal');
  });

  test('unpaid sessions and Checkout payment intents without our ref are ignored (no double counting)', () => {
    expect(
      parse(
        'stripe',
        ev('checkout.session.completed', { id: 'cs_4', mode: 'payment', payment_status: 'unpaid', amount_total: 100 }),
      ),
    ).toEqual([]);
    expect(
      parse('stripe', ev('payment_intent.succeeded', { id: 'pi_5', amount_received: 100, currency: 'usd' })),
    ).toEqual([]);
    expect(
      parse(
        'stripe',
        ev('payment_intent.succeeded', {
          id: 'pi_6',
          amount_received: 1500,
          currency: 'usd',
          metadata: { rt_ref: 'p_page1' },
        }),
      )[0],
    ).toMatchObject({ txId: 'pi_6', amount: 15 });
  });

  test('refunds point at the original payment; the fallback is a running total', () => {
    const listed = parse(
      'stripe',
      ev('charge.refunded', {
        id: 'ch_1',
        payment_intent: 'pi_1',
        currency: 'usd',
        amount_refunded: 1000,
        refunds: { data: [{ id: 're_1', amount: 1000, created: T }] },
      }),
    );
    expect(listed).toEqual([
      {
        kind: 'refund',
        txId: 're:re_1',
        amount: 10,
        currency: 'USD',
        at: NOW,
        customerId: undefined,
        ref: undefined,
        originalTxIds: ['pi_1'],
      },
    ]);
    const [running] = parse(
      'stripe',
      ev('charge.refunded', { id: 'ch_2', payment_intent: 'pi_2', currency: 'usd', amount_refunded: 1500 }),
    );
    expect(running).toMatchObject({ kind: 'refund', amount: 15, cumulative: true, originalTxIds: ['pi_2', 'ch:ch_2'] });
  });
});

describe('other providers', () => {
  test('Razorpay: one-time, subscription renewals, refunds', () => {
    const pay = (extra: object) => ({
      id: 'pay_1',
      amount: 49900,
      currency: 'INR',
      notes: { rt_ref: 'v_ref12345' },
      ...extra,
    });
    expect(
      parse('razorpay', { event: 'payment.captured', created_at: T, payload: { payment: { entity: pay({}) } } })[0],
    ).toMatchObject({ kind: 'payment', txId: 'pay:pay_1', amount: 499, currency: 'INR', ref: 'v_ref12345' });
    // Subscription payments arrive as payment.captured too, but are counted once via subscription.charged.
    expect(
      parse('razorpay', { event: 'payment.captured', payload: { payment: { entity: pay({ invoice_id: 'inv_1' }) } } }),
    ).toEqual([]);
    const sub = parse('razorpay', {
      event: 'subscription.charged',
      payload: {
        payment: { entity: pay({}) },
        subscription: { entity: { id: 'sub_1', paid_count: 3, customer_id: 'cust_1' } },
      },
    });
    expect(sub[0]).toMatchObject({ kind: 'renewal', subscriptionId: 'sub_1', customerId: 'cust_1' });
    const refund = parse('razorpay', {
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_1', amount: 10000, currency: 'INR', payment_id: 'pay_1' } } },
    });
    expect(refund[0]).toMatchObject({ kind: 'refund', amount: 100, originalTxIds: ['pay:pay_1'] });
  });

  test('the visit is read under the name our docs give today, ranktape_ref', () => {
    const at = { created_at: '2026-11-02T10:00:00Z' };
    const seen = [
      parse('razorpay', {
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: 'pay_9', amount: 100, currency: 'INR', notes: { ranktape_ref: 'v_new' } } },
        },
      }),
      parse('lemonsqueezy', {
        meta: { event_name: 'order_created', custom_data: { ranktape_ref: 'v_new' } },
        data: { id: '9', attributes: { status: 'paid', total: 100, currency: 'USD', ...at } },
      }),
      parse('paddle', {
        event_type: 'transaction.completed',
        occurred_at: at.created_at,
        data: {
          id: 'txn_9',
          origin: 'web',
          currency_code: 'USD',
          details: { totals: { total: '100' } },
          custom_data: { ranktape_ref: 'v_new' },
        },
      }),
      parse('polar', {
        type: 'order.paid',
        data: { id: 'o9', total_amount: 100, currency: 'usd', metadata: { ranktape_ref: 'v_new' } },
      }),
    ];
    for (const events of seen) expect(events[0]?.ref).toBe('v_new');
  });

  test('Lemon Squeezy: orders, renewals, cumulative refunds, test mode', () => {
    const order = {
      meta: { event_name: 'order_created', custom_data: { rt_ref: 'v_lemon123' } },
      data: {
        id: '77',
        attributes: {
          status: 'paid',
          total: 1900,
          currency: 'USD',
          customer_id: 5,
          created_at: '2026-11-02T10:00:00Z',
        },
      },
    };
    expect(parse('lemonsqueezy', order)[0]).toMatchObject({
      kind: 'payment',
      txId: 'order:77',
      amount: 19,
      ref: 'v_lemon123',
      customerId: '5',
    });
    expect(
      parse('lemonsqueezy', {
        meta: { event_name: 'subscription_payment_success' },
        data: { id: '9', attributes: { billing_reason: 'initial', total: 1900 } },
      }),
    ).toEqual([]);
    const refunded = parse('lemonsqueezy', {
      meta: { event_name: 'order_refunded' },
      data: { id: '77', attributes: { refunded_amount: 500, currency: 'USD' } },
    });
    expect(refunded[0]).toMatchObject({ kind: 'refund', amount: 5, cumulative: true, originalTxIds: ['order:77'] });
    expect(isTestEvent('lemonsqueezy', { meta: { test_mode: true } })).toBe(true);
  });

  test('Paddle: renewals and approved refunds only', () => {
    const txn = {
      event_type: 'transaction.completed',
      occurred_at: '2026-11-02T10:00:00Z',
      data: {
        id: 'txn_1',
        origin: 'subscription_recurring',
        currency_code: 'EUR',
        details: { totals: { grand_total: '2400' } },
        custom_data: { rt_ref: 'p_pg1' },
      },
    };
    expect(parse('paddle', txn)[0]).toMatchObject({
      kind: 'renewal',
      txId: 'txn:txn_1',
      amount: 24,
      currency: 'EUR',
      ref: 'p_pg1',
    });
    const adj = (status: string) => ({
      event_type: 'adjustment.updated',
      data: {
        id: 'adj_1',
        action: 'refund',
        status,
        transaction_id: 'txn_1',
        currency_code: 'EUR',
        totals: { total: '2400' },
      },
    });
    expect(parse('paddle', adj('pending_approval'))).toEqual([]);
    expect(parse('paddle', adj('approved'))[0]).toMatchObject({
      kind: 'refund',
      amount: 24,
      originalTxIds: ['txn:txn_1'],
    });
  });

  test('Polar and Dodo', () => {
    expect(
      parse('polar', {
        type: 'order.paid',
        data: {
          id: 'o1',
          total_amount: 900,
          currency: 'usd',
          billing_reason: 'subscription_cycle',
          metadata: { rt_ref: 'v_polar123' },
        },
      })[0],
    ).toMatchObject({ kind: 'renewal', amount: 9, ref: 'v_polar123' });
    // A checkout link the tag marked (reference_id), and the owner's own reference in the same place, which
    // isn't a visit.
    expect(
      parse('polar', {
        type: 'order.paid',
        data: { id: 'o2', total_amount: 900, currency: 'usd', metadata: { reference_id: 'p_Ab12Cd34Ef56' } },
      })[0],
    ).toMatchObject({ ref: 'p_Ab12Cd34Ef56' });
    expect(
      parse('polar', {
        type: 'order.paid',
        data: { id: 'o3', total_amount: 900, currency: 'usd', metadata: { reference_id: 'order-77' } },
      })[0]!.ref,
    ).toBeUndefined();
    expect(
      parse('polar', { type: 'order.refunded', data: { id: 'o1', refunded_amount: 900, currency: 'usd' } })[0],
    ).toMatchObject({ kind: 'refund', cumulative: true, originalTxIds: ['order:o1'] });
    expect(
      parse('dodo', {
        type: 'payment.succeeded',
        data: {
          payment_id: 'p1',
          total_amount: 9900,
          currency: 'INR',
          customer: { customer_id: 'c1', email: 'a@b.co' },
        },
      })[0],
    ).toMatchObject({ kind: 'payment', txId: 'pay:p1', amount: 99, currency: 'INR', customerId: 'c1' });
    expect(
      parse('dodo', {
        type: 'refund.succeeded',
        data: { refund_id: 'r1', payment_id: 'p1', amount: 9900, currency: 'INR' },
      })[0],
    ).toMatchObject({ kind: 'refund', amount: 99, originalTxIds: ['pay:p1'] });
  });

  test('Cashfree amounts are already in major units', () => {
    const ok = parse('cashfree', {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        payment: { payment_status: 'SUCCESS', cf_payment_id: 123, payment_amount: 499.5, payment_currency: 'INR' },
        order: { order_tags: { rt_ref: 'v_cash1234' } },
      },
    });
    expect(ok[0]).toMatchObject({ txId: 'pay:123', amount: 499.5, ref: 'v_cash1234' });
    expect(
      parse('cashfree', { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { payment: { payment_status: 'FAILED' } } }),
    ).toEqual([]);
  });

  test('Shopify: landing page for attribution; only successful refunds', () => {
    const order = {
      id: 1001,
      total_price: '59.90',
      currency: 'usd',
      landing_site: '/?utm_source=reddit',
      referring_site: 'https://www.reddit.com/',
      test: false,
    };
    expect(parse('shopify', order, { 'x-shopify-topic': 'orders/paid' })[0]).toMatchObject({
      txId: 'order:1001',
      amount: 59.9,
      landingUrl: '/?utm_source=reddit',
    });
    const refunds = parse(
      'shopify',
      {
        order_id: 1001,
        transactions: [
          { id: 1, kind: 'refund', status: 'success', amount: '10.00' },
          { id: 2, kind: 'refund', status: 'failure', amount: '5.00' },
        ],
      },
      { 'x-shopify-topic': 'refunds/create' },
    );
    expect(refunds.map((r) => r.amount)).toEqual([10]);
    expect(refunds[0]!.originalTxIds).toEqual(['order:1001']);
    expect(isTestEvent('shopify', { test: true })).toBe(true);
  });

  test('WooCommerce: paid orders with rt_ref, refunds as positive amounts', () => {
    const order = {
      id: 55,
      status: 'processing',
      total: '30.00',
      currency: 'INR',
      meta_data: [{ key: '_rt_ref', value: 'v_woo12345' }],
      date_paid_gmt: '2026-11-02T09:00:00',
      refunds: [{ id: 9, total: '-12.50' }],
    };
    const out = parse('woocommerce', order);
    expect(out[0]).toMatchObject({
      kind: 'payment',
      txId: 'order:55',
      amount: 30,
      ref: 'v_woo12345',
      at: Date.UTC(2026, 10, 2, 9, 0, 0),
    });
    expect(out[1]).toMatchObject({ kind: 'refund', amount: 12.5, originalTxIds: ['order:55'] });
    expect(parse('woocommerce', { ...order, status: 'pending', refunds: [] })).toEqual([]);
  });

  test('Stripe test mode never counts', () => {
    expect(isTestEvent('stripe', { livemode: false })).toBe(true);
    expect(isTestEvent('stripe', { livemode: true })).toBe(false);
  });
});
