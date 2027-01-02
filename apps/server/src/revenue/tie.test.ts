import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { EventRow } from '../db/clickhouse';

const { createSite, db } = await import('../db/app');
const { notePaymentReturn, recordPayment, removePayment, revenueRows } = await import('./attribution');

/**
 * A sale that came in before its return page is tied later: its row moves from "no visit" to the visit. On
 * ClickHouse 26.8 a DELETE beside another DELETE sometimes left the old row in place although it reported
 * done, so the sale showed twice (payments-check, run 51015545466). This stands in for ClickHouse with
 * exactly that: of two deletes at the same moment, the second may not take effect.
 */
function store({ loseEvery = false } = {}) {
  let pending: EventRow[] = [];
  let saved: EventRow[] = [];
  let first: (() => void) | null = null;
  let removes = 0;
  const match = (r: EventRow, site: string, provider: string, tx: string) =>
    r.site_id === site && r.type === 'revenue' && r.props.tx_id === tx && r.props.provider === provider;
  revenueRows.add = (row) => {
    pending.push(row);
  };
  revenueRows.allSaved = async () => {
    saved = saved.concat(pending);
    pending = [];
    return true;
  };
  revenueRows.remove = async (site, provider, tx) => {
    const n = ++removes;
    let lost = loseEvery;
    // The first two deletes meet: the first waits for the second (or gives up waiting), and the second is
    // lost.
    if (n === 1) await new Promise<void>((go) => ((first = go), setTimeout(go, 1000)));
    else if (n === 2) {
      lost = true;
      first?.();
    }
    await Bun.sleep(5);
    if (!lost) saved = saved.filter((r) => !match(r, site, provider, tx));
  };
  revenueRows.copies = async (site, provider, tx) => saved.filter((r) => match(r, site, provider, tx)).length;
  return {
    /** the visits a sale's money sits in, once everything is saved */
    visitsOf: (tx: string) =>
      saved
        .concat(pending)
        .filter((r) => r.type === 'revenue' && r.props.tx_id === tx)
        .map((r) => r.session_id),
  };
}

const real = { ...revenueRows };
afterEach(() => Object.assign(revenueRows, real));

const touch = (n: string) => ({
  visitor_id: `visitor_${n}`,
  session_id: `session_${n}`,
  last_ts: Date.now(),
  channel: 'organic_social',
  source: 'Reddit',
  referrer_host: 'www.reddit.com',
  entry_path: '/',
});
const sale = (id: string) => ({
  kind: 'payment' as const,
  txId: `pay:${id}`,
  amount: 10,
  currency: 'USD',
  at: Date.now(),
  customerId: `cus_${id}`,
});
const attributed = async (site: string, id: string) =>
  (
    await db.get<{ attributed: string }>(
      'SELECT attributed FROM payments WHERE site_id = ? AND tx_id = ?',
      site,
      `pay:${id}`,
    )
  )?.attributed;

let site: Awaited<ReturnType<typeof createSite>>;
beforeAll(async () => {
  site = await createSite({ domain: 'tie-test.com', timezone: 'UTC' });
});

describe('a sale tied late counts once', () => {
  test('two buyers come back at the same moment: each sale moves to its visit, and is in one place', async () => {
    const s = store();
    await recordPayment(site, 'dodo', sale('both_a'));
    await recordPayment(site, 'dodo', sale('both_b'));
    await Promise.all([
      notePaymentReturn(site, ['both_a'], touch('a')),
      notePaymentReturn(site, ['both_b'], touch('b')),
    ]);
    expect(s.visitsOf('pay:both_a')).toEqual(['session_a']);
    expect(s.visitsOf('pay:both_b')).toEqual(['session_b']);
    expect(await attributed(site.id, 'both_a')).toBe('return');
    expect(await attributed(site.id, 'both_b')).toBe('return');
  });

  test('a Stripe subscription whose buyer comes back last: the page names the checkout, the money came in under the invoice', async () => {
    const s = store();
    // Stripe says two things, in either order: which customer the checkout made, and that their first invoice
    // was paid.
    await recordPayment(site, 'stripe', {
      kind: 'link',
      txId: 'cs:cs_test_late1',
      amount: 0,
      currency: 'USD',
      at: Date.now(),
      customerId: 'cus_late1',
      subscriptionId: 'sub_late1',
    });
    await recordPayment(site, 'stripe', {
      kind: 'payment',
      txId: 'pay:in_late1',
      amount: 10,
      currency: 'USD',
      at: Date.now(),
      customerId: 'cus_late1',
      subscriptionId: 'sub_late1',
    });
    expect(await attributed(site.id, 'in_late1')).toBe('none');
    // Only then the buyer's page: https://shop.com/welcome?session_id=cs_test_late1
    await notePaymentReturn(site, ['cs_test_late1'], touch('late1'));
    expect(await attributed(site.id, 'in_late1')).toBe('return');
    expect(s.visitsOf('pay:in_late1')).toEqual(['session_late1']);
  });

  test('the same subscription, however Stripe and the buyer race: tied to the visit once', async () => {
    const s = store();
    const at = Date.now();
    const link = (n: string) =>
      recordPayment(site, 'stripe', {
        kind: 'link',
        txId: `cs:cs_test_${n}`,
        amount: 0,
        currency: 'USD',
        at,
        customerId: `cus_${n}`,
        subscriptionId: `sub_${n}`,
      });
    const money = (n: string) =>
      recordPayment(site, 'stripe', {
        kind: 'payment',
        txId: `pay:in_${n}`,
        amount: 10,
        currency: 'USD',
        at,
        customerId: `cus_${n}`,
        subscriptionId: `sub_${n}`,
      });
    const page = (n: string) => notePaymentReturn(site, [`cs_test_${n}`], touch(n));
    const orders: Record<string, Array<(n: string) => Promise<unknown>>> = {
      lpm: [link, page, money],
      lmp: [link, money, page],
      mlp: [money, link, page],
      mpl: [money, page, link],
      pml: [page, money, link],
      plm: [page, link, money],
    };
    for (const [n, steps] of Object.entries(orders)) for (const step of steps) await step(n);
    for (const n of Object.keys(orders)) {
      const row = await db.get<{ attributed: string; source: string; session_id: string }>(
        'SELECT attributed, source, session_id FROM payments WHERE site_id = ? AND tx_id = ?',
        site.id,
        `pay:in_${n}`,
      );
      expect([n, row?.attributed === 'return' || row?.attributed === 'customer', row?.source, row?.session_id]).toEqual(
        [n, true, 'Reddit', `session_${n}`],
      );
      expect([n, s.visitsOf(`pay:in_${n}`)]).toEqual([n, [`session_${n}`]]);
      // Nothing is left waiting for a page that has come.
      expect([
        n,
        (await db.get(
          'SELECT 1 FROM payment_unmatched WHERE site_id = ? AND ids LIKE ?',
          site.id,
          `%cs_test_${n}|%`,
        )) ?? null,
      ]).toEqual([n, null]);
    }
  });

  test('if the old row will not go, the sale stays where it was, counted once, and waits to be tied', async () => {
    const s = store({ loseEvery: true });
    await recordPayment(site, 'dodo', sale('stuck'));
    expect(await notePaymentReturn(site, ['stuck'], touch('stuck'))).toBe(0);
    const visits = s.visitsOf('pay:stuck');
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatch(/^pay_/);
    expect(await attributed(site.id, 'stuck')).toBe('none');
    // Still waiting, so the buyer's reload or the sweep ties it later.
    expect(
      await db.get("SELECT 1 FROM payment_unmatched WHERE site_id = ? AND tx_id = 'pay:stuck'", site.id),
    ).toBeTruthy();
  });

  test('a payment removed by hand is only marked removed once its row is gone', async () => {
    store({ loseEvery: true });
    await recordPayment(site, 'dodo', sale('remove_me'));
    await expect(removePayment(site, 'dodo', 'pay:remove_me')).rejects.toThrow(/still in the reports/);
    expect(
      (
        await db.get<{ kind: string }>(
          "SELECT kind FROM payments WHERE site_id = ? AND tx_id = 'pay:remove_me'",
          site.id,
        )
      )?.kind,
    ).toBe('payment');
  });
});
