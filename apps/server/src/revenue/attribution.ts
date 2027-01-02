import { classifyTraffic, POSTHOG_ID, readCampaign } from '@ranktape/shared';
import { db, getSite, type Site } from '../db/app';
import { EVENTS, chTime, command, eventBuffer, eventsAreSaved, query, type EventRow } from '../db/clickhouse';
import { sha256Hex } from '../lib/crypto';
import { HttpError } from '../lib/http';
import { rowsSaved } from '../api/fresh';
import { onServerRevenue } from '../live/live';
import { emailHash, userByEmail, visitorsForUser } from '../ingest/identity';
import { FOUND_EVENTS } from '@ranktape/shared/src/found';
import { cleanUserId, userKey } from '@ranktape/shared/src/identity';
import { convert } from './fx';
import { providerById, type PaymentEvent } from './providers';
import { whoStays } from './stay';

export interface Touch {
  visitor_id: string;
  session_id: string;
  last_ts: number;
  channel: string;
  source: string;
  ai_engine: string;
  referrer_host: string;
  referrer_path: string;
  via: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  link_id: string;
  click_id: string;
  entry_path: string;
  country: string;
  region: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  user_id: string;
}

const TOUCH_COLS = `any(visitor_id) AS visitor_id, session_id, toUnixTimestamp64Milli(max(ts)) AS last_ts, any(channel) AS channel,
  any(source) AS source, any(ai_engine) AS ai_engine, any(referrer_host) AS referrer_host, any(referrer_path) AS referrer_path,
  any(utm_source) AS utm_source, any(utm_medium) AS utm_medium, any(utm_campaign) AS utm_campaign, any(utm_term) AS utm_term,
  any(utm_content) AS utm_content, any(link_id) AS link_id, any(click_id) AS click_id, any(entry_path) AS entry_path,
  any(country) AS country, any(region) AS region, any(city) AS city, any(device) AS device, any(browser) AS browser,
  any(os) AS os, max(user_id) AS user_id, any(via) AS via`;

const SKEW_MS = 10 * 60_000;

/** The last visit that started before the payment, for one or more visitor ids (90-day lookback). */
async function lastVisit(site: Site, visitorIds: string[], at: number): Promise<Touch | null> {
  if (!visitorIds.length) return null;
  const rows = await query<Touch>(
    `SELECT ${TOUCH_COLS} FROM ${EVENTS}
     WHERE site_id = {site:String} AND visitor_id IN {vids:Array(String)} AND type != 'revenue'
       AND ts > {at:DateTime64(3, 'UTC')} - INTERVAL 90 DAY AND ts <= {at:DateTime64(3, 'UTC')} + INTERVAL 1 HOUR
     GROUP BY session_id
     HAVING toUnixTimestamp64Milli(min(ts)) <= {atms:Int64}
     ORDER BY last_ts DESC LIMIT 1`,
    { site: site.id, vids: visitorIds, at: chTime(at), atms: at + SKEW_MS },
  );
  return rows[0] ?? null;
}

/**
 * The visit a PostHog event belongs to (connect/posthog.ts): our tag keeps PostHog's own browser id on page
 * views ("ph" in props, only for sites that connected PostHog), so the last visit of the browser that carried
 * it.
 */
export async function visitForPosthog(site: Site, phIds: string[], at: number): Promise<Touch | null> {
  const ids = phIds.filter((id) => POSTHOG_ID.test(id)).slice(0, 4);
  if (!ids.length) return null;
  const rows = await query<{ visitor_id: string }>(
    `SELECT DISTINCT visitor_id FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'pageview' AND props['ph'] IN {ids:Array(String)}
       AND ts > {at:DateTime64(3, 'UTC')} - INTERVAL 90 DAY AND ts <= {at:DateTime64(3, 'UTC')} + INTERVAL 1 HOUR
     LIMIT 5`,
    { site: site.id, ids, at: chTime(at) },
  );
  return lastVisit(
    site,
    rows.map((r) => r.visitor_id),
    at,
  );
}

/** Resolve an rt ref (from ranktape.ref()) to the visit it came from. */
async function resolveRef(site: Site, ref: string, at: number): Promise<Touch | null> {
  const r = ref.trim().slice(0, 80);
  if (!/^[A-Za-z0-9_:.-]+$/.test(r)) return null;
  if (r.startsWith('p_')) {
    // Cookieless mode: the pageview id identifies the visit without any cookie.
    const rows = await query<Touch>(
      `SELECT ${TOUCH_COLS} FROM ${EVENTS}
       WHERE site_id = {site:String} AND type != 'revenue' AND ts > {at:DateTime64(3, 'UTC')} - INTERVAL 8 DAY AND session_id IN (
         SELECT session_id FROM ${EVENTS} WHERE site_id = {site:String} AND pageview_id = {pid:String}
           AND ts > {at:DateTime64(3, 'UTC')} - INTERVAL 7 DAY LIMIT 1)
       GROUP BY session_id LIMIT 1`,
      { site: site.id, pid: r.slice(2), at: chTime(at) },
    );
    return rows[0] ?? null;
  }
  if (r.startsWith('s_')) {
    const rows = await query<Touch>(
      `SELECT ${TOUCH_COLS} FROM ${EVENTS} WHERE site_id = {site:String} AND session_id = {sid:String} AND type != 'revenue'
         AND ts > {at:DateTime64(3, 'UTC')} - INTERVAL 30 DAY GROUP BY session_id LIMIT 1`,
      { site: site.id, sid: r.slice(2), at: chTime(at) },
    );
    return rows[0] ?? null;
  }
  // The app's own user id: kept only as its fingerprint, the same one the visitor's browser made at sign-in.
  if (r.startsWith('u_')) {
    const id = cleanUserId(r.slice(2));
    return id ? lastVisit(site, await visitorsForUser(site.id, await userKey(id)), at) : null;
  }
  if (r.startsWith('v_')) return lastVisit(site, ['a_' + r.slice(2)], at);
  if (r.startsWith('a_')) return lastVisit(site, [r], at);
  // A bare id: an attribution-mode visitor id without its prefix, or a raw visitor id.
  if (r.length >= 8) return lastVisit(site, ['a_' + r, r], at);
  return null;
}

function touchFromLanding(site: Site, landing: string, referrer?: string): Partial<Touch> | null {
  try {
    const url = new URL(landing, `https://${site.domain}`);
    const camp = readCampaign(url);
    const t = classifyTraffic({
      referrer: referrer || null,
      pageHost: url.hostname,
      utm: camp.utm,
      click: camp.click,
      affiliate: camp.affiliate,
    });
    return {
      channel: t.channel === 'internal' ? 'direct' : t.channel,
      source: t.source || 'Direct',
      ai_engine: t.aiEngine,
      referrer_host: t.referrerHost,
      via: t.via,
      utm_source: camp.utm.source ?? '',
      utm_medium: camp.utm.medium ?? '',
      utm_campaign: camp.utm.campaign ?? '',
      utm_term: camp.utm.term ?? '',
      utm_content: camp.utm.content ?? '',
      entry_path: url.pathname,
    };
  } catch {
    return null;
  }
}

interface CustomerRow {
  visitor_id: string | null;
  first_attrs: string;
  payments: number;
  subscription_id: string | null;
}

type Attribution = 'ref' | 'customer' | 'return' | 'email' | 'landing' | 'timing' | 'none';

export interface RecordResult {
  status: 'recorded' | 'duplicate' | 'linked';
  attributed?: Attribution;
  channel?: string;
  source?: string;
  reattributed?: number;
}

/** Providers without customer ids (guest checkouts) still get repeat-customer tracking via the email. */
function customerKey(ev: PaymentEvent): string | null {
  if (ev.customerId) return ev.customerId;
  if (ev.email) return 'email:' + emailHash(ev.email).slice(0, 32);
  return null;
}

async function getCustomer(site: Site, provider: string, key: string | null): Promise<CustomerRow | null> {
  if (!key) return null;
  return await db.get<CustomerRow>(
    'SELECT visitor_id, first_attrs, payments, subscription_id FROM customers WHERE site_id = ? AND provider = ? AND customer_id = ?',
    site.id,
    provider,
    key,
  );
}

async function attribute(
  site: Site,
  ev: PaymentEvent,
  customer: CustomerRow | null,
): Promise<{ touch: Partial<Touch> | null; attributed: Attribution }> {
  if (ev.ref) {
    const t = await resolveRef(site, ev.ref, ev.at);
    if (t) return { touch: t, attributed: 'ref' };
  }
  if (customer && customer.first_attrs !== '{}')
    return { touch: JSON.parse(customer.first_attrs) as Partial<Touch>, attributed: 'customer' };
  const back = await returnPageFor(site.id, paymentIds(ev));
  if (back) return { touch: back, attributed: 'return' };
  if (ev.email) {
    const uid = await userByEmail(site.id, ev.email);
    if (uid) {
      const t = await lastVisit(site, await visitorsForUser(site.id, uid), ev.at);
      if (t) return { touch: t, attributed: 'email' };
    }
  }
  if (ev.landingUrl) {
    const t = touchFromLanding(site, ev.landingUrl, ev.referrer);
    if (t) return { touch: t, attributed: 'landing' };
  }
  return { touch: null, attributed: 'none' };
}

interface PaymentFacts {
  txId: string;
  kind: 'payment' | 'renewal' | 'refund';
  name: string;
  amount: number;
  currency: string;
  at: number;
  customerKey: string | null;
}

function buildRow(
  site: Site,
  provider: string,
  p: PaymentFacts,
  touch: Partial<Touch> | null,
  attributed: Attribution,
) {
  const conv = convert(p.amount, p.currency, site.currency);
  const signed = Math.round((p.kind === 'refund' ? -conv.amount : conv.amount) * 100) / 100;
  // Attach to the visit only when the payment happened during (or right after) it. Renewals and late payments
  // get a row of their own, which never counts as a visit (see api/stats.ts).
  const sameVisit =
    !!touch?.session_id && !!touch.last_ts && p.at - touch.last_ts < 6 * 3_600_000 && p.kind !== 'renewal';
  const sessionId = sameVisit ? touch!.session_id! : `pay_${sha256Hex(provider + p.txId).slice(0, 14)}`;
  const visitorId =
    touch?.visitor_id || (p.customerKey ? `cus_${sha256Hex(provider + p.customerKey).slice(0, 16)}` : sessionId);
  const row: EventRow = {
    site_id: site.id,
    ts: chTime(p.at),
    type: 'revenue',
    name: p.name,
    visitor_id: visitorId,
    session_id: sessionId,
    pageview_id: '',
    hostname: site.domain,
    path: touch?.entry_path || '',
    entry_path: touch?.entry_path || '',
    channel: touch?.channel || 'unattributed',
    source: touch?.source || 'Unattributed',
    ai_engine: touch?.ai_engine || '',
    referrer_host: touch?.referrer_host || '',
    referrer_path: touch?.referrer_path || '',
    via: touch?.via || '',
    utm_source: touch?.utm_source || '',
    utm_medium: touch?.utm_medium || '',
    utm_campaign: touch?.utm_campaign || '',
    utm_term: touch?.utm_term || '',
    utm_content: touch?.utm_content || '',
    link_id: touch?.link_id || '',
    click_id: touch?.click_id || '',
    user_id: touch?.user_id || '',
    country: touch?.country || '',
    region: touch?.region || '',
    city: touch?.city || '',
    lat: 0,
    lon: 0,
    device: touch?.device || '',
    browser: touch?.browser || '',
    os: touch?.os || '',
    screen_w: 0,
    props: {
      provider,
      tx_id: p.txId,
      kind: p.kind,
      attribution: attributed,
      original_amount: String(p.amount),
      original_currency: p.currency,
      ...(conv.approximate ? { fx: 'approximate' } : {}),
    },
    revenue: signed,
    currency: site.currency,
    engaged_ms: 0,
    scroll_pct: 0,
    rage_clicks: 0,
    dead_clicks: 0,
    hesitations: 0,
    tab_aways: 0,
    copies: 0,
    errors: 0,
    exit_intent: 0,
    lcp_ms: 0,
    cls: 0,
    inp_ms: 0,
  };
  return { row, signed, sessionId, visitorId };
}

/**
 * Store one payment, renewal or refund. Idempotent: providers resend webhooks. Two deliveries of one payment
 * can arrive at the same moment (Razorpay sends payment.captured and order.paid together, for the same
 * payment), and both would find it new and count it twice, so one payment is stored one delivery at a time.
 */
export function recordPayment(site: Site, provider: string, ev: PaymentEvent): Promise<RecordResult> {
  return oneAtATime(`tx|${site.id}|${provider}|${ev.txId}`, () => storePayment(site, provider, ev));
}

async function storePayment(site: Site, provider: string, ev: PaymentEvent): Promise<RecordResult> {
  const exists = await db.get(
    'SELECT 1 FROM payments WHERE site_id = ? AND provider = ? AND tx_id = ?',
    site.id,
    provider,
    ev.txId,
  );
  if (exists) return { status: 'duplicate' };

  let key = customerKey(ev);
  let amount = ev.amount;
  let originalTx: string | null = null;
  let inherited: { touch: Partial<Touch> | null; attributed: Attribution } | null = null;

  // Refunds come off the same source as the sale they refund.
  if (ev.kind === 'refund' && ev.originalTxIds?.length) {
    const orig = await findOriginal(site, provider, ev.originalTxIds);
    originalTx = orig?.tx_id ?? ev.originalTxIds[0]!;
    if (orig) {
      inherited = {
        touch: orig.touch ? (JSON.parse(orig.touch) as Partial<Touch>) : null,
        attributed: orig.attributed as Attribution,
      };
      key = key ?? orig.customer_id;
    }
    if (ev.cumulative) {
      // The provider sent "refunded so far": record only what is new.
      amount = Math.round((ev.amount - (await refundedSoFar(site, provider, originalTx))) * 1000) / 1000;
      if (amount <= 0) return { status: 'duplicate' };
    }
  }

  const customer = await getCustomer(site, provider, key);
  const { touch, attributed } = inherited ?? (await attribute(site, ev, customer));
  const touchJson = touch ? JSON.stringify(touch) : null;
  const firstAttrs = touchJson ?? '{}';

  if (ev.kind === 'link') {
    // A checkout that tells us who the customer is; the money arrives in a separate event.
    await db.run(
      'INSERT INTO payments (site_id, provider, tx_id, kind, amount, currency, amount_site, at, customer_id, visitor_id, session_id, channel, source, attributed, touch) VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, provider, tx_id) DO NOTHING',
      site.id,
      provider,
      ev.txId,
      'link',
      ev.currency,
      ev.at,
      key,
      touch?.visitor_id ?? null,
      touch?.session_id ?? null,
      touch?.channel ?? null,
      touch?.source ?? null,
      attributed,
      touchJson,
    );
    if (!key) return { status: 'linked', attributed };
    let from = touch;
    let how = attributed;
    if (!from) {
      // The buyer's own page may still be on its way. It names this checkout, never the invoice the money
      // comes in under, so it is this row that waits for it. Written first and looked for second, like a sale
      // below.
      await rememberUnmatched(site.id, provider, ev, key);
      from = await returnPageFor(site.id, paymentIds(ev));
      if (from) how = 'return';
    }
    await upsertCustomer(
      site,
      provider,
      key,
      ev,
      from ? JSON.stringify(from) : '{}',
      from?.visitor_id ?? null,
      0,
      false,
    );
    if (!from) return { status: 'linked', attributed: how };
    // Webhooks can arrive out of order: fix payments that came in before we knew where they came from.
    const reattributed = await reattribute(site, provider, key, from, how);
    if (reattributed !== null) await forgetUnmatched(site.id, provider, ev.txId);
    return { status: 'linked', attributed: how, reattributed: reattributed ?? 0 };
  }

  // A later payment on the same subscription is a renewal, whatever the provider calls it.
  let kind: PaymentFacts['kind'] = ev.kind;
  if (
    kind === 'payment' &&
    customer &&
    customer.payments > 0 &&
    ev.subscriptionId &&
    customer.subscription_id === ev.subscriptionId
  )
    kind = 'renewal';
  const name = kind === 'refund' ? 'Refund' : kind === 'renewal' ? 'Renewal' : (ev.product || 'Purchase').slice(0, 120);

  const facts: PaymentFacts = { txId: ev.txId, kind, name, amount, currency: ev.currency, at: ev.at, customerKey: key };
  const { row, signed, sessionId, visitorId } = buildRow(site, provider, facts, touch, attributed);
  revenueRows.add(row);
  await db.run(
    'INSERT INTO payments (site_id, provider, tx_id, kind, name, amount, currency, amount_site, at, customer_id, visitor_id, session_id, channel, source, attributed, touch, original_tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    site.id,
    provider,
    ev.txId,
    kind,
    name,
    amount,
    ev.currency,
    signed,
    ev.at,
    key,
    visitorId,
    sessionId,
    row.channel,
    row.source,
    attributed,
    touchJson,
    originalTx,
  );
  if (key)
    await upsertCustomer(site, provider, key, ev, firstAttrs, touch?.visitor_id ?? null, signed, kind !== 'refund');
  let credited = { touch, attributed, channel: row.channel, source: row.source };
  if (attributed === 'none' && kind === 'payment' && key) {
    // Nothing ties it to a visit yet: the buyer's return page may still arrive.
    await rememberUnmatched(site.id, provider, ev, key);
    // Or it landed while this sale was being saved: it looked for the sale before the sale was there, and we
    // looked for it before it was there. Each side writes first and looks second, so one of them always sees
    // the other.
    const back = await returnPageFor(site.id, paymentIds(ev));
    if (back && (await reattribute(site, provider, key, back, 'return')) !== null) {
      await forgetUnmatched(site.id, provider, ev.txId);
      credited = {
        touch: back,
        attributed: 'return',
        channel: back.channel || row.channel,
        source: back.source || row.source,
      };
    }
  }

  rowsSaved(site.id);
  onServerRevenue(site, {
    visitorId: credited.touch?.visitor_id ?? null,
    amount: signed,
    currency: site.currency,
    label: name,
    event: name,
    source: credited.source,
    country: credited.touch?.country || row.country,
    at: ev.at,
  });
  return { status: 'recorded', attributed: credited.attributed, channel: credited.channel, source: credited.source };
}

async function findOriginal(site: Site, provider: string, txIds: string[]) {
  const marks = txIds.map(() => '?').join(', ');
  return await db.get<{ tx_id: string; touch: string | null; attributed: string; customer_id: string | null }>(
    `SELECT tx_id, touch, attributed, customer_id FROM payments WHERE site_id = ? AND provider = ? AND tx_id IN (${marks}) AND kind IN ('payment', 'renewal') LIMIT 1`,
    site.id,
    provider,
    ...txIds,
  );
}

async function refundedSoFar(site: Site, provider: string, originalTx: string): Promise<number> {
  return (
    (
      await db.get<{ n: number }>(
        `SELECT COALESCE(sum(amount), 0) AS n FROM payments WHERE site_id = ? AND provider = ? AND original_tx = ? AND kind = 'refund'`,
        site.id,
        provider,
        originalTx,
      )
    )?.n ?? 0
  );
}

/**
 * Work on one customer's sales, one piece after another. The server is one process, so a line kept in memory
 * is enough.
 */
const lines = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(name: string, work: () => Promise<T>): Promise<T> {
  const mine = (lines.get(name) ?? Promise.resolve()).then(work, work);
  lines.set(name, mine);
  try {
    return await mine;
  } finally {
    if (lines.get(name) === mine) lines.delete(name);
  }
}

/**
 * Credit this customer's unattributed payments from the last 2 days to the visit we now know. Returns how
 * many, or null when a database didn't answer and it has to be tried again. Two at once (a buyer reloading
 * the return page) would each replace the same sale and count its money twice, so they take turns and the
 * second finds nothing left to do.
 */
function reattribute(
  site: Site,
  provider: string,
  key: string,
  touch: Partial<Touch>,
  attributed: Attribution,
): Promise<number | null> {
  return oneAtATime(`${site.id}|${provider}|${key}`, async () => {
    try {
      const rows = await db.all<{
        tx_id: string;
        kind: PaymentFacts['kind'];
        name: string;
        amount: number;
        currency: string;
        at: number;
      }>(
        `SELECT tx_id, kind, name, amount, currency, at FROM payments
         WHERE site_id = ? AND provider = ? AND customer_id = ? AND attributed = 'none' AND kind IN ('payment', 'renewal', 'refund') AND at > ?`,
        site.id,
        provider,
        key,
        Date.now() - 2 * 86_400_000,
      );
      // Their next payments come from the same place, also when none has come in yet. Not from a guess by
      // timing: a renewal would show it as certain.
      if (attributed !== 'timing')
        await db.run(
          "UPDATE customers SET first_attrs = ?, visitor_id = COALESCE(visitor_id, ?) WHERE site_id = ? AND provider = ? AND customer_id = ? AND first_attrs = '{}'",
          JSON.stringify(touch),
          touch.visitor_id ?? null,
          site.id,
          provider,
          key,
        );
      if (!rows.length) return 0;
      if (!(await revenueRows.allSaved())) throw new Error('some events are still waiting to be saved');
      for (const p of rows) {
        // The new copy goes in only once the old one is really gone: both at once would count the sale twice.
        // If it stays, the sale keeps counting once, untied, and the next try (the buyer's reload, or the
        // sweep) ties it.
        if (!(await removedEverywhere(site.id, provider, p.tx_id, p.at)))
          throw new Error(`an older copy of ${p.tx_id} is still saved`);
        const { row, sessionId, visitorId } = buildRow(
          site,
          provider,
          {
            txId: p.tx_id,
            kind: p.kind,
            name: p.name || 'Purchase',
            amount: p.amount,
            currency: p.currency,
            at: p.at,
            customerKey: key,
          },
          touch,
          attributed,
        );
        revenueRows.add(row);
        await db.run(
          'UPDATE payments SET visitor_id = ?, session_id = ?, channel = ?, source = ?, attributed = ?, touch = ? WHERE site_id = ? AND provider = ? AND tx_id = ?',
          visitorId,
          sessionId,
          row.channel,
          row.source,
          attributed,
          JSON.stringify(touch),
          site.id,
          provider,
          p.tx_id,
        );
      }
      rowsSaved(site.id);
      return rows.length;
    } catch (e) {
      console.error('[revenue] re-attribution failed, will be tried again', site.domain, (e as Error).message);
      return null;
    }
  });
}

/**
 * Every row this payment has in ClickHouse, found by the payment and not by the visit it sat in: a try that
 * stopped halfway leaves a row in another visit, and the next try must clear that one too. The time keeps it
 * to one day's rows.
 */
const ROWS_OF = `site_id = {site:String} AND type = 'revenue' AND ts >= {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')}
       AND props['tx_id'] = {tx:String} AND props['provider'] = {provider:String}`;
const rowsOf = (siteId: string, provider: string, txId: string, at: number) => ({
  site: siteId,
  from: chTime(at - 1000),
  to: chTime(at + 1000),
  tx: txId,
  provider,
});

/** Where revenue rows are kept (ClickHouse). One place, so a test can stand in for it. */
export const revenueRows = {
  add: (row: EventRow): void => eventBuffer.push(row),
  /** every row taken so far is in ClickHouse */
  allSaved: (): Promise<boolean> => eventsAreSaved(),
  remove: async (siteId: string, provider: string, txId: string, at: number): Promise<void> => {
    await command(`DELETE FROM ${EVENTS} WHERE ${ROWS_OF}`, rowsOf(siteId, provider, txId, at));
  },
  copies: async (siteId: string, provider: string, txId: string, at: number): Promise<number> =>
    Number(
      (
        await query<{ n: number }>(
          `SELECT count() AS n FROM ${EVENTS} WHERE ${ROWS_OF}`,
          rowsOf(siteId, provider, txId, at),
        )
      )[0]?.n ?? 0,
    ),
};

/**
 * Removes a payment's rows, and looks that they are gone. A DELETE that reports done can still leave one (it
 * happened on ClickHouse 26.8 when another ran at the same moment, see inTurn in db/clickhouse.ts), so it is
 * checked, not trusted.
 */
async function removedEverywhere(siteId: string, provider: string, txId: string, at: number): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    await revenueRows.remove(siteId, provider, txId, at);
    if ((await revenueRows.copies(siteId, provider, txId, at)) === 0) return true;
  }
  return false;
}

async function upsertCustomer(
  site: Site,
  provider: string,
  key: string,
  ev: PaymentEvent,
  firstAttrs: string,
  visitorId: string | null,
  amount: number,
  isPayment: boolean,
) {
  await db.run(
    `INSERT INTO customers (site_id, provider, customer_id, email_hash, visitor_id, first_attrs, first_paid_at, last_paid_at, total, refunds, payments, subscription_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(site_id, provider, customer_id) DO UPDATE SET
       email_hash = COALESCE(customers.email_hash, excluded.email_hash),
       visitor_id = COALESCE(customers.visitor_id, excluded.visitor_id),
       first_attrs = CASE WHEN customers.first_attrs = '{}' THEN excluded.first_attrs ELSE customers.first_attrs END,
       first_paid_at = COALESCE(customers.first_paid_at, excluded.first_paid_at),
       last_paid_at = COALESCE(excluded.last_paid_at, customers.last_paid_at),
       total = customers.total + excluded.total,
       refunds = customers.refunds + excluded.refunds,
       payments = customers.payments + excluded.payments,
       subscription_id = COALESCE(excluded.subscription_id, customers.subscription_id)`,
    site.id,
    provider,
    key,
    ev.email ? emailHash(ev.email) : null,
    visitorId,
    firstAttrs,
    isPayment ? ev.at : null,
    isPayment ? ev.at : null,
    amount > 0 ? amount : 0,
    amount < 0 ? -amount : 0,
    isPayment ? 1 : 0,
    ev.subscriptionId ?? null,
  );
}

/** Revenue at a glance: new vs renewals vs refunds, by source, lifetime value by first source, and match rate. */
/**
 * `then`: the days these are held against (api/period.ts), when they were all counted: the same totals for
 * them.
 */
export async function revenueReport(site: Site, from: number, to: number, then?: { from: number; to: number }) {
  const range = [site.id, from, to] as [string, number, number];
  const totalsOf = (a: number, b: number) =>
    db.all<{ kind: string; n: number; amount: number }>(
      `SELECT kind, count(*) AS n, round(sum(amount_site)::numeric, 2) AS amount FROM payments WHERE site_id = ? AND at >= ? AND at < ? AND kind IN ('payment', 'renewal', 'refund') GROUP BY kind`,
      site.id,
      a,
      b,
    );
  const totalsQ = totalsOf(from, to);
  const thenQ = then ? totalsOf(then.from, then.to) : undefined;
  const bySourceQ = db.all<{ channel: string; source: string; payments: number; amount: number }>(
    `SELECT COALESCE(channel, 'unattributed') AS channel, COALESCE(source, 'Unattributed') AS source, count(*) AS payments, round(sum(amount_site)::numeric, 2) AS amount
       FROM payments WHERE site_id = ? AND at >= ? AND at < ? AND kind IN ('payment', 'renewal', 'refund') GROUP BY 1, 2 ORDER BY amount DESC LIMIT 20`,
    ...range,
  );
  const coverageQ = db.all<{ attributed: string; n: number }>(
    `SELECT attributed, count(*) AS n FROM payments WHERE site_id = ? AND at >= ? AND at < ? AND kind IN ('payment', 'renewal') GROUP BY attributed`,
    ...range,
  );
  const ltvQ = db.all<{ channel: string; customers: number; revenue: number; avg_ltv: number }>(
    `SELECT COALESCE(first_attrs::jsonb ->> 'channel', 'unattributed') AS channel, count(*) AS customers,
              round(sum(total - refunds)::numeric, 2) AS revenue, round(avg(total - refunds)::numeric, 2) AS avg_ltv
       FROM customers WHERE site_id = ? AND payments > 0 GROUP BY 1 ORDER BY revenue DESC`,
    site.id,
  );
  const recentQ = db.all<{
    provider: string;
    kind: string;
    name: string;
    amount: number;
    currency: string;
    amount_site: number;
    at: number;
    channel: string;
    source: string;
    attributed: string;
  }>(
    `SELECT provider, kind, name, amount, currency, amount_site, at, channel, source, attributed FROM payments WHERE site_id = ? AND kind IN ('payment', 'renewal', 'refund') ORDER BY at DESC LIMIT 20`,
    site.id,
  );
  // Subscription revenue collected in the last 30 days.
  const subsQ = db.get<{ amount: number; customers: number }>(
    `SELECT round(COALESCE(sum(p.amount_site), 0)::numeric, 2) AS amount, count(DISTINCT p.customer_id) AS customers FROM payments p
       JOIN customers c ON c.site_id = p.site_id AND c.provider = p.provider AND c.customer_id = p.customer_id
       WHERE p.site_id = ? AND p.at >= ? AND p.kind IN ('payment', 'renewal') AND c.subscription_id IS NOT NULL`,
    site.id,
    Date.now() - 30 * 86_400_000,
  );
  const lastBought = `(SELECT q.name FROM payments q WHERE q.site_id = p.site_id AND q.provider = p.provider AND q.customer_id = p.customer_id
                        AND q.kind = 'payment' AND q.at <= p.at ORDER BY q.at DESC LIMIT 1)`;
  const byProductQ = db.all<{ name: string; payments: number; renewals: number; refunded: number; amount: number }>(
    `SELECT COALESCE(NULLIF(product, ''), '(unknown product)') AS name, count(*) FILTER (WHERE kind <> 'refund') AS payments, count(*) FILTER (WHERE kind = 'renewal') AS renewals,
              round((-sum(CASE WHEN kind = 'refund' THEN amount_site ELSE 0 END))::numeric, 2) AS refunded, round(sum(amount_site)::numeric, 2) AS amount
       FROM (SELECT p.kind, p.amount_site,
                    CASE WHEN p.kind = 'payment' THEN p.name
                         WHEN p.kind = 'refund' THEN COALESCE((SELECT o.name FROM payments o WHERE o.site_id = p.site_id AND o.provider = p.provider
                                                               AND o.tx_id = p.original_tx AND o.kind = 'payment'), ${lastBought})
                         ELSE ${lastBought} END AS product
             FROM payments p WHERE p.site_id = ? AND p.at >= ? AND p.at < ? AND p.kind IN ('payment', 'renewal', 'refund')) AS x
       GROUP BY 1 ORDER BY amount DESC LIMIT 10`,
    ...range,
  );
  // One round trip's wait for all of them: the database is far from the server, and one after another took
  // seconds.
  const [totals, bySource, coverage, ltv, recent, subs, byProduct, stay, was] = await Promise.all([
    totalsQ,
    bySourceQ,
    coverageQ,
    ltvQ,
    recentQ,
    subsQ,
    byProductQ,
    whoStays(site),
    thenQ,
  ]);
  const of = (rows: typeof totals, kind: string) => rows.find((t) => t.kind === kind) ?? { n: 0, amount: 0 };
  const k = (kind: string) => of(totals, kind);
  /** A refund is money below zero, so the three together are what was kept. */
  const netOf = (rows: typeof totals) =>
    Math.round((of(rows, 'payment').amount + of(rows, 'renewal').amount + of(rows, 'refund').amount) * 100) / 100;
  const paid = coverage.reduce((a, c) => a + c.n, 0);
  const matched = paid - (coverage.find((c) => c.attributed === 'none')?.n ?? 0);
  return {
    currency: site.currency,
    new: k('payment'),
    renewals: k('renewal'),
    refunds: { n: k('refund').n, amount: -k('refund').amount },
    net: netOf(totals),
    ...(was
      ? {
          before: {
            net: netOf(was),
            new: of(was, 'payment').amount,
            renewals: of(was, 'renewal').amount,
            refunds: -of(was, 'refund').amount,
          },
        }
      : {}),
    subscriptions30d: subs ?? { amount: 0, customers: 0 },
    bySource,
    byProduct,
    ltvByFirstChannel: ltv,
    /** which places bring customers who pay again (revenue/stay.ts) */
    stay,
    attribution: {
      payments: paid,
      matchedPct: paid ? Math.round((matched / paid) * 1000) / 10 : 0,
      how: coverage,
    },
    recent,
  };
}

/**
 * Remove one payment (a test purchase, a duplicate) from every report. A tombstone stays so a webhook retry
 * can't bring it back.
 */
export async function removePayment(site: Site, provider: string, txId: string): Promise<boolean> {
  const p = await db.get<{ kind: string; amount_site: number; customer_id: string | null; at: number }>(
    `SELECT kind, amount_site, customer_id, at FROM payments WHERE site_id = ? AND provider = ? AND tx_id = ? AND kind IN ('payment', 'renewal', 'refund')`,
    site.id,
    provider,
    txId,
  );
  if (!p) return false;
  // A sale still waiting to be saved would come back after it was removed.
  if (!(await revenueRows.allSaved()))
    throw new HttpError(503, 'The reports are catching up right now. Try again in a minute.');
  // Every row of a payment sits at the payment's own time (buildRow), however often it was tied again.
  if (!(await removedEverywhere(site.id, provider, txId, p.at)))
    throw new HttpError(503, "It's still in the reports. Try again in a minute.");
  await db.run(
    `UPDATE payments SET kind = 'removed', amount_site = 0 WHERE site_id = ? AND provider = ? AND tx_id = ?`,
    site.id,
    provider,
    txId,
  );
  if (p.customer_id) {
    await db.run(
      `UPDATE customers SET total = GREATEST(0, total - ?), refunds = GREATEST(0, refunds - ?), payments = GREATEST(0, payments - ?) WHERE site_id = ? AND provider = ? AND customer_id = ?`,
      Math.max(p.amount_site, 0),
      Math.max(-p.amount_site, 0),
      p.kind === 'refund' ? 0 : 1,
      site.id,
      provider,
      p.customer_id,
    );
  }
  return true;
}

// matching a sale without any change to the checkout code

/**
 * Two moments name the payment, and the tag sees both. When the buyer leaves, the checkout's address holds
 * its own number (Stripe: checkout.stripe.com/c/pay/cs_1, Dodo: /session/cks_1), which the tag reports with
 * "Checkout opened". When they come back, the payment company puts its id in that page's address (Dodo:
 * ?payment_id=pay_1, Paddle: ?_ptxn=txn_1, Stripe: ?session_id=cs_1…). Either one ties the sale to the visit
 * exactly, whichever arrives first, also when the buyer never comes back. Only the id is kept, for three
 * days, never the rest of the address. With neither, one visit alone at a payment link, or alone on the site
 * around the sale, is matched and labelled as likely.
 */
const RETURN_PARAMS =
  /[?&](payment_id|paymentId|subscription_id|session_id|checkout_session_id|checkout_id|payment_intent|_ptxn|ptxn|order_id|cf_order_id|razorpay_payment_id|razorpay_order_id|razorpay_subscription_id|transaction_id|txn_id|order_number)=/i;
const RETURN_NAMES = [
  'payment_id',
  'paymentId',
  'subscription_id',
  'session_id',
  'checkout_session_id',
  'checkout_id',
  'payment_intent',
  '_ptxn',
  'ptxn',
  'order_id',
  'cf_order_id',
  'razorpay_payment_id',
  'razorpay_order_id',
  'razorpay_subscription_id',
  'transaction_id',
  'txn_id',
  'order_number',
];
const SAFE_ID = /^[\w-]{4,100}$/;
const KEEP_FOR = 3 * 86_400_000;

/** The ids a payment could be known by in a return page's address. */
export function paymentIds(ev: Pick<PaymentEvent, 'txId' | 'subscriptionId' | 'returnIds'>): string[] {
  const parts = ev.txId.split(':');
  const ids = [parts[1] ?? parts[0] ?? '', ev.subscriptionId ?? '', ...(ev.returnIds ?? [])];
  return [...new Set(ids.filter((id) => SAFE_ID.test(id)))];
}

/** Payment ids in a page's address. Quick enough to run on every page view. */
export function returnIdsIn(url: URL): string[] {
  if (!url.search || !RETURN_PARAMS.test(url.search)) return [];
  const ids = RETURN_NAMES.map((n) => url.searchParams.get(n) ?? '').filter((v) => SAFE_ID.test(v));
  return [...new Set(ids)];
}

/** The checkout's own number, as the tag saw it when the buyer left for it. */
export const checkoutIdIn = (ck: unknown): string[] =>
  typeof ck === 'string' && /^(cs_(live|test)|cks)_/.test(ck) && SAFE_ID.test(ck) ? [ck] : [];

async function returnPageFor(siteId: string, ids: string[]): Promise<Partial<Touch> | null> {
  for (const id of ids) {
    const row = await db.get<{ touch: string }>(
      'SELECT touch FROM payment_returns WHERE site_id = ? AND ref_id = ?',
      siteId,
      id,
    );
    if (row) return JSON.parse(row.touch) as Partial<Touch>;
  }
  return null;
}

async function rememberUnmatched(siteId: string, provider: string, ev: PaymentEvent, key: string): Promise<void> {
  await db.run(
    'INSERT INTO payment_unmatched (site_id, provider, tx_id, ids, facts, at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, provider, tx_id) DO NOTHING',
    siteId,
    provider,
    ev.txId,
    `|${paymentIds(ev).join('|')}|`,
    JSON.stringify({ key }),
    ev.at,
    Date.now(),
  );
}

async function forgetUnmatched(siteId: string, provider: string, txId: string): Promise<void> {
  await db.run(
    'DELETE FROM payment_unmatched WHERE site_id = ? AND provider = ? AND tx_id = ?',
    siteId,
    provider,
    txId,
  );
}

/**
 * A visit that named a payment, leaving for its checkout or back from it: remember the visit, and fix a sale
 * that came in first.
 */
export async function notePaymentReturn(
  site: Site,
  ids: string[],
  touch: Partial<Touch>,
  now = Date.now(),
): Promise<number> {
  const json = JSON.stringify(touch);
  let fixed = 0;
  for (const id of ids) {
    await db.run(
      'INSERT INTO payment_returns (site_id, ref_id, visitor_id, session_id, touch, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, ref_id) DO NOTHING',
      site.id,
      id,
      touch.visitor_id ?? '',
      touch.session_id ?? '',
      json,
      now,
    );
    const waiting = await db.all<{ provider: string; tx_id: string; facts: string }>(
      'SELECT provider, tx_id, facts FROM payment_unmatched WHERE site_id = ? AND strpos(ids, ?) > 0',
      site.id,
      `|${id}|`,
    );
    for (const w of waiting) {
      const { key } = JSON.parse(w.facts) as { key: string };
      const done = await reattribute(site, w.provider, key, touch, 'return');
      // If a database didn't answer, the row stays: the buyer reloading the page, or the sweep, tries again.
      if (done === null) continue;
      fixed += done;
      await forgetUnmatched(site.id, w.provider, w.tx_id);
    }
  }
  return fixed;
}

interface Unmatched {
  site_id: string;
  provider: string;
  tx_id: string;
  facts: string;
  at: number;
}

/** Every few minutes: sales that nothing has tied to a visit yet. Old rows are removed here too. */
export async function sweepUnmatched(now = Date.now()): Promise<void> {
  // If the analytics database is away, the rest of this round would fail the same way. Everything stays for
  // the next one.
  if (await tieByReturnPage(now)) await tieByTiming(now);
  await db.run('DELETE FROM payment_unmatched WHERE created_at < ?', now - KEEP_FOR);
  await db.run('DELETE FROM payment_returns WHERE at < ?', now - KEEP_FOR);
}

/**
 * A buyer came back but the tie failed at the time. Their page names the sale, so it's exact however busy the
 * site is.
 */
async function tieByReturnPage(now: number): Promise<boolean> {
  const due = await db.all<Unmatched & { touch: string }>(
    `SELECT u.site_id, u.provider, u.tx_id, u.facts, u.at, min(r.touch) AS touch FROM payment_unmatched u
       JOIN payment_returns r ON r.site_id = u.site_id AND r.ref_id = ANY(string_to_array(trim(both '|' from u.ids), '|'))
     WHERE u.created_at < ? AND u.created_at > ? GROUP BY u.site_id, u.provider, u.tx_id LIMIT 50`,
    now - 60_000,
    now - KEEP_FOR,
  );
  for (const row of due) {
    const site = getSite(row.site_id);
    if (!site) continue;
    const { key } = JSON.parse(row.facts) as { key: string };
    if ((await reattribute(site, row.provider, key, JSON.parse(row.touch) as Partial<Touch>, 'return')) === null)
      return false;
    await forgetUnmatched(row.site_id, row.provider, row.tx_id);
  }
  return true;
}

/**
 * No return page after a while. If exactly one visit was on the site around the sale, that's very probably
 * the buyer: matched, and labelled "likely" in reports. With more than one, we don't guess. Each sale gets
 * one look, which only counts once the analytics database has answered.
 */
async function tieByTiming(now: number): Promise<void> {
  const due = await db.all<Unmatched>(
    'SELECT site_id, provider, tx_id, facts, at FROM payment_unmatched WHERE tries = 0 AND created_at < ? AND created_at > ? LIMIT 50',
    now - 15 * 60_000,
    now - KEEP_FOR,
  );
  for (const row of due) {
    const site = getSite(row.site_id);
    const touch =
      site && ((await onlyOneAtTheLink(site, row.provider, row.at)) ?? (await onlyVisitAround(site, row.at)));
    const { key } = JSON.parse(row.facts) as { key: string };
    const done = site && touch ? await reattribute(site, row.provider, key, touch, 'timing') : 0;
    if (done === null) return;
    if (done) await forgetUnmatched(row.site_id, row.provider, row.tx_id);
    else
      await db.run(
        'UPDATE payment_unmatched SET tries = 1 WHERE site_id = ? AND provider = ? AND tx_id = ?',
        row.site_id,
        row.provider,
        row.tx_id,
      );
  }
}

/**
 * On a busy site many people are around when a sale comes in, but maybe only one of them had just opened a
 * payment link.
 */
async function onlyOneAtTheLink(site: Site, provider: string, at: number): Promise<Touch | null> {
  const who = providerById(provider)?.name;
  if (!who) return null;
  const visits = await query<{ visitor_id: string }>(
    `SELECT DISTINCT visitor_id FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'event' AND name = {name:String} AND props['with'] = {who:String} AND props['how'] = 'link'
       AND ts >= {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')} LIMIT 2`,
    { site: site.id, name: FOUND_EVENTS.checkout, who, from: chTime(at - 60 * 60_000), to: chTime(at + 60_000) },
  );
  return visits.length === 1 ? await lastVisit(site, [visits[0]!.visitor_id], at) : null;
}

async function onlyVisitAround(site: Site, at: number): Promise<Touch | null> {
  const visits = await query<{ visitor_id: string }>(
    `SELECT DISTINCT visitor_id FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'pageview' AND ts >= {from:DateTime64(3, 'UTC')} AND ts <= {to:DateTime64(3, 'UTC')} LIMIT 2`,
    { site: site.id, from: chTime(at - 45 * 60_000), to: chTime(at + SKEW_MS) },
  );
  return visits.length === 1 ? await lastVisit(site, [visits[0]!.visitor_id], at) : null;
}
