import { hmac, safeEqual } from '../lib/crypto';

/**
 * Webhook signature checks for every payment provider we support. Each one proves the request really came
 * from the provider (not from someone faking sales). All comparisons are constant-time.
 */
const TOLERANCE_S = 300;

function fresh(tsSeconds: number, now: number, tolerance = TOLERANCE_S): boolean {
  return isFinite(tsSeconds) && Math.abs(now / 1000 - tsSeconds) <= tolerance;
}

/** "whsec_<base64>" secrets are base64 bytes; other secrets (Polar) are used as plain text. */
const standardKey = (secret: string): Buffer =>
  secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');

/** Standard Webhooks (Polar, Dodo Payments): webhook-id / webhook-timestamp / webhook-signature. */
export function verifyStandardWebhook(headers: Headers, raw: string, secret: string, now = Date.now()): boolean {
  const id = headers.get('webhook-id');
  const ts = headers.get('webhook-timestamp');
  const sigs = headers.get('webhook-signature');
  if (!id || !ts || !sigs || !fresh(Number(ts), now)) return false;
  const expected = hmac(standardKey(secret), `${id}.${ts}.${raw}`, 'base64');
  return sigs.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    return version === 'v1' && Boolean(sig) && safeEqual(sig!, expected);
  });
}

/** Stripe: "Stripe-Signature: t=…,v1=…" over "<t>.<body>", hex. */
export function verifyStripe(header: string | null, raw: string, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('=') as [string, string]);
  const t = parts.find(([k]) => k === 't')?.[1];
  const v1 = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !v1.length || !fresh(Number(t), now)) return false;
  const expected = hmac(secret, `${t}.${raw}`, 'hex');
  return v1.some((sig) => safeEqual(sig, expected));
}

/** Paddle Billing: "Paddle-Signature: ts=…;h1=…" over "<ts>:<body>", hex. */
export function verifyPaddle(header: string | null, raw: string, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = header.split(';').map((p) => p.trim().split('=') as [string, string]);
  const ts = parts.find(([k]) => k === 'ts')?.[1];
  const h1 = parts.filter(([k]) => k === 'h1').map(([, v]) => v);
  if (!ts || !h1.length || !fresh(Number(ts), now)) return false;
  const expected = hmac(secret, `${ts}:${raw}`, 'hex');
  return h1.some((sig) => safeEqual(sig, expected));
}

/** Razorpay (X-Razorpay-Signature) and Lemon Squeezy (X-Signature): hex HMAC of the raw body. */
export function verifyHmacHex(sig: string | null, raw: string, secret: string): boolean {
  return Boolean(sig) && safeEqual(sig!.trim().toLowerCase(), hmac(secret, raw, 'hex'));
}

/** Shopify (X-Shopify-Hmac-Sha256) and WooCommerce (X-WC-Webhook-Signature): base64 HMAC of the raw body. */
export function verifyHmacBase64(sig: string | null, raw: string, secret: string): boolean {
  return Boolean(sig) && safeEqual(sig!.trim(), hmac(secret, raw, 'base64'));
}

/** Cashfree: base64 HMAC of "<x-webhook-timestamp><body>". */
export function verifyCashfree(
  sig: string | null,
  ts: string | null,
  raw: string,
  secret: string,
  now = Date.now(),
): boolean {
  if (!sig || !ts) return false;
  // Cashfree sends milliseconds; accept seconds too.
  const n = Number(ts);
  if (!fresh(n > 1e12 ? n / 1000 : n, now, 600)) return false;
  return safeEqual(sig.trim(), hmac(secret, ts + raw, 'base64'));
}

export const signAs = {
  standardWebhook(raw: string, secret: string, now: number): Record<string, string> {
    const ts = Math.floor(now / 1000);
    const id = `rt_check_${now}`;
    return {
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${hmac(standardKey(secret), `${id}.${ts}.${raw}`, 'base64')}`,
    };
  },
  stripe(raw: string, secret: string, now: number): string {
    const ts = Math.floor(now / 1000);
    return `t=${ts},v1=${hmac(secret, `${ts}.${raw}`, 'hex')}`;
  },
  paddle(raw: string, secret: string, now: number): string {
    const ts = Math.floor(now / 1000);
    return `ts=${ts};h1=${hmac(secret, `${ts}:${raw}`, 'hex')}`;
  },
  cashfree(raw: string, secret: string, now: number): Record<string, string> {
    return { 'x-webhook-timestamp': String(now), 'x-webhook-signature': hmac(secret, String(now) + raw, 'base64') };
  },
};
