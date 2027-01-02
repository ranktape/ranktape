import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import * as money from './money';

/**
 * The money words in money.ts are SQL. This reads them as they are written, with a tiny reader of exactly the
 * forms they use (`a = 'x'`, `a > 0`, `a - b <= 0`, joined by AND, and `sumIf(col, …)`), so a property can
 * check them against plain arithmetic for any payments fast-check can make up. A word written in any other
 * form makes the reader throw, and this test fails until the reader learns it: nothing is skipped.
 */
type Row = Record<string, string | number | Record<string, string>>;

function value(term: string, row: Row): string | number {
  const t = term.trim();
  if (/^'.*'$/.test(t)) return t.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  const prop = /^props\['([a-z_]+)'\]$/.exec(t);
  if (prop) return (row.props as Record<string, string> | undefined)?.[prop[1]!] ?? '';
  const minus = /^([a-z_]+) - ([a-z_]+)$/.exec(t);
  if (minus) return Number(row[minus[1]!]) - Number(row[minus[2]!]);
  if (/^[a-z_]+$/.test(t)) {
    if (!(t in row)) throw new Error(`no column ${t}`);
    return row[t] as string | number;
  }
  throw new Error(`the money reader does not know "${t}"`);
}

function holds(sql: string, row: Row): boolean {
  return sql.split(/\s+AND\s+/).every((clause) => {
    const m = /^(.+?)\s*(>=|<=|!=|=|>|<)\s*(.+)$/.exec(clause.trim());
    if (!m) throw new Error(`the money reader does not know "${clause}"`);
    const [a, b] = [value(m[1]!, row), value(m[3]!, row)];
    switch (m[2]) {
      case '=':
        return a === b;
      case '!=':
        return a !== b;
      case '>':
        return a > b;
      case '<':
        return a < b;
      case '>=':
        return a >= b;
      default:
        return a <= b;
    }
  });
}

function sumIf(sql: string, rows: Row[]): number {
  const m = /^sumIf\(([a-z_]+), (.+)\)$/.exec(sql);
  if (!m) throw new Error(`the money reader does not know "${sql}"`);
  return rows.filter((r) => holds(m[2]!, r)).reduce((s, r) => s + Number(r[m[1]!]), 0);
}

type Words = Record<'SALE' | 'REFUND' | 'NEW_SALE' | 'RENEWAL' | 'NET_REVENUE' | 'STAYED' | 'REFUNDED_ALL', string>;

const cents = fc.integer({ min: 1, max: 500_000 }).map((c) => c / 100);
/** What a site's rows can be: payments, renewals, full and partial refunds, and rows that are no money at all. */
const rowArb: fc.Arbitrary<Row> = fc.oneof(
  cents.map((a) => ({ type: 'revenue', revenue: a, props: { kind: 'payment' } })),
  cents.map((a) => ({ type: 'revenue', revenue: a, props: { kind: 'renewal' } })),
  cents.map((a) => ({ type: 'revenue', revenue: -a, props: { kind: 'refund' } })),
  fc.constantFrom('pageview', 'event', 'engagement').map((type) => ({ type, revenue: 0, props: {} })),
);
/** A paying customer as the app database keeps one: payments, money in, money given back (never more than in). */
const customerArb = fc
  .record({
    payments: fc.integer({ min: 1, max: 12 }),
    total: fc.integer({ min: 1, max: 100_000 }),
    back: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .map((c) => ({ payments: c.payments, total: c.total, refunds: Math.round(c.total * c.back) }));

/** Plain arithmetic, written without money.ts. (fast-check 5 may answer later, so every assert is awaited.) */
async function laws(w: Words): Promise<void> {
  await fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 30 }), (rows) => {
      const payments = rows.filter((r) => r.type === 'revenue');
      const sales = rows.filter((r) => holds(w.SALE, r));
      const refunds = rows.filter((r) => holds(w.REFUND, r));
      // Every payment is a sale or a refund, never both, and nothing else is either.
      expect(sales.length + refunds.length).toBe(payments.length);
      expect(rows.filter((r) => holds(w.SALE, r) && holds(w.REFUND, r))).toEqual([]);
      // A refund is never an order.
      expect(sales.some((r) => Number(r.revenue) < 0)).toBe(false);
      // A sale is a conversion or a renewal, never both.
      expect(rows.filter((r) => holds(w.NEW_SALE, r)).length + rows.filter((r) => holds(w.RENEWAL, r)).length).toBe(
        sales.length,
      );
      expect(
        rows.filter((r) => holds(w.RENEWAL, r)).every((r) => (r.props as Record<string, string>).kind === 'renewal'),
      ).toBe(true);
      // Revenue is what stayed: money in, less money given back.
      const kept = payments.reduce((s, r) => s + Number(r.revenue), 0);
      expect(sumIf(w.NET_REVENUE, rows)).toBeCloseTo(kept, 6);
    }),
    { numRuns: 500 },
  );
  await fc.assert(
    fc.property(customerArb, (c) => {
      // Nobody stayed and took all their money back.
      expect(holds(w.STAYED, c) && holds(w.REFUNDED_ALL, c)).toBe(false);
      expect(holds(w.REFUNDED_ALL, c)).toBe(c.refunds > 0 && c.refunds >= c.total);
      if (c.payments < 2) expect(holds(w.STAYED, c)).toBe(false);
    }),
    { numRuns: 500 },
  );
}

describe('money means one thing (fast-check)', () => {
  test('sales, refunds, renewals and revenue obey plain arithmetic for any payments', async () => {
    await laws(money);
  });

  // Every run also proves the laws can fail: the bugs money.ts exists to prevent are planted here, each must
  // be caught. A refund counted as an order; revenue without the refunds taken off; a renewal counted as a
  // conversion; a refund of everything counted as staying.
  test.each([
    ['a refund counted as a sale', { SALE: "type = 'revenue'" }],
    ['revenue that ignores refunds', { NET_REVENUE: "sumIf(revenue, type = 'revenue' AND revenue > 0)" }],
    ['a renewal counted as a conversion', { NEW_SALE: money.SALE }],
    ['a customer who took everything back counted as staying', { STAYED: 'payments >= 2' }],
  ])('a planted bug is caught: %s', async (_name, planted) => {
    await expect(laws({ ...money, ...planted })).rejects.toThrow('Property failed');
  });
});
