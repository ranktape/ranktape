import { beforeAll, describe, expect, test } from 'bun:test';
import { createSite, type Site } from '../db/app';
import { db } from '../db/sql';
import { whoStays } from './stay';

const NOW = Date.UTC(2026, 11, 21);
const DAY = 86_400_000;
let site: Site;

/** One paying customer, the way revenue/attribution.ts keeps them. */
async function customer(
  id: string,
  first: Record<string, string>,
  daysAgo: number,
  payments: number,
  total: number,
  refunds = 0,
) {
  await db.run(
    `INSERT INTO customers (site_id, provider, customer_id, email_hash, visitor_id, first_attrs, first_paid_at, last_paid_at, total, refunds, payments, subscription_id)
     VALUES (?, 'stripe', ?, NULL, NULL, ?, ?, ?, ?, ?, ?, NULL)`,
    site.id,
    id,
    JSON.stringify(first),
    NOW - daysAgo * DAY,
    NOW - daysAgo * DAY,
    total,
    refunds,
    payments,
  );
}

const CHATGPT = { channel: 'ai', source: 'chatgpt.com', ai_engine: 'ChatGPT', entry_path: '/' };
const GOOGLE = { channel: 'organic_search', source: 'Google', ai_engine: '', entry_path: '/pricing' };

beforeAll(async () => {
  site = await createSite({ domain: 'stays.example.com' });
  await customer('renewed', CHATGPT, 60, 3, 60);
  await customer('once', CHATGPT, 50, 1, 20);
  await customer('new', CHATGPT, 5, 1, 20);
  await customer('refunded', GOOGLE, 40, 2, 40, 40);
  await customer('kept', GOOGLE, 100, 2, 40);
  await customer('nothing', GOOGLE, 100, 0, 0);
});

describe('who stays', () => {
  test('each place: customers, the ones old enough to judge, who stayed, who took their money back', async () => {
    const w = await whoStays(site, NOW);
    expect(w.stay_days).toBe(35);
    expect(w.sources).toEqual([
      {
        source: 'ChatGPT',
        channel: 'ai',
        ai_engine: 'ChatGPT',
        customers: 3,
        judged: 2,
        stayed: 1,
        refunded: 0,
        revenue: 100,
      },
      {
        source: 'Google',
        channel: 'organic_search',
        ai_engine: '',
        customers: 2,
        judged: 2,
        stayed: 1,
        refunded: 1,
        revenue: 40,
      },
    ]);
  });

  test('a customer from a search is kept under the page they landed on, so each search can inherit it', async () => {
    const w = await whoStays(site, NOW);
    expect(w.search_paths).toEqual({ '/pricing': { customers: 2, judged: 2, stayed: 1, refunded: 1, revenue: 40 } });
  });

  test('a customer is judged only once their first payment is 35 days old', async () => {
    // 36 days later, the new ChatGPT customer can be judged too.
    const later = await whoStays(site, NOW + 36 * DAY);
    expect(later.sources.find((s) => s.source === 'ChatGPT')!.judged).toBe(3);
  });
});
