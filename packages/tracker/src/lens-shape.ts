/**
 * The Owner Lens's words and shapes, apart from the drawing (lens.ts) so they can be tested without a
 * browser. Nothing here touches the page.
 */

export type LensPeriod = 'today' | '7d' | '30d';
export const LENS_PERIODS: Array<[LensPeriod, string]> = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
];

/** The token and the dates from the address the dashboard opened (#rt-lens=<token>&rt-p=7d). */
export function readLensHash(hash: string): { token: string; period: LensPeriod } | null {
  const t = /[#&]rt-lens=([\w.-]{20,200})/.exec(hash);
  if (!t) return null;
  const p = /[#&]rt-p=(today|7d|30d)\b/.exec(hash);
  return { token: t[1]!, period: (p?.[1] as LensPeriod | undefined) ?? '30d' };
}

/** When a lens token ends (ms), read from the token itself (site.user.end.signature). 0 when it can't be read. */
export function lensEnd(token: string): number {
  const end = token.split('.')[2];
  const t = end && /^[0-9a-z]{1,10}$/.test(end) ? parseInt(end, 36) * 1000 : 0;
  return Number.isFinite(t) ? t : 0;
}

/**
 * Where the lens reads its numbers: next to where the tracker sends visits. Our address: /api/lens/<token>. A
 * customer's own tracking address (…/<code>/e): …/<code>/l?t=<token>, which only answers for that address's
 * own site.
 */
export function lensDataUrl(api: string, token: string): string {
  if (/\/api\/event$/.test(api)) return api.replace(/\/api\/event$/, '/api/lens/') + encodeURIComponent(token);
  if (/\/e$/.test(api)) return api.replace(/\/e$/, '/l') + '?t=' + encodeURIComponent(token);
  return '';
}

export function reachAt(reached: number[], frac: number): number {
  if (!reached.length) return 0;
  const x = Math.max(0, Math.min(1, frac)) * (reached.length - 1);
  const i = Math.floor(x);
  const a = reached[i] ?? 0;
  const b = reached[Math.min(reached.length - 1, i + 1)] ?? a;
  return a + (b - a) * (x - i);
}

/** "7 in 10 get this far": one short sentence, and never a precision the numbers don't have. */
export function reachWords(pct: number, views: number): string {
  if (views < 10) return 'Too few visits to tell';
  if (pct >= 99.5) return 'Everyone sees this';
  const n = Math.round(pct / 10);
  if (n >= 10) return 'Almost everyone gets this far';
  if (n <= 0) return 'Almost nobody gets this far';
  return `${n} in 10 get this far`;
}

/** The first thing an owner asks: are people staying? Small numbers stay counts, as on the Watch screen. */
export function leftWords(views: number, exits: number): { big: string; rest: string } {
  if (views < 20) return { big: `${exits} of ${views}`, rest: 'left your site from here' };
  return { big: `${Math.round((exits / views) * 100)}%`, rest: 'left your site from here' };
}

/** Where people who left stopped, tenth by tenth: only the tenths someone left from, and which one most did. */
export function leaveMarks(left: number[]): { marks: Array<{ t: number; n: number; share: number }>; most: number } {
  const max = Math.max(0, ...left);
  if (!max) return { marks: [], most: -1 };
  const marks = left.map((n, t) => ({ t, n, share: n / max })).filter((m) => m.n > 0);
  return { marks, most: left.indexOf(max) };
}

export function count(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(Math.round(n / 100) / 10).toString()}k`;
  return String(Math.round(n));
}

export function people(n: number): string {
  return `${count(n)} ${n === 1 ? 'person' : 'people'}`;
}

export function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: Math.abs(amount) >= 100 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${Math.round(amount * 100) / 100} ${currency}`;
  }
}

/** One clicked thing in plain words: its own name, or what kind of thing it is. Never a line of code. */
export function thingName(label: string, selector: string): string {
  if (label) return label;
  const tail = (selector.split(' > ').pop() ?? '').toLowerCase();
  if (/^h[1-6]/.test(tail)) return 'A headline';
  if (/^(img|picture|svg)/.test(tail)) return 'An image';
  if (/^a\b/.test(tail)) return 'A link';
  if (/^button/.test(tail)) return 'A button';
  if (/^(input|textarea|select)/.test(tail)) return 'A form field';
  if (/^nav/.test(tail)) return 'The menu';
  return 'This spot';
}

/** The words under a dot: how many clicks, and the ones that went wrong. */
export function clickWords(e: { clicks: number; rage: number; dead: number }): string {
  const parts = [`${count(e.clicks)} ${e.clicks === 1 ? 'click' : 'clicks'}`];
  if (e.rage) parts.push(`${count(e.rage)} angry`);
  if (e.dead) parts.push(`${count(e.dead)} did nothing`);
  return parts.join(' · ');
}
