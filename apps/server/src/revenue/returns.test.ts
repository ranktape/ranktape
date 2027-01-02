import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-returns-'));

const { createSite, db } = await import('../db/app');
const { checkoutIdIn, notePaymentReturn, paymentIds, recordPayment, returnIdsIn } = await import('./attribution');
const { providerById } = await import('./providers');

const touch = {
  visitor_id: 'visitor1',
  session_id: 'session1',
  channel: 'organic_social',
  source: 'Reddit',
  referrer_host: 'www.reddit.com',
  entry_path: '/windows',
};
const sale = (id: string, customer: string) => ({
  kind: 'payment' as const,
  txId: `pay:${id}`,
  amount: 10,
  currency: 'USD',
  at: Date.now(),
  customerId: customer,
});

let site: Awaited<ReturnType<typeof createSite>>;
beforeAll(async () => {
  site = await createSite({ domain: 'returns-test.com', timezone: 'UTC' });
});

describe('finding the payment in a page address', () => {
  test("each payment company's return page", () => {
    expect(returnIdsIn(new URL('https://a.com/thanks?payment_id=pay_123&status=succeeded'))).toEqual(['pay_123']);
    expect(returnIdsIn(new URL('https://a.com/thanks?_ptxn=txn_01abc'))).toEqual(['txn_01abc']);
    expect(returnIdsIn(new URL('https://a.com/ok?session_id=cs_test_a1B2'))).toEqual(['cs_test_a1B2']);
    expect(returnIdsIn(new URL('https://a.com/ok?razorpay_payment_id=pay_Abc1&razorpay_order_id=order_Xy12'))).toEqual([
      'pay_Abc1',
      'order_Xy12',
    ]);
  });
  test('ordinary pages cost nothing and match nothing', () => {
    expect(returnIdsIn(new URL('https://a.com/pricing'))).toEqual([]);
    expect(returnIdsIn(new URL('https://a.com/pricing?utm_source=reddit&ref=x'))).toEqual([]);
  });
  test('strange values are ignored', () => {
    expect(returnIdsIn(new URL('https://a.com/t?payment_id=%3Cscript%3E'))).toEqual([]);
    expect(returnIdsIn(new URL('https://a.com/t?payment_id=1'))).toEqual([]);
  });
  test('a sale is known by its own id, its subscription and its checkout', () => {
    expect(paymentIds({ txId: 'pay:pay_123', subscriptionId: 'sub_9', returnIds: ['cs_1234'] })).toEqual([
      'pay_123',
      'sub_9',
      'cs_1234',
    ]);
    expect(paymentIds({ txId: 'pi_12345' })).toEqual(['pi_12345']);
  });
});

describe('matching a sale with no change to the checkout', () => {
  test("the buyer leaves for Stripe and never comes back: the checkout's own number ties the sale", async () => {
    // What the tag sent as they left, and what Stripe says when the money arrives. Nothing in the checkout
    // names a visit.
    await notePaymentReturn(site, checkoutIdIn('cs_live_a1B2c3D4'), { ...touch, source: 'Hacker News' });
    const [ev] = providerById('stripe')!.parse(
      {
        type: 'checkout.session.completed',
        created: 1,
        data: {
          object: {
            id: 'cs_live_a1B2c3D4',
            mode: 'payment',
            payment_status: 'paid',
            payment_intent: 'pi_9',
            amount_total: 2900,
            currency: 'usd',
            customer: 'cus_nine',
            customer_details: { email: 'b@c.de' },
          },
        },
      },
      new Headers(),
      Date.now(),
    );
    const r = await recordPayment(site, 'stripe', { ...ev!, at: Date.now() });
    expect(r).toMatchObject({ status: 'recorded', attributed: 'return', source: 'Hacker News' });
  });
  test('the same with Dodo, whose sale names the checkout it came from', async () => {
    await notePaymentReturn(site, checkoutIdIn('cks_77ab'), { ...touch, source: 'ChatGPT' });
    const [ev] = providerById('dodo')!.parse(
      {
        type: 'payment.succeeded',
        timestamp: new Date().toISOString(),
        data: {
          payment_id: 'pay_dd1',
          checkout_session_id: 'cks_77ab',
          total_amount: 900,
          currency: 'USD',
          customer: { customer_id: 'cus_dd', email: 'd@d.de' },
        },
      },
      new Headers(),
      Date.now(),
    );
    expect(await recordPayment(site, 'dodo', ev!)).toMatchObject({ attributed: 'return', source: 'ChatGPT' });
  });
  test('only a checkout number is ever kept from what the tag sends', () => {
    expect(checkoutIdIn('cs_test_a1')).toEqual(['cs_test_a1']);
    for (const bad of [
      undefined,
      5,
      '',
      'someone@example.com',
      'cs_live_a1#fid',
      'pay_123',
      `cs_live_${'a'.repeat(200)}`,
    ])
      expect(checkoutIdIn(bad)).toEqual([]);
  });
  test('return page first, then the payment: credited to that visit', async () => {
    await notePaymentReturn(site, ['pay_first'], touch);
    const r = await recordPayment(site, 'dodo', sale('pay_first', 'cus_a'));
    expect(r.attributed).toBe('return');
    expect(r.source).toBe('Reddit');
    expect(
      await db.get("SELECT 1 FROM payment_unmatched WHERE site_id = ? AND tx_id = 'pay:pay_first'", site.id),
    ).toBeFalsy();
  });
  test('the payment first: it waits for its return page', async () => {
    const r = await recordPayment(site, 'dodo', sale('pay_later', 'cus_b'));
    expect(r.attributed).toBe('none');
    const row = await db.get<{ ids: string }>(
      "SELECT ids FROM payment_unmatched WHERE site_id = ? AND tx_id = 'pay:pay_later'",
      site.id,
    );
    expect(row?.ids).toBe('|pay_later|');
  });
  test("another site's return page never matches", async () => {
    const other = await createSite({ domain: 'returns-other.com', timezone: 'UTC' });
    await notePaymentReturn(other, ['pay_shared'], touch);
    expect((await recordPayment(site, 'dodo', sale('pay_shared', 'cus_c'))).attributed).toBe('none');
  });
  test('the same return page twice changes nothing', async () => {
    await notePaymentReturn(site, ['pay_twice'], touch);
    await notePaymentReturn(site, ['pay_twice'], { ...touch, source: 'Later' });
    expect((await recordPayment(site, 'dodo', sale('pay_twice', 'cus_d'))).source).toBe('Reddit');
  });
});
