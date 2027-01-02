import { config } from '../config';
import { db } from '../db/app';
import { tell } from '../lib/fellback';

/** Approximate euro rates: a fallback only (offline, or currencies the ECB doesn't cover). */
const FALLBACK: Record<string, number> = {
  EUR: 1,
  USD: 1.1,
  INR: 100,
  GBP: 0.86,
  JPY: 165,
  AUD: 1.75,
  CAD: 1.55,
  SGD: 1.5,
  CHF: 0.94,
  CNY: 8.3,
  BRL: 6.2,
  ZAR: 20.5,
  MXN: 21,
  IDR: 18500,
  MYR: 5,
  PHP: 64,
  THB: 39,
  KRW: 1550,
  SEK: 11.2,
  NOK: 11.8,
  DKK: 7.46,
  PLN: 4.3,
  CZK: 25,
  HUF: 400,
  TRY: 45,
  ILS: 4.1,
  NZD: 1.9,
  HKD: 8.6,
  RON: 5,
  BGN: 1.9558,
  ISK: 150,
  // Not published by the ECB (approximate):
  AED: 4.04,
  SAR: 4.13,
  QAR: 4.0,
  KWD: 0.34,
  BHD: 0.41,
  OMR: 0.42,
  NGN: 1650,
  PKR: 310,
  BDT: 132,
  KES: 142,
  EGP: 54,
  VND: 28500,
  LKR: 330,
  NPR: 160,
  UAH: 46,
  ARS: 1300,
  CLP: 1050,
  COP: 4500,
  PEN: 4.1,
  TWD: 35,
  GHS: 17,
  MAD: 10.8,
  JOD: 0.78,
  TND: 3.4,
};

let latest: { day: string; rates: Record<string, number> } | null = null;

/** The newest saved rates, read once at start-up. */
export async function loadRates(): Promise<void> {
  const row = await db.get<{ day: string; rates: string }>('SELECT day, rates FROM fx_rates ORDER BY day DESC LIMIT 1');
  if (row) latest = { day: row.day, rates: JSON.parse(row.rates) };
}

function parseEcbXml(xml: string): { day: string; rates: Record<string, number> } | null {
  const day = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  if (!day) return null;
  const rates: Record<string, number> = { EUR: 1 };
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) rates[m[1]!] = Number(m[2]);
  return Object.keys(rates).length > 5 ? { day, rates } : null;
}

async function refreshRates(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetcher(config.fxUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`the bank answered ${res.status}`);
    const parsed = parseEcbXml(await res.text());
    if (!parsed) throw new Error("the bank's list of rates could not be read");
    await db.run(
      'INSERT INTO fx_rates (day, rates, fetched_at) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET rates = excluded.rates, fetched_at = excluded.fetched_at',
      parsed.day,
      JSON.stringify(parsed.rates),
      Date.now(),
    );
    latest = parsed;
    return true;
  } catch (e) {
    // The rates we already have stay in use; the next try is in 12 hours.
    tell("[fx] reading the day's exchange rates", 'the European Central Bank', e);
    return false;
  }
}

function eurRate(cur: string): { rate: number; approximate: boolean } | null {
  const c = cur.toUpperCase();
  const live = latest?.rates[c];
  if (live) return { rate: live, approximate: false };
  const fb = FALLBACK[c];
  return fb ? { rate: fb, approximate: true } : null;
}

/** Convert an amount between currencies. Unknown currencies are returned unchanged (and flagged). */
export function convert(
  amount: number,
  from: string,
  to: string,
): { amount: number; approximate: boolean; rateDay: string | null } {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t || !amount) return { amount: Math.round(amount * 100) / 100, approximate: false, rateDay: null };
  const a = eurRate(f);
  const b = eurRate(t);
  if (!a || !b) return { amount: Math.round(amount * 100) / 100, approximate: true, rateDay: null };
  return {
    amount: Math.round((amount / a.rate) * b.rate * 100) / 100,
    approximate: a.approximate || b.approximate,
    rateDay: latest?.day ?? null,
  };
}

export function startFxLoop(): () => void {
  if (!latest || latest.day < new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)) void refreshRates();
  const t = setInterval(() => void refreshRates(), 12 * 3_600_000);
  return () => clearInterval(t);
}

/** Currencies whose smallest unit is the whole unit (Stripe/Paddle style "minor units"). */
const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);

export function minorToMajor(amount: number | string, currency: string): number {
  const n = Number(amount) || 0;
  const c = currency.toUpperCase();
  if (ZERO_DECIMAL.has(c)) return n;
  if (THREE_DECIMAL.has(c)) return n / 1000;
  return n / 100;
}
