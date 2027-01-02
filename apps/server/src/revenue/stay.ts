import { db, type Site } from '../db/app';
import { REFUNDED_ALL, STAY_DAYS, STAYED } from '../analytics/money';

/**
 * Who stays: the customers each place brought, and how many of them paid again (STAYED in
 * analytics/money.ts). The heart of what RankTape shows: which searches and AI answers bring customers who
 * stay and pay.
 *
 * Read from the app database's `customers`, one row per paying customer with the visit that first brought
 * them. So it needs no cookie and holds across months: a renewal belongs to the customer, not to a visitor id
 * that changes daily.
 */

export interface Stay {
  customers: number;
  /** customers whose first payment is STAY_DAYS old: the only ones that can be judged */
  judged: number;
  stayed: number;
  /** took all their money back */
  refunded: number;
  /** money kept from these customers, refunds taken off */
  revenue: number;
}

export interface StaySource extends Stay {
  /** where they first came from, as the reports name it: Google, ChatGPT, X (Twitter)… */
  source: string;
  channel: string;
  ai_engine: string;
}

export interface WhoStays {
  stay_days: number;
  /** by where each customer first came from, most customers first */
  sources: StaySource[];
  /** customers who first came from a search engine, by the path of the page they landed on */
  search_paths: Record<string, Stay>;
}

const empty = (): Stay => ({ customers: 0, judged: 0, stayed: 0, refunded: 0, revenue: 0 });

function add(to: Stay, r: Stay): void {
  to.customers += r.customers;
  to.judged += r.judged;
  to.stayed += r.stayed;
  to.refunded += r.refunded;
  to.revenue = Math.round((to.revenue + r.revenue) * 100) / 100;
}

export async function whoStays(site: Site, now = Date.now()): Promise<WhoStays> {
  const old = now - STAY_DAYS * 86_400_000;
  const rows = await db.all<{
    channel: string;
    source: string;
    ai_engine: string;
    entry_path: string;
    customers: number;
    judged: number;
    stayed: number;
    refunded: number;
    revenue: number;
  }>(
    `SELECT COALESCE(first_attrs::jsonb ->> 'channel', '') AS channel, COALESCE(first_attrs::jsonb ->> 'source', '') AS source,
            COALESCE(first_attrs::jsonb ->> 'ai_engine', '') AS ai_engine, COALESCE(first_attrs::jsonb ->> 'entry_path', '') AS entry_path,
            count(*) AS customers, count(*) FILTER (WHERE first_paid_at <= ?) AS judged,
            count(*) FILTER (WHERE first_paid_at <= ? AND ${STAYED}) AS stayed, count(*) FILTER (WHERE ${REFUNDED_ALL}) AS refunded,
            round(sum(total - refunds)::numeric, 2) AS revenue
     FROM customers WHERE site_id = ? AND payments > 0
     GROUP BY 1, 2, 3, 4`,
    old,
    old,
    site.id,
  );

  const bySource = new Map<string, StaySource>();
  const paths: Record<string, Stay> = {};
  for (const raw of rows) {
    const r = {
      customers: Number(raw.customers),
      judged: Number(raw.judged),
      stayed: Number(raw.stayed),
      refunded: Number(raw.refunded),
      revenue: Number(raw.revenue),
    };
    // An AI answer is named by its engine (ChatGPT, Perplexity), the way every other report names it.
    const source = raw.ai_engine || raw.source || (raw.channel === 'direct' || !raw.channel ? 'Direct' : raw.channel);
    const key = `${source}|${raw.channel}`;
    const s = bySource.get(key) ?? { source, channel: raw.channel, ai_engine: raw.ai_engine, ...empty() };
    add(s, r);
    bySource.set(key, s);
    if (raw.channel === 'organic_search') {
      const path = raw.entry_path || '/';
      add((paths[path] ??= empty()), r);
    }
  }
  return {
    stay_days: STAY_DAYS,
    sources: [...bySource.values()].sort((a, b) => b.customers - a.customers || b.revenue - a.revenue),
    search_paths: paths,
  };
}
