import { minorToMajor } from './fx';
import { hmac } from '../lib/crypto';
import {
  signAs,
  verifyCashfree,
  verifyHmacBase64,
  verifyHmacHex,
  verifyPaddle,
  verifyStandardWebhook,
  verifyStripe,
} from './verify';

type PaymentKind = 'payment' | 'renewal' | 'refund' | 'link';

export interface PaymentEvent {
  kind: PaymentKind;
  txId: string;
  amount: number;
  currency: string;
  at: number;
  customerId?: string;
  email?: string;
  ref?: string;
  product?: string;
  subscriptionId?: string;
  landingUrl?: string;
  referrer?: string;
  returnIds?: string[];
  originalTxIds?: string[];
  cumulative?: boolean;
}

export interface Provider {
  id: string;
  name: string;
  verify(headers: Headers, raw: string, secret: string, now: number): boolean;
  sign(raw: string, secret: string, now: number): Record<string, string>;
  parse(body: unknown, headers: Headers, now: number): PaymentEvent[];
  signedBy: string;
  eventOf(body: unknown, headers: Headers): string | undefined;
  setup: {
    events: string[];
    secretLabel: string;
    refHow: string;
    alsoRead?: string[];
    secretFix?: string;
  };
}

type J = Record<string, any>;

const refFrom = (...vals: unknown[]): string | undefined => {
  for (const v of vals) if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 80);
  return undefined;
};
const meta = (m: J | undefined | null) =>
  m && typeof m === 'object' ? refFrom(m.omh_ref, m.omh_vid, m.ranktape_ref, m.omhuman_ref) : undefined;
const ourReference = (v: unknown): string | undefined =>
  typeof v === 'string' && /^[pv]_[A-Za-z0-9]{8,40}$/.test(v) ? v : undefined;
const str = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : undefined);
const ids = (...vals: Array<string | undefined | false | null>): string[] => vals.filter((v): v is string => !!v);

export const PROVIDERS: Provider[] = [
  {
    id: 'stripe',
    name: 'Stripe',
    verify: (h, raw, secret, now) => verifyStripe(h.get('stripe-signature'), raw, secret, now),
    sign: (raw, secret, now) => ({ 'stripe-signature': signAs.stripe(raw, secret, now) }),
    signedBy: 'stripe-signature',
    eventOf: (b) => str((b as J)?.type),
    setup: {
      events: [
        'checkout.session.completed',
        'checkout.session.async_payment_succeeded',
        'invoice.paid',
        'charge.refunded',
        'payment_intent.succeeded',
      ],
      alsoRead: ['invoice.payment_succeeded', 'refund.created'],
      secretLabel: 'Signing secret (whsec_…)',
      refHow:
        'Nothing to add for Stripe Checkout and Payment Links opened from your pages: the tag sees which checkout somebody leaves for. With a card form of your own, a sale only counts when the payment carries metadata: { ranktape_ref: ranktape.ref() }.',
    },
    parse(b: J, _h, now) {
      const o: J = b?.data?.object ?? {};
      const at = Number(b?.created) * 1000 || now;
      const cur = String(o.currency || 'usd').toUpperCase();
      switch (b?.type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
          const ref = refFrom(o.client_reference_id) ?? meta(o.metadata);
          if (o.mode === 'subscription')
            return [
              {
                kind: 'link',
                txId: `cs:${o.id}`,
                amount: 0,
                currency: cur,
                at,
                customerId: str(o.customer),
                email: o.customer_details?.email,
                ref,
                subscriptionId: str(o.subscription),
              },
            ];
          if (o.payment_status !== 'paid' || !o.amount_total) return [];
          return [
            {
              kind: 'payment',
              txId: str(o.payment_intent) ?? o.id,
              returnIds: [String(o.id)],
              amount: minorToMajor(o.amount_total, cur),
              currency: cur,
              at,
              customerId: str(o.customer),
              email: o.customer_details?.email,
              ref,
              product: o.metadata?.product,
            },
          ];
        }
        case 'invoice.paid':
        case 'invoice.payment_succeeded': {
          if (!o.amount_paid) return [];
          const subMeta = o.parent?.subscription_details?.metadata ?? o.subscription_details?.metadata;
          return [
            {
              kind: o.billing_reason === 'subscription_cycle' ? 'renewal' : 'payment',
              txId: `in:${o.id}`,
              amount: minorToMajor(o.amount_paid, cur),
              currency: cur,
              at,
              customerId: str(o.customer),
              email: o.customer_email,
              ref: meta(subMeta) ?? meta(o.metadata),
              subscriptionId: str(o.subscription ?? o.parent?.subscription_details?.subscription),
              product: o.lines?.data?.[0]?.description,
            },
          ];
        }
        case 'charge.refunded': {
          const refunds: J[] = o.refunds?.data ?? [];
          if (refunds.length) {
            const orig = ids(str(o.payment_intent), str(o.invoice) && `in:${o.invoice}`);
            return refunds.map((r) => ({
              kind: 'refund' as const,
              txId: `re:${r.id}`,
              amount: minorToMajor(r.amount, cur),
              currency: cur,
              at: (Number(r.created) || 0) * 1000 || at,
              customerId: str(o.customer),
              ref: meta(o.metadata),
              originalTxIds: orig,
            }));
          }
          return [
            {
              kind: 'refund',
              txId: `ch:${o.id}:${o.amount_refunded}`,
              amount: minorToMajor(o.amount_refunded, cur),
              currency: cur,
              at,
              customerId: str(o.customer),
              ref: meta(o.metadata),
              originalTxIds: ids(str(o.payment_intent), str(o.invoice) && `in:${o.invoice}`, `ch:${o.id}`),
              cumulative: true,
            },
          ];
        }
        case 'refund.created': {
          if (o.status === 'failed' || o.status === 'canceled') return [];
          return [
            {
              kind: 'refund',
              txId: `re:${o.id}`,
              amount: minorToMajor(o.amount, cur),
              currency: cur,
              at,
              ref: meta(o.metadata),
              originalTxIds: ids(str(o.payment_intent)),
            },
          ];
        }
        case 'payment_intent.succeeded': {
          const ref = meta(o.metadata);
          if (!ref || o.invoice) return [];
          return [
            {
              kind: 'payment',
              txId: o.id,
              amount: minorToMajor(o.amount_received ?? o.amount, cur),
              currency: cur,
              at,
              customerId: str(o.customer),
              ref,
            },
          ];
        }
      }
      return [];
    },
  },
  {
    id: 'razorpay',
    name: 'Razorpay',
    verify: (h, raw, secret) => verifyHmacHex(h.get('x-razorpay-signature'), raw, secret),
    sign: (raw, secret) => ({ 'x-razorpay-signature': hmac(secret, raw, 'hex') }),
    signedBy: 'x-razorpay-signature',
    eventOf: (b) => str((b as J)?.event),
    setup: {
      events: ['payment.captured', 'subscription.charged', 'refund.processed'],
      alsoRead: ['order.paid', 'refund.created'],
      secretLabel: 'Webhook secret',
      refHow: 'Add notes: { ranktape_ref: ranktape.ref() } when you create the order or subscription.',
      secretFix:
        "In Razorpay, open Accounts & Settings, then Webhooks (in the same Test or Live mode you set it up in), edit RankTape's webhook and paste the secret from RankTape into Secret.",
    },
    parse(b: J, _h, now) {
      const at = Number(b?.created_at) * 1000 || now;
      const pay: J | undefined = b?.payload?.payment?.entity;
      if ((b?.event === 'payment.captured' || b?.event === 'order.paid') && pay) {
        if (pay.invoice_id) return [];
        const order: J = b?.payload?.order?.entity ?? {};
        const cur = String(pay.currency || 'INR').toUpperCase();
        return [
          {
            kind: 'payment',
            txId: `pay:${pay.id}`,
            amount: minorToMajor(pay.amount, cur),
            currency: cur,
            at,
            customerId: str(pay.customer_id),
            email: pay.email,
            ref: meta(pay.notes) ?? meta(order.notes),
          },
        ];
      }
      if (b?.event === 'subscription.charged' && pay) {
        const sub: J = b?.payload?.subscription?.entity ?? {};
        const cur = String(pay.currency || 'INR').toUpperCase();
        return [
          {
            kind: Number(sub.paid_count) > 1 ? 'renewal' : 'payment',
            txId: `pay:${pay.id}`,
            amount: minorToMajor(pay.amount, cur),
            currency: cur,
            at,
            customerId: str(sub.customer_id ?? pay.customer_id),
            email: pay.email,
            ref: meta(sub.notes) ?? meta(pay.notes),
            subscriptionId: str(sub.id),
          },
        ];
      }
      if ((b?.event === 'refund.processed' || b?.event === 'refund.created') && b?.payload?.refund?.entity) {
        const r: J = b.payload.refund.entity;
        if (b.event === 'refund.created' && r.status !== 'processed') return [];
        const cur = String(r.currency || 'INR').toUpperCase();
        return [
          {
            kind: 'refund',
            txId: `rfnd:${r.id}`,
            amount: minorToMajor(r.amount, cur),
            currency: cur,
            at,
            ref: meta(r.notes),
            originalTxIds: ids(str(r.payment_id) && `pay:${r.payment_id}`),
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'lemonsqueezy',
    name: 'Lemon Squeezy',
    verify: (h, raw, secret) => verifyHmacHex(h.get('x-signature'), raw, secret),
    sign: (raw, secret) => ({ 'x-signature': hmac(secret, raw, 'hex') }),
    signedBy: 'x-signature',
    eventOf: (b) => str((b as J)?.meta?.event_name),
    setup: {
      events: ['order_created', 'subscription_payment_success', 'order_refunded'],
      secretLabel: 'Signing secret',
      refHow:
        'Nothing to add for Lemon Squeezy links on your pages. Building the link yourself? Add checkout[custom][ranktape_ref]=ranktape.ref() to it.',
    },
    parse(b: J, _h, now) {
      const ev = b?.meta?.event_name;
      const a: J = b?.data?.attributes ?? {};
      const ref = meta(b?.meta?.custom_data);
      const cur = String(a.currency || 'USD').toUpperCase();
      const at = Date.parse(a.updated_at || a.created_at) || now;
      if (ev === 'order_created' && a.status === 'paid') {
        return [
          {
            kind: 'payment',
            txId: `order:${b.data.id}`,
            amount: minorToMajor(a.total, cur),
            currency: cur,
            at,
            customerId: str(a.customer_id),
            email: a.user_email,
            ref,
            product: a.first_order_item?.product_name,
          },
        ];
      }
      if (ev === 'subscription_payment_success' && a.billing_reason !== 'initial') {
        return [
          {
            kind: 'renewal',
            txId: `inv:${b.data.id}`,
            amount: minorToMajor(a.total, cur),
            currency: cur,
            at,
            customerId: str(a.customer_id),
            email: a.user_email,
            ref,
            subscriptionId: str(a.subscription_id),
          },
        ];
      }
      if (ev === 'order_refunded' && a.refunded_amount) {
        return [
          {
            kind: 'refund',
            txId: `refund:${b.data.id}:${a.refunded_amount}`,
            amount: minorToMajor(a.refunded_amount, cur),
            currency: cur,
            at,
            customerId: str(a.customer_id),
            ref,
            originalTxIds: [`order:${b.data.id}`],
            cumulative: true,
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'paddle',
    name: 'Paddle',
    verify: (h, raw, secret, now) => verifyPaddle(h.get('paddle-signature'), raw, secret, now),
    sign: (raw, secret, now) => ({ 'paddle-signature': signAs.paddle(raw, secret, now) }),
    signedBy: 'paddle-signature',
    eventOf: (b) => str((b as J)?.event_type),
    setup: {
      events: ['transaction.completed', 'adjustment.created', 'adjustment.updated'],
      secretLabel: 'Secret key (pdl_ntfset_…)',
      refHow: 'Pass customData: { ranktape_ref: ranktape.ref() } when you open Paddle Checkout.',
    },
    parse(b: J, _h, now) {
      const d: J = b?.data ?? {};
      const cur = String(d.currency_code || 'USD').toUpperCase();
      const at = Date.parse(b?.occurred_at) || now;
      if (b?.event_type === 'transaction.completed') {
        const total = d.details?.totals?.grand_total ?? d.details?.totals?.total;
        if (!total || Number(total) <= 0) return [];
        return [
          {
            kind: d.origin === 'subscription_recurring' ? 'renewal' : 'payment',
            txId: `txn:${d.id}`,
            amount: minorToMajor(total, cur),
            currency: cur,
            at,
            customerId: str(d.customer_id),
            ref: meta(d.custom_data),
            subscriptionId: str(d.subscription_id),
            product: d.items?.[0]?.price?.description,
          },
        ];
      }
      if (
        (b?.event_type === 'adjustment.created' || b?.event_type === 'adjustment.updated') &&
        d.action === 'refund' &&
        d.status === 'approved'
      ) {
        return [
          {
            kind: 'refund',
            txId: `adj:${d.id}`,
            amount: minorToMajor(d.totals?.total ?? 0, cur),
            currency: cur,
            at,
            customerId: str(d.customer_id),
            originalTxIds: ids(str(d.transaction_id) && `txn:${d.transaction_id}`),
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'polar',
    name: 'Polar',
    verify: (h, raw, secret, now) => verifyStandardWebhook(h, raw, secret, now),
    sign: signAs.standardWebhook,
    signedBy: 'webhook-signature',
    eventOf: (b) => str((b as J)?.type),
    setup: {
      events: ['order.paid', 'order.refunded'],
      secretLabel: 'Webhook secret',
      refHow:
        'Nothing to add for checkout links on your pages. Creating the checkout on your server? Pass metadata: { ranktape_ref: ranktape.ref() }.',
    },
    parse(b: J, _h, now) {
      const d: J = b?.data ?? {};
      const cur = String(d.currency || 'usd').toUpperCase();
      const at = Date.parse(d.created_at) || now;
      if (b?.type === 'order.paid') {
        const total = d.total_amount ?? d.amount;
        if (!total) return [];
        return [
          {
            kind: d.billing_reason === 'subscription_cycle' ? 'renewal' : 'payment',
            txId: `order:${d.id}`,
            returnIds: d.checkout_id ? [String(d.checkout_id)] : undefined,
            amount: minorToMajor(total, cur),
            currency: cur,
            at,
            customerId: str(d.customer_id),
            email: d.customer?.email,
            ref: meta(d.metadata) ?? ourReference(d.metadata?.reference_id) ?? meta(d.customer?.metadata),
            subscriptionId: str(d.subscription_id),
            product: d.product?.name,
          },
        ];
      }
      if (b?.type === 'order.refunded' && d.refunded_amount) {
        return [
          {
            kind: 'refund',
            txId: `refund:${d.id}:${d.refunded_amount}`,
            amount: minorToMajor(d.refunded_amount, cur),
            currency: cur,
            at,
            customerId: str(d.customer_id),
            ref: meta(d.metadata),
            originalTxIds: [`order:${d.id}`],
            cumulative: true,
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'dodo',
    name: 'Dodo Payments',
    verify: (h, raw, secret, now) => verifyStandardWebhook(h, raw, secret, now),
    sign: signAs.standardWebhook,
    signedBy: 'webhook-signature',
    eventOf: (b) => str((b as J)?.type),
    setup: {
      events: ['payment.succeeded', 'refund.succeeded'],
      secretLabel: 'Webhook secret (whsec_…)',
      refHow:
        'Nothing to add for payment links and checkout sessions opened from your pages: the tag sees which checkout somebody leaves for. With a checkout that opens inside your page, pass metadata: { ranktape_ref: ranktape.ref() } when you create the session.',
    },
    parse(b: J, _h, now) {
      const d: J = b?.data ?? {};
      const cur = String(d.currency || 'USD').toUpperCase();
      const at = Date.parse(b?.timestamp ?? d.created_at) || now;
      if (b?.type === 'payment.succeeded') {
        const total = d.total_amount ?? d.amount;
        if (!total) return [];
        return [
          {
            kind: 'payment',
            txId: `pay:${d.payment_id}`,
            returnIds: d.checkout_session_id ? [String(d.checkout_session_id)] : undefined,
            amount: minorToMajor(total, cur),
            currency: cur,
            at,
            customerId: str(d.customer?.customer_id),
            email: d.customer?.email,
            ref: meta(d.metadata),
            subscriptionId: str(d.subscription_id),
          },
        ];
      }
      if (b?.type === 'refund.succeeded') {
        return [
          {
            kind: 'refund',
            txId: `refund:${d.refund_id}`,
            amount: minorToMajor(d.amount ?? 0, cur),
            currency: cur,
            at,
            customerId: str(d.customer?.customer_id),
            ref: meta(d.metadata),
            originalTxIds: ids(str(d.payment_id) && `pay:${d.payment_id}`),
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'cashfree',
    name: 'Cashfree',
    verify: (h, raw, secret, now) =>
      verifyCashfree(h.get('x-webhook-signature'), h.get('x-webhook-timestamp'), raw, secret, now),
    sign: signAs.cashfree,
    signedBy: 'x-webhook-signature',
    eventOf: (b) => str((b as J)?.type),
    setup: {
      events: ['PAYMENT_SUCCESS_WEBHOOK', 'REFUND_STATUS_WEBHOOK'],
      secretLabel: 'Client secret',
      refHow: 'Add order_tags: { ranktape_ref: ranktape.ref() } when you create the order.',
    },
    parse(b: J, _h, now) {
      const d: J = b?.data ?? {};
      const at = Date.parse(b?.event_time) || now;
      if (b?.type === 'PAYMENT_SUCCESS_WEBHOOK' && d.payment?.payment_status === 'SUCCESS') {
        const cur = String(d.payment.payment_currency || d.order?.order_currency || 'INR').toUpperCase();
        return [
          {
            kind: 'payment',
            txId: `pay:${d.payment.cf_payment_id}`,
            returnIds: d.order?.order_id ? [String(d.order.order_id)] : undefined,
            amount: Number(d.payment.payment_amount) || 0,
            currency: cur,
            at,
            customerId: str(d.customer_details?.customer_id),
            email: d.customer_details?.customer_email,
            ref: meta(d.order?.order_tags),
          },
        ];
      }
      if (b?.type === 'REFUND_STATUS_WEBHOOK' && d.refund?.refund_status === 'SUCCESS') {
        const cur = String(d.refund.refund_currency || 'INR').toUpperCase();
        return [
          {
            kind: 'refund',
            txId: `refund:${d.refund.refund_id ?? d.refund.cf_refund_id}`,
            amount: Number(d.refund.refund_amount) || 0,
            currency: cur,
            at,
            originalTxIds: ids(str(d.refund.cf_payment_id) && `pay:${d.refund.cf_payment_id}`),
          },
        ];
      }
      return [];
    },
  },
  {
    id: 'shopify',
    name: 'Shopify',
    verify: (h, raw, secret) => verifyHmacBase64(h.get('x-shopify-hmac-sha256'), raw, secret),
    sign: (raw, secret) => ({ 'x-shopify-hmac-sha256': hmac(secret, raw, 'base64') }),
    signedBy: 'x-shopify-hmac-sha256',
    eventOf: (_b, h) => h.get('x-shopify-topic') ?? undefined,
    setup: {
      events: ['orders/paid', 'refunds/create'],
      secretLabel: 'Webhook signing secret',
      refHow:
        'Nothing to do: with the RankTape tag in your theme, each order names the visit it came from. Without it, Shopify still sends the landing page and referrer.',
    },
    parse(b: J, h, now) {
      const topic = h.get('x-shopify-topic');
      if (topic === 'orders/paid') {
        const cur = String(b.currency || 'USD').toUpperCase();
        const attr = (b.note_attributes ?? []).find((a: J) => a?.name === 'omh_ref')?.value;
        return [
          {
            kind: 'payment',
            txId: `order:${b.id}`,
            amount: Number(b.total_price) || 0,
            currency: cur,
            at: Date.parse(b.processed_at || b.created_at) || now,
            customerId: str(b.customer?.id),
            email: b.email ?? b.customer?.email,
            ref: refFrom(attr),
            landingUrl: b.landing_site,
            referrer: b.referring_site,
            product: b.line_items?.[0]?.title,
          },
        ];
      }
      if (topic === 'refunds/create') {
        return (b.transactions ?? [])
          .filter((t: J) => t.kind === 'refund' && t.status === 'success')
          .map((t: J) => ({
            kind: 'refund' as const,
            txId: `refund:${t.id}`,
            amount: Number(t.amount) || 0,
            currency: String(t.currency || 'USD').toUpperCase(),
            at: Date.parse(t.processed_at || t.created_at) || now,
            originalTxIds: ids(str(b.order_id) && `order:${b.order_id}`),
          }));
      }
      return [];
    },
  },
  {
    id: 'woocommerce',
    name: 'WooCommerce',
    verify: (h, raw, secret) => verifyHmacBase64(h.get('x-wc-webhook-signature'), raw, secret),
    sign: (raw, secret) => ({ 'x-wc-webhook-signature': hmac(secret, raw, 'base64') }),
    signedBy: 'x-wc-webhook-signature',
    eventOf: (_b, h) => h.get('x-wc-webhook-topic') ?? undefined,
    setup: {
      events: ['Order updated'],
      alsoRead: ['order.updated', 'order.created'],
      secretLabel: 'Webhook secret',
      refHow: 'Install the RankTape WordPress plugin: it saves omh_ref on every order automatically.',
    },
    parse(b: J, _h, now) {
      if (!b || typeof b !== 'object' || !b.id) return [];
      const cur = String(b.currency || 'USD').toUpperCase();
      const out: PaymentEvent[] = [];
      if (b.status === 'processing' || b.status === 'completed') {
        const ref = refFrom((b.meta_data ?? []).find((m: J) => m?.key === 'omh_ref' || m?.key === '_omh_ref')?.value);
        out.push({
          kind: 'payment',
          txId: `order:${b.id}`,
          amount: Number(b.total) || 0,
          currency: cur,
          at: Date.parse(b.date_paid_gmt ? b.date_paid_gmt + 'Z' : b.date_created_gmt + 'Z') || now,
          customerId: b.customer_id ? String(b.customer_id) : undefined,
          email: b.billing?.email,
          ref,
          product: b.line_items?.[0]?.name,
        });
      }
      for (const r of b.refunds ?? []) {
        out.push({
          kind: 'refund',
          txId: `refund:${r.id}`,
          amount: Math.abs(Number(r.total)) || 0,
          currency: cur,
          at: now,
          originalTxIds: [`order:${b.id}`],
        });
      }
      return out;
    },
  },
];

export function providerById(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export function looksLikeApiKey(value: string): boolean {
  return /^(sk|rk|pk)_(live|test)_|^rzp_(live|test)_|^pdl_(live|sdbx)_apikey|^polar_(oat|pat)_|^cfsk_|^shp(at|ca|pa)_|^c[ks]_[0-9a-f]{40}$|^eyJ[\w-]+\.eyJ/.test(
    value.trim(),
  );
}

export function isTestEvent(providerId: string, b: unknown): boolean {
  if (!b || typeof b !== 'object') return false;
  const o = b as J;
  switch (providerId) {
    case 'stripe':
      return o.livemode === false;
    case 'lemonsqueezy':
      return o.meta?.test_mode === true;
    case 'shopify':
      return o.test === true;
    default:
      return false;
  }
}

export const OWNER_CHOSEN_SECRET = new Set(['razorpay', 'lemonsqueezy', 'woocommerce']);

export const TEST_SECRET_WE_MAKE = new Set(['razorpay']);

export function readsEvent(p: Provider, event: string | undefined): boolean {
  if (!event) return true;
  const e = event.toLowerCase();
  return [...p.setup.events, ...(p.setup.alsoRead ?? [])].some((x) => x.toLowerCase() === e);
}
