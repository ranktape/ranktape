import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type PDFKitDocument from 'pdfkit';
import { averageMove, BRAND, countMove, moneyMove, shareMove, WORDMARK, type Move } from '@ranktape/shared';
import type { Site } from '../db/app';
import { localMidnight, localNow, resolvePeriod, type Period } from '../api/period';
import { breakdown, overview, timeseries } from '../api/stats';
import { insights } from '../api/insights';

/**
 * Yesterday on one A4 page, emailed every morning to paying customers (alerts kind "pdf_report").
 *
 * Built like the dashboard, on paper: one sentence first that says how it went, four numbers whose arrows
 * only turn red or green for a change bigger than chance (the same rules as the dashboard, from
 * @ranktape/shared), the last 30 days with yesterday marked, where people came from, what they opened, what
 * AI assistants sent, and one thing worth a look. Colour means one thing each: green is the data, red and
 * green arrows are a real change, and each says it in words too.
 */

// the numbers

interface DayNumbers {
  visitors: number;
  pageviews: number;
  revenue: number;
  orders: number;
  customers: number;
  conversion_rate: number;
  avg_engaged_s: number;
  bounce_rate: number;
}

export interface DailyData {
  domain: string;
  currency: string;
  dateLabel: string;
  /** where "Open your dashboard" goes */
  url: string;
  now: DayNumbers;
  before: DayNumbers;
  /** the 30 days that end with yesterday, oldest first */
  days: Array<{ day: string; visitors: number; revenue: number }>;
  sources: Array<{ name: string; visitors: number; revenue: number }>;
  pages: Array<{ name: string; visitors: number }>;
  ai: { visitors: number; before: number; engines: Array<{ name: string; visitors: number }> };
  insight: { title: string; text: string } | null;
}

const pick = (t: Record<string, unknown>): DayNumbers => ({
  visitors: Number(t.visitors) || 0,
  pageviews: Number(t.pageviews) || 0,
  revenue: Number(t.revenue) || 0,
  orders: Number(t.orders) || 0,
  customers: Number(t.customers) || 0,
  conversion_rate: Number(t.conversion_rate) || 0,
  avg_engaged_s: Number(t.avg_engaged_s) || 0,
  bounce_rate: Number(t.bounce_rate) || 0,
});

/** The 30 local days that end with yesterday. */
function lastThirtyDays(tz: string, now: number): Period {
  const t = localNow(new Date(now), tz);
  return {
    key: 'custom',
    from: localMidnight(t.y, t.m, t.d - 30, tz),
    to: localMidnight(t.y, t.m, t.d, tz),
    prevFrom: localMidnight(t.y, t.m, t.d - 60, tz),
    prevTo: localMidnight(t.y, t.m, t.d - 30, tz),
    interval: 'day',
    tz,
  };
}

export async function gatherDaily(site: Site, url: string, now = Date.now()): Promise<DailyData> {
  const tz = site.timezone;
  const day = resolvePeriod('yesterday', tz, new Date(now));
  const AI = { channel: 'ai_search' };
  const [o, series, sources, pages, ai, engines, found] = await Promise.all([
    overview(site, day, {}),
    timeseries(site, lastThirtyDays(tz, now), {}),
    breakdown(site, day, {}, 'source', 5),
    breakdown(site, day, {}, 'page', 5),
    overview(site, day, AI),
    breakdown(site, day, AI, 'ai_engine', 4),
    insights(site, day, {}).catch((e) => {
      console.error('[pdf] insights', site.domain, (e as Error).message);
      return [];
    }),
  ]);
  const top = found[0];
  return {
    domain: site.domain,
    currency: site.currency,
    dateLabel: new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: tz,
    }).format(new Date(day.from.getTime() + 12 * 3_600_000)),
    url,
    now: pick(o.current),
    before: pick(o.previous),
    days: series.points.map((p) => ({ day: p.bucket, visitors: p.visitors, revenue: p.revenue })),
    sources: sources.map((s) => ({ name: s.name || 'Direct', visitors: s.visitors, revenue: s.revenue })),
    pages: pages.map((p) => ({ name: p.name, visitors: p.visitors })),
    ai: {
      visitors: ai.current.visitors,
      before: ai.previous.visitors,
      engines: engines.filter((e) => e.name).map((e) => ({ name: e.name, visitors: e.visitors })),
    },
    insight: top ? { title: top.title, text: top.fix ? top.fix : top.detail } : null,
  };
}

/** Nothing happened in the 30 days: no page worth sending. */
export const nothingToSay = (d: DailyData): boolean =>
  !d.days.some((x) => x.visitors > 0 || x.revenue !== 0) && !d.now.visitors && !d.now.revenue;

// words

const whole = (n: number) => Math.round(n).toLocaleString('en');
export function count(n: number): string {
  if (Math.abs(n) < 100_000) return whole(n);
  if (Math.abs(n) < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(Math.round(n / 100_000) / 10).toLocaleString('en')}M`;
}
export function money(n: number, cur: string): string {
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: cur,
      maximumFractionDigits: Math.abs(n) >= 1000 || n % 1 === 0 ? 0 : 2,
    }).format(n);
  } catch {
    return `${whole(n)} ${cur}`;
  }
}
const pct = (now: number, before: number) => Math.round((Math.abs(now - before) / before) * 100);
const seconds = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);

/**
 * The first line: how yesterday went, as a person would say it. It only says "more" when the change beat
 * chance.
 */
export function story(d: DailyData): string {
  const { now, before } = d;
  if (!now.visitors && !now.revenue) return 'Nobody visited yesterday.';
  const people = now.visitors === 1 ? '1 person visited' : `${whole(now.visitors)} people visited`;
  const move = countMove(now.visitors, before.visitors);
  let line =
    move === 'same' || !before.visitors
      ? `${people} yesterday${before.visitors ? ', about as many as the day before' : ''}.`
      : `${people} yesterday, ${pct(now.visitors, before.visitors)}% ${move === 'up' ? 'more' : 'fewer'} than the day before.`;
  if (now.customers > 0 && now.revenue > 0)
    line += ` ${now.customers === 1 ? '1 person' : `${whole(now.customers)} people`} bought, for ${money(now.revenue, d.currency)}.`;
  else if (d.ai.visitors > 0)
    line += ` AI assistants sent ${d.ai.visitors === 1 ? '1 of them' : whole(d.ai.visitors)}.`;
  return line;
}

interface Tile {
  label: string;
  value: string;
  move: Move | 'none';
  change: string;
}

/** Four numbers. A site that sells shows money; one that doesn't shows how people read it. */
export function tiles(d: DailyData): Tile[] {
  const { now, before } = d;
  const sells = d.days.some((x) => x.revenue > 0) || now.revenue > 0 || before.revenue > 0;
  const countTile = (label: string, a: number, b: number): Tile => {
    const move = countMove(a, b);
    return { label, value: count(a), move: b || a ? move : 'none', change: !b ? (a ? 'new' : '') : `${pct(a, b)}%` };
  };
  const visitors = countTile('Visitors', now.visitors, before.visitors);
  if (sells) {
    const m = moneyMove(now, before);
    const conv = shareMove(now.conversion_rate, now.visitors, before.conversion_rate, before.visitors);
    const pts = Math.round(Math.abs(now.conversion_rate - before.conversion_rate) * 10) / 10;
    return [
      visitors,
      {
        label: 'Revenue',
        value: money(now.revenue, d.currency),
        move: m,
        change: before.revenue > 0 ? `${pct(now.revenue, before.revenue)}%` : '',
      },
      countTile('Sales', now.orders, before.orders),
      {
        label: 'Bought',
        value: `${now.conversion_rate}%`,
        move: now.visitors && before.visitors ? conv : 'none',
        change: `${pts} pts`,
      },
    ];
  }
  const pages = now.visitors ? Math.round((now.pageviews / now.visitors) * 10) / 10 : 0;
  const pagesBefore = before.visitors ? Math.round((before.pageviews / before.visitors) * 10) / 10 : 0;
  return [
    visitors,
    countTile('Pages opened', now.pageviews, before.pageviews),
    {
      label: 'Pages a visitor',
      value: String(pages),
      move: pages && pagesBefore ? averageMove(pages, now.visitors, pagesBefore, before.visitors) : 'none',
      change: pagesBefore ? `${pct(pages, pagesBefore)}%` : '',
    },
    {
      label: 'Time on site',
      value: now.avg_engaged_s ? seconds(now.avg_engaged_s) : '–',
      move:
        now.avg_engaged_s && before.avg_engaged_s
          ? averageMove(now.avg_engaged_s, now.visitors, before.avg_engaged_s, before.visitors)
          : 'none',
      change: before.avg_engaged_s ? `${pct(now.avg_engaged_s, before.avg_engaged_s)}%` : '',
    },
  ];
}

// drawing

type PdfMaker = typeof PDFKitDocument;
let Maker: PdfMaker | null = null;

// The dashboard's own colours (apps/dashboard/src/styles.css, light theme).
const PAGE = '#f5f5f3';
const CARD = '#ffffff';
const INK = '#0b0d0c';
const INK_2 = '#2f3331';
const MUTED = '#565b58';
const FAINT = '#8a908c';
const RULE = '#e6e8e5';
const TRACK = '#edf1f6';
// One meaning per colour, as on every screen: blue for people, gold for money.
const D1 = '#2b6fd6';
const D1_STRONG = '#1c57b0';
const MONEY = '#33597f';
const MONEY_SOFT = '#bccde2';
const UP = '#157347';
const DOWN = '#c8352b';
/** The one coloured card: a pale mist blue, as on the dashboard. */
const MIST = '#e7eef7';
const INVERT = '#0e1412';
const ON_INVERT = '#f2f5f3';

const W = 595.28;
const H = 841.89;
const M = 36;
const CW = W - 2 * M;

const FONTS = { r: 'Inter-Regular.ttf', m: 'Inter-Medium.ttf', s: 'Inter-SemiBold.ttf' } as const;
type Weight = keyof typeof FONTS;

/** The three fonts, read once (about 1.2 MB) rather than from disk for every page. */
let fontData: Array<[Weight, Buffer]> | null = null;
function fonts(): Array<[Weight, Buffer]> {
  if (fontData) return fontData;
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
  if (!existsSync(join(dir, FONTS.r))) throw new Error(`The report fonts are missing (${dir}).`);
  fontData = (Object.entries(FONTS) as Array<[Weight, string]>).map(([name, file]) => [
    name,
    readFileSync(join(dir, file)),
  ]);
  return fontData;
}

class Page {
  doc: PDFKit.PDFDocument;
  constructor(title: string) {
    this.doc = new Maker!({
      size: [W, H],
      margin: 0,
      font: null as unknown as string,
      info: { Title: title, Author: 'RankTape', Creator: 'RankTape' },
    });
    for (const [name, data] of fonts()) this.doc.registerFont(name, data);
    this.doc.font('r');
  }

  /** Characters the font can't draw become a dot, so nothing prints as an empty box. */
  private safe(s: string): string {
    const font = (this.doc as unknown as { _font: { font?: { hasGlyphForCodePoint?: (c: number) => boolean } } })._font
      ?.font;
    if (!font?.hasGlyphForCodePoint) return s;
    let out = '';
    for (const ch of s) out += ch === '\n' || font.hasGlyphForCodePoint(ch.codePointAt(0)!) ? ch : '·';
    return out;
  }

  text(
    s: string,
    x: number,
    y: number,
    o: {
      size?: number;
      weight?: Weight;
      color?: string;
      width?: number;
      align?: 'left' | 'right' | 'center';
      lines?: number;
      lineGap?: number;
      tracking?: number;
      link?: string;
      num?: boolean;
    } = {},
  ): number {
    const size = o.size ?? 10;
    this.doc
      .font(o.weight ?? 'r')
      .fontSize(size)
      .fillColor(o.color ?? INK);
    const width = o.width ?? CW;
    const lines = o.lines ?? 1;
    const lineGap = o.lineGap ?? 0;
    const str = lines === 1 ? this.fit(this.safe(s), width, o.tracking) : this.safe(s);
    const height = lines * (size * 1.21 + lineGap);
    this.doc.text(str, x, y, {
      width,
      height,
      ellipsis: true,
      align: o.align,
      lineGap,
      characterSpacing: o.tracking ?? 0,
      link: o.link,
      underline: false,
      lineBreak: lines > 1,
      ...(o.num ? { features: ['tnum'] } : {}),
    } as PDFKit.Mixins.TextOptions);
    return Math.min(height, this.doc.heightOfString(str, { width, lineGap }));
  }

  /** Shorten one line to fit, with an ellipsis. */
  fit(s: string, width: number, tracking = 0): string {
    const w = (t: string) => this.doc.widthOfString(t, { characterSpacing: tracking });
    if (w(s) <= width) return s;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (w(s.slice(0, mid) + '…') <= width) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, lo).trimEnd() + '…';
  }

  width(s: string, size: number, weight: Weight = 'r', num = false): number {
    return this.doc
      .font(weight)
      .fontSize(size)
      .widthOfString(this.safe(s), (num ? { features: ['tnum'] } : {}) as PDFKit.Mixins.TextOptions);
  }

  card(x: number, y: number, w: number, h: number): void {
    this.doc.roundedRect(x, y, w, h, 10).fill(CARD);
  }

  /** A bar whose free end is rounded and whose base end is square, as on the dashboard. */
  bar(x: number, y: number, w: number, h: number, color: string, from: 'left' | 'bottom'): void {
    const r = Math.min(from === 'left' ? h / 2 : w / 2, 3);
    const d = this.doc;
    if (w <= 0 || h <= 0) return;
    if (from === 'left') {
      if (w < r * 2) return void d.rect(x, y, w, h).fill(color);
      d.moveTo(x, y)
        .lineTo(x + w - r, y)
        .quadraticCurveTo(x + w, y, x + w, y + r)
        .lineTo(x + w, y + h - r)
        .quadraticCurveTo(x + w, y + h, x + w - r, y + h)
        .lineTo(x, y + h)
        .closePath()
        .fill(color);
    } else {
      if (h < r * 2) return void d.rect(x, y, w, h).fill(color);
      d.moveTo(x, y + h)
        .lineTo(x, y + r)
        .quadraticCurveTo(x, y, x + r, y)
        .lineTo(x + w - r, y)
        .quadraticCurveTo(x + w, y, x + w, y + r)
        .lineTo(x + w, y + h)
        .closePath()
        .fill(color);
    }
  }

  /** ▲ or ▼, drawn (not a character), so it looks the same in every PDF reader. */
  arrow(x: number, y: number, up: boolean, color: string): void {
    const s = 6.2;
    if (up)
      this.doc
        .moveTo(x, y + s * 0.85)
        .lineTo(x + s / 2, y)
        .lineTo(x + s, y + s * 0.85)
        .closePath()
        .fill(color);
    else
      this.doc
        .moveTo(x, y)
        .lineTo(x + s, y)
        .lineTo(x + s / 2, y + s * 0.85)
        .closePath()
        .fill(color);
  }

  done(): Promise<Uint8Array> {
    return new Promise((ok, fail) => {
      const parts: Buffer[] = [];
      this.doc.on('data', (b: Buffer) => parts.push(b));
      this.doc.on('end', () => ok(new Uint8Array(Buffer.concat(parts))));
      this.doc.on('error', fail);
      this.doc.end();
    });
  }
}

/** Round a top value up to 1, 2 or 5 times a power of ten, for the chart's lines. */
export function niceTop(n: number): number {
  if (n <= 0) return 4;
  if (n <= 10) return Math.max(2, Math.ceil(n / 2) * 2);
  const p = 10 ** Math.floor(Math.log10(n));
  for (const k of [1, 2, 3, 4, 5, 6, 8, 10]) if (k * p >= n) return k * p;
  return 10 * p;
}

const shortDay = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
};

export async function renderDailyPdf(d: DailyData): Promise<Uint8Array> {
  Maker ??= (await import('pdfkit')).default;
  const pg = new Page(`${d.domain}, ${d.dateLabel}`);
  const doc = pg.doc;
  doc.rect(0, 0, W, H).fill(PAGE);

  // The top: the mark, the site, the day.
  let y = M;
  const logo = 20 / 57;
  doc
    .save()
    .translate(M, y + 2.4 * logo)
    .scale(logo);
  doc.path(WORDMARK.front).fill(INK);
  doc.path(WORDMARK.bowl).fill(BRAND.tapePaper);
  doc.restore();
  pg.text('Daily report', M, y + 2, { size: 10, color: MUTED, align: 'right' });
  y += 30;
  pg.text(d.domain, M, y, { size: 24, weight: 's', tracking: -0.4 });
  y += 31;
  pg.text(d.dateLabel, M, y, { size: 11, color: MUTED });
  y += 25;

  // One sentence first.
  y += pg.text(story(d), M, y, { size: 14.5, weight: 'm', lines: 2, lineGap: 3, color: INK }) + 15;

  // Four numbers.
  const gap = 8;
  const tw = (CW - gap * 3) / 4;
  for (const [i, t] of tiles(d).entries()) {
    const x = M + i * (tw + gap);
    pg.card(x, y, tw, 76);
    pg.text(t.label, x + 14, y + 12, { size: 10, color: MUTED, width: tw - 28 });
    pg.text(t.value, x + 14, y + 28, { size: 22, weight: 's', width: tw - 28, tracking: -0.3, num: true });
    if (t.move === 'up' || t.move === 'down') {
      const color = t.move === 'up' ? UP : DOWN;
      pg.arrow(x + 14, y + 59.5, t.move === 'up', color);
      pg.text(`${t.change} ${t.move === 'up' ? 'up' : 'down'}`, x + 24, y + 57, {
        size: 9.5,
        weight: 'm',
        color,
        width: tw - 38,
        num: true,
      });
    } else if (t.move === 'same') {
      pg.text('About the same', x + 14, y + 57, { size: 9.5, color: FAINT, width: tw - 28 });
    } else if (t.change === 'new') {
      pg.text('New', x + 14, y + 57, { size: 9.5, color: FAINT, width: tw - 28 });
    }
  }
  y += 76 + 10;

  // The last 30 days, yesterday marked.
  const sells = d.days.some((x) => x.revenue > 0);
  const ch = sells ? 206 : 172;
  pg.card(M, y, CW, ch);
  pg.text('Visitors, the last 30 days', M + 16, y + 14, { size: 11, weight: 's', width: 260 });
  const n = d.days.length;
  const best = d.days.reduce((b, x, i) => (x.visitors > (d.days[b]?.visitors ?? -1) ? i : b), 0);
  const avg = n ? d.days.reduce((s, x) => s + x.visitors, 0) / n : 0;
  const perDay =
    avg && avg < 1 ? 'Under 1 a day' : `About ${avg < 10 ? Math.round(avg * 10) / 10 : count(Math.round(avg))} a day`;
  pg.text(perDay, M, y + 15, { size: 10, color: MUTED, width: CW - 16, align: 'right', num: true });
  const px = M + 44;
  const pw = CW - 44 - 22;
  const py = y + 42;
  const ph = 92;
  const top = niceTop(Math.max(1, ...d.days.map((x) => x.visitors)));
  for (const k of [0, 0.5, 1]) {
    const ly = py + ph - k * ph;
    doc
      .moveTo(px, ly)
      .lineTo(px + pw, ly)
      .lineWidth(k === 0 ? 0.9 : 0.6)
      .strokeColor(k === 0 ? '#d5d8d4' : RULE)
      .stroke();
    pg.text(count(top * k), M + 8, ly - 5, { size: 9, color: FAINT, width: 30, align: 'right', num: true });
  }
  const step = n > 1 ? pw / (n - 1) : 0;
  const at = (i: number) => ({ x: px + i * step, y: py + ph - (Math.min(d.days[i]!.visitors, top) / top) * ph });
  if (n > 1) {
    doc.moveTo(at(0).x, py + ph);
    for (let i = 0; i < n; i++) doc.lineTo(at(i).x, at(i).y);
    doc
      .lineTo(at(n - 1).x, py + ph)
      .closePath()
      .fillOpacity(0.11)
      .fill(D1)
      .fillOpacity(1);
    doc.moveTo(at(0).x, at(0).y);
    for (let i = 1; i < n; i++) doc.lineTo(at(i).x, at(i).y);
    doc.lineWidth(2).lineJoin('round').lineCap('round').strokeColor(D1).stroke();
  }
  if (n) {
    const last = at(n - 1);
    // The best day gets its number, unless it is yesterday, which always does.
    if (best !== n - 1 && d.days[best]!.visitors > 0) {
      const b = at(best);
      doc.circle(b.x, b.y, 3).fill(D1);
      const label = `Best: ${count(d.days[best]!.visitors)}, ${shortDay(d.days[best]!.day)}`;
      const lw = pg.width(label, 9, 'm', true);
      // Beside the dot, on the side with room, on a card-coloured pill so no line runs through it.
      const right = b.x + 10 + lw < px + pw - 50;
      const lx = right ? b.x + 9 : b.x - 9 - lw;
      const ly = Math.max(y + 34, b.y - 6);
      doc.roundedRect(lx - 4, ly - 3, lw + 8, 16, 8).fill(CARD);
      pg.text(label, lx, ly, { size: 9, weight: 'm', color: INK_2, width: lw + 4, num: true });
    }
    doc.circle(last.x, last.y, 6).fill(CARD);
    doc.circle(last.x, last.y, 4.5).fill(D1_STRONG);
    const label = count(d.days[n - 1]!.visitors);
    const lw = pg.width(label, 10, 's', true);
    const lx = last.x - lw - 2;
    const ly = Math.max(y + 34, last.y - 24);
    doc.roundedRect(lx - 5, ly - 3, lw + 10, 17, 8.5).fill(CARD);
    pg.text(label, lx, ly, { size: 10, weight: 's', width: lw + 4, num: true });
    pg.text(shortDay(d.days[0]!.day), px - 2, py + ph + 7, { size: 9, color: FAINT, width: 80 });
    if (n > 10)
      pg.text(shortDay(d.days[Math.floor((n - 1) / 2)]!.day), px + pw / 2 - 40, py + ph + 7, {
        size: 9,
        color: FAINT,
        width: 80,
        align: 'center',
      });
    pg.text('Yesterday', px + pw - 80 + 6, py + ph + 7, {
      size: 9,
      weight: 'm',
      color: INK_2,
      width: 80,
      align: 'right',
    });
  }
  // Money each day: its own small chart on the same days, never a second scale on the first.
  if (sells && n) {
    const my = py + ph + 38;
    const mh = 22;
    pg.text('Money each day', M + 16, my - 15, { size: 9, color: MUTED, width: 120 });
    const peak = Math.max(...d.days.map((x) => x.revenue));
    const bw = Math.max(2, Math.min(9, step - 2));
    for (let i = 0; i < n; i++) {
      const r = d.days[i]!.revenue;
      const bx = (n > 1 ? px + i * step : px) - bw / 2;
      if (r > 0)
        pg.bar(
          bx,
          my + mh - (r / peak) * mh,
          bw,
          Math.max(1.5, (r / peak) * mh),
          i === n - 1 ? MONEY : MONEY_SOFT,
          'bottom',
        );
      else doc.rect(bx, my + mh - 1, bw, 1).fill(RULE);
    }
    pg.text(`Most in a day: ${money(peak, d.currency)}`, M, my - 15, {
      size: 9,
      color: FAINT,
      width: CW - 16,
      align: 'right',
      num: true,
    });
  }
  y += ch + 10;

  // Where people came from, and what they opened.
  const half = (CW - 12) / 2;
  const rowsShown = Math.max(1, Math.min(5, Math.max(d.sources.length, d.pages.length)));
  const listH = 39 + rowsShown * 22 + 8;
  const list = (
    x: number,
    title: string,
    rows: Array<{ name: string; value: number; extra?: string }>,
    empty: string,
  ) => {
    pg.card(x, y, half, listH);
    pg.text(title, x + 16, y + 14, { size: 11, weight: 's', width: half - 32 });
    if (!rows.length)
      return void pg.text(empty, x + 16, y + 44, { size: 10, color: MUTED, width: half - 32, lines: 3, lineGap: 2 });
    const most = Math.max(1, ...rows.map((r) => r.value));
    rows.slice(0, 5).forEach((r, i) => {
      const ry = y + 39 + i * 22;
      const val = count(r.value) + (r.extra ? `  ·  ${r.extra}` : '');
      const vw = pg.width(val, 10, 'm', true);
      pg.text(r.name, x + 16, ry, { size: 10, color: INK, width: half - 32 - vw - 10 });
      pg.text(val, x + 16, ry, { size: 10, weight: 'm', width: half - 32, align: 'right', num: true });
      doc.roundedRect(x + 16, ry + 14, half - 32, 4, 2).fill(TRACK);
      pg.bar(x + 16, ry + 14, Math.max(3, ((half - 32) * r.value) / most), 4, D1, 'left');
    });
  };
  list(
    M,
    'Where they came from',
    d.sources.map((s) => ({
      name: s.name,
      value: s.visitors,
      extra: s.revenue > 0 ? money(s.revenue, d.currency) : undefined,
    })),
    'No visits yesterday.',
  );
  list(
    M + half + 12,
    'What they opened',
    d.pages.map((p) => ({ name: p.name, value: p.visitors })),
    'No pages opened yesterday.',
  );
  y += listH + 10;

  // What AI assistants sent, and one thing worth a look.
  doc.font('m').fontSize(10.5);
  const titleH = d.insight
    ? Math.min(2 * 14.2, doc.heightOfString(d.insight.title, { width: half - 32, lineGap: 1.5 }))
    : 0;
  doc.font('r').fontSize(9.5);
  const adviceH = d.insight ? doc.heightOfString(d.insight.text, { width: half - 32, lineGap: 2 }) : 0;
  const need = Math.max(d.ai.visitors ? 108 : 92, d.insight ? 48 + titleH + adviceH + 14 : 80);
  const lowH = Math.min(H - y - M - 44, need);
  pg.card(M, y, half, lowH);
  pg.text('Sent by AI assistants', M + 16, y + 14, { size: 11, weight: 's', width: half - 32 });
  if (d.ai.visitors) {
    pg.text(count(d.ai.visitors), M + 16, y + 33, { size: 22, weight: 's', width: 90, num: true });
    const move = countMove(d.ai.visitors, d.ai.before);
    const word = d.ai.before
      ? move === 'same'
        ? 'about as many as the day before'
        : `${pct(d.ai.visitors, d.ai.before)}% ${move === 'up' ? 'more' : 'fewer'} than the day before`
      : 'none the day before';
    pg.text(word, M + 16, y + 61, { size: 9.5, color: MUTED, width: half - 32 });
    pg.text(d.ai.engines.map((e) => `${e.name} ${count(e.visitors)}`).join('   ·   '), M + 16, y + 79, {
      size: 10,
      color: INK_2,
      width: half - 32,
      lines: 1,
    });
  } else {
    pg.text(
      'None yesterday. When ChatGPT, Perplexity, Claude or Gemini send someone, they show up here.',
      M + 16,
      y + 38,
      { size: 10, color: MUTED, width: half - 32, lines: 3, lineGap: 2 },
    );
  }
  const ix = M + half + 12;
  doc.roundedRect(ix, y, half, lowH, 10).fill(MIST);
  pg.text('Worth a look', ix + 16, y + 14, { size: 11, weight: 's', width: half - 32 });
  if (d.insight) {
    const th = pg.text(d.insight.title, ix + 16, y + 34, {
      size: 10.5,
      weight: 'm',
      width: half - 32,
      lines: 2,
      lineGap: 1.5,
    });
    pg.text(d.insight.text, ix + 16, y + 40 + th, {
      size: 9.5,
      color: INK_2,
      width: half - 32,
      lines: Math.max(1, Math.floor((lowH - 48 - th) / 13.5)),
      lineGap: 2,
    });
  } else {
    pg.text('Nothing stood out yesterday. That is good news too.', ix + 16, y + 38, {
      size: 10,
      color: INK_2,
      width: half - 32,
      lines: 2,
      lineGap: 2,
    });
  }

  // The way back to the dashboard.
  const fy = H - M - 28;
  const label = 'Open your dashboard';
  const bw = pg.width(label, 10.5, 's') + 28;
  doc.roundedRect(M, fy, bw, 30, 15).fill(INVERT);
  pg.text(label, M, fy + 9, { size: 10.5, weight: 's', color: ON_INVERT, width: bw, align: 'center' });
  doc.link(M, fy, bw, 30, d.url);
  pg.text('Sent each morning. Switch it off in Alerts.', M + bw + 14, fy + 9.5, {
    size: 9.5,
    color: FAINT,
    width: CW - bw - 14,
    align: 'right',
  });

  return pg.done();
}
