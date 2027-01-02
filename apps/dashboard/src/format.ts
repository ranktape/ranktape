import { CHANNEL_LABELS, type Channel } from '@ranktape/shared';

export function compact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) < 10_000) return Math.round(n).toLocaleString('en-US');
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function money(n: number, currency: string, opts: { compact?: boolean } = {}): string {
  const big = Math.abs(n) >= 10_000;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      notation: opts.compact && big ? 'compact' : 'standard',
      maximumFractionDigits: n !== 0 && Math.abs(n) < 100 && !Number.isInteger(n) ? 2 : 0,
    }).format(n);
  } catch {
    return `${compact(n)} ${currency}`;
  }
}

export function duration(s: number): string {
  if (!Number.isFinite(s) || s <= 0) return '0s';
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
  }
  const h = Math.floor(s / 3600);
  return `${h}h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}m`;
}

export const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

export const channelLabel = (c: string) => CHANNEL_LABELS[c as Channel] ?? (c || 'Unknown');

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
export function countryName(code: string): string {
  if (!code || code === '??') return 'Unknown';
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}
/** "just now", "3 min ago", "2 h ago", "4 Mar" */
export function timeAgo(t: number | string | null | undefined, now = Date.now()): string {
  if (t === null || t === undefined || t === '') return 'never';
  const ms = typeof t === 'number' ? t : parseTime(t);
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return shortDate(ms);
}

/** The same where every row says it: "now", "5m", "3h", "2d". */
export function agoShort(t: number | string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - (typeof t === 'number' ? t : parseTime(t))) / 1000));
  return s < 60
    ? 'now'
    : s < 3600
      ? `${Math.floor(s / 60)}m`
      : s < 86_400
        ? `${Math.floor(s / 3600)}h`
        : `${Math.floor(s / 86_400)}d`;
}

export function parseTime(t: string): number {
  if (/^\d{4}-\d{2}-\d{2} /.test(t)) return Date.parse(t.replace(' ', 'T') + 'Z');
  return Date.parse(t);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ''}`;
}
export function dateTime(ms: number | string): string {
  const v = typeof ms === 'number' ? ms : parseTime(ms);
  return new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function clock(ms: number | string): string {
  const v = typeof ms === 'number' ? ms : parseTime(ms);
  return new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${compact(n)} ${n === 1 ? one : many}`;
}

export const DIM_LABELS: Record<string, string> = {
  channel: 'Channel',
  source: 'Source',
  ai_engine: 'AI engine',
  referrer_host: 'Referrer',
  utm_source: 'UTM source',
  utm_medium: 'UTM medium',
  utm_campaign: 'Campaign',
  utm_content: 'UTM content',
  utm_term: 'UTM term',
  link_id: 'Tracked link',
  entry_path: 'Landing page',
  hostname: 'Hostname',
  country: 'Country',
  region: 'Region',
  city: 'City',
  device: 'Device',
  browser: 'Browser',
  os: 'OS',
  page: 'Visited page',
  event: 'Did event',
  goal: 'Completed goal',
};

export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}
export function deviceLabel(d: string): string {
  return d ? d[0]!.toUpperCase() + d.slice(1) : 'Unknown';
}

/** Show a URL without the protocol and trailing slash. */
export function prettyUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/** "42%", or "1 of 2" when there are too few visits for a percentage to mean anything. */
export function visitShare(n: number, percent: number, total: number, few: boolean): string {
  return few ? `${compact(n)} of ${compact(total)}` : `${percent}%`;
}

/** Fewer visitors than this and a share is shown as a count (the server's VERDICT_MIN_VISITS, api/stats.ts). */
export const FEW_VISITORS = 20;

/**
 * "2 of 3" when there are under 20 visitors (1 of 3 people is "33%", which claims more than it knows); else
 * nothing.
 */
export function countWhenFew(
  n: number | undefined,
  total: number | undefined,
  visitors: number | undefined,
): string | undefined {
  return visitors !== undefined && visitors < FEW_VISITORS ? `${compact(n ?? 0)} of ${compact(total ?? 0)}` : undefined;
}

/**
 * Under how many times a goal happened: the people behind it, whose share the percent is. "4,913" over "46.6%
 * of visitors" read like a sum gone wrong, because one counted times and the other people.
 */
export function goalBy(times: number, people: number, percent: number): string {
  if (!people) return times === 1 ? 'time' : 'times';
  const share = percent > 0 ? `${percent}%` : 'under 0.1%';
  if (people === times) return `${people === 1 ? 'person' : 'people'}, ${share} of visitors`;
  return `times, by ${plural(people, 'person', 'people')} (${share})`;
}
