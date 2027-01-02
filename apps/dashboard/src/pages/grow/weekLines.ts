/**
 * The plain parts of This week (Week.tsx, WeekPictures.tsx draw it): dates and lines, without a browser, so
 * they can be tested.
 */

const DAY = 86_400_000;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Days since 1970 of a YYYY-MM-DD: a day apart is always one, whatever the clocks do. */
export const dayNo = (d: string): number => Math.round(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / DAY);
const dateOf = (n: number): Date => new Date(n * DAY);

export function mondayOf(week: string): number {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return NaN;
  const jan4 = dayNo(`${m[1]}-01-04`);
  const monday = jan4 - ((dateOf(jan4).getUTCDay() + 6) % 7);
  return monday + (Number(m[2]) - 1) * 7;
}

/** "21–27 December", "28 December – 3 January". */
export function weekDays(week: string): string {
  const from = mondayOf(week);
  if (Number.isNaN(from)) return '';
  const [a, b] = [dateOf(from), dateOf(from + 6)];
  const month = (d: Date) => MONTHS[d.getUTCMonth()]!;
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${b.getUTCDate()} ${month(a)}`
    : `${a.getUTCDate()} ${month(a)} – ${b.getUTCDate()} ${month(b)}`;
}

/** "18 Dec", and the year when it isn't this one. */
export function dayMonth(d: string, now = Date.now()): string {
  const t = dateOf(dayNo(d));
  const year = t.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${t.getUTCFullYear()}`;
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]!.slice(0, 3)}${year}`;
}

/** "2–18 Dec", "28 Nov – 3 Dec", "since 2 Dec" while it still runs. */
export function between(start: string, end: string | null, now = Date.now()): string {
  if (!end) return `since ${dayMonth(start, now)}`;
  if (start === end) return dayMonth(start, now);
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${dateOf(dayNo(start)).getUTCDate()}–${dayMonth(end, now)}`
    : `${dayMonth(start, now)} – ${dayMonth(end, now)}`;
}

interface Shake {
  name: string;
  start: string;
  end: string | null;
}

/** How hard each step of a shake pulls: a fixed little rhythm, so the same update always looks the same. */
const PULL = [0.55, 1, 0.4, 0.85, 0.65, 0.95, 0.35, 0.75];
const STEP = 2.5;

/**
 * Google's line under your clicks: flat while Google is quiet, shaking while one of its updates runs. Only
 * when each one ran is a fact. `from` and `to` are day numbers, `w` the width they are drawn on.
 */
export function needle(shakes: Shake[], from: number, to: number, w: number, mid: number, high: number): string {
  const x = (day: number) => ((day - from) / Math.max(1, to - from)) * w;
  const spans = shakes
    .map((s) => {
      const a = x(dayNo(s.start));
      // A day is a hair on twelve weeks: the shortest shake still gets room to be seen.
      const b = Math.max(x((s.end ? dayNo(s.end) : to) + 1), a + 9);
      return { a, b, high: /\bcore\b/i.test(s.name) ? high : high * 0.6 };
    })
    .filter((s) => s.b > 0 && s.a < w);
  const swing = (at: number): number =>
    Math.max(
      0,
      ...spans.map((s) =>
        at <= s.a || at >= s.b ? 0 : s.high * Math.min(1, Math.sin((Math.PI * (at - s.a)) / (s.b - s.a)) * 1.6),
      ),
    );
  const r = (n: number) => Math.round(n * 10) / 10;
  let d = `M0,${mid}`;
  let still = true;
  let i = 0;
  for (let at = STEP; at < w; at += STEP) {
    const s = swing(at);
    if (s < 0.3) {
      if (!still) d += `L${r(at)},${mid}`;
      still = true;
      continue;
    }
    if (still) d += `L${r(at - STEP)},${mid}`;
    still = false;
    i++;
    d += `L${r(at)},${r(mid + (i % 2 ? -1 : 1) * s * PULL[i % PULL.length]!)}`;
  }
  return `${d}L${w},${mid}`;
}

/**
 * AI answers as bubbles, a row for each app. While they are few, a bubble is one answer; from then on ten
 * bubbles stand for all of them. A row that has one named answer shows one, and a row that misses one never
 * looks full.
 */
export function bubbleRows(
  apps: Array<{ asked: number; n: number }>,
  most = 10,
): Array<{ cells: number; you: number }> {
  return apps.map(({ asked, n }) => {
    const cells = Math.min(most, asked);
    return {
      cells,
      you: n <= 0 ? 0 : n >= asked ? cells : Math.min(cells - 1, Math.max(1, Math.round((n / asked) * cells))),
    };
  });
}

export interface Sheet {
  x: number;
  y: number;
  /** which pile of copies it lies on; null: a page of its own */
  pile: number | null;
  /** which one it is, of its pile or of the pages of their own */
  nth: number;
}
export const SHEET = { w: 36, h: 46, gap: 10 };

interface Sheets {
  /** how much bigger or smaller than 36 by 46 they are drawn; every place here is before that */
  k: number;
  sheets: Sheet[];
  piles: Array<{ x: number; y: number; n: number }>;
  h: number;
  left: number;
}

/**
 * The sheets at one size: copies of one another on one pile, the others apart. What doesn't fit `h` is
 * counted in `left`.
 */
function lay(read: number, piles: number[], w: number, h: number, k: number): Sheets {
  const line = SHEET.h + (piles.length ? 36 : 14);
  const most = Math.max(1, Math.floor((h / k + line - SHEET.h) / line));
  const out: Sheet[] = [];
  const labels: Sheets['piles'] = [];
  let [x, row, left] = [0, 0, 0];
  const room = (wide: number): boolean => {
    if (x && x + wide > w / k + 0.01) [x, row] = [0, row + 1];
    return row < most;
  };
  piles.forEach((n, pile) => {
    const drawn = Math.min(n, 12);
    const step = Math.min(14, (w / k - SHEET.w) / Math.max(1, drawn - 1));
    // Its number stands under it, so a small pile keeps room for the words.
    const wide = Math.max(SHEET.w + step * (drawn - 1), 80 / k);
    if (!room(wide)) return void (left += n);
    for (let nth = 0; nth < drawn; nth++) out.push({ x: x + nth * step, y: row * line, pile, nth });
    labels.push({ x, y: row * line, n });
    x += wide + SHEET.gap * 2;
  });
  const own = Math.max(0, read - piles.reduce((a, n) => a + n, 0));
  for (let nth = 0; nth < own; nth++) {
    if (!room(SHEET.w)) {
      left += own - nth;
      break;
    }
    out.push({ x, y: row * line, pile: null, nth });
    x += SHEET.w + SHEET.gap;
  }
  const last = Math.max(0, ...out.map((s) => s.y));
  return { k, sheets: out, piles: labels, h: last + SHEET.h + (labels.some((l) => l.y === last) ? 24 / k : 0), left };
}

/**
 * A site's pages as little sheets, as big as they can be while all of them fit, without leaving one alone on
 * its line.
 */
export function sheets(read: number, piles: number[], w: number, h: number): Sheets {
  let best: Sheets | null = null;
  let most = 0;
  for (let k = 1.8; k > 0.59; k -= 0.05) {
    const s = lay(read, piles, w, h, k);
    // The numbers under the piles may stand a line lower.
    if (s.left || s.h * k > h + (piles.length ? 24 : 0.5)) continue;
    const last = Math.max(0, ...s.sheets.map((x) => x.y));
    const [first, end] = [s.sheets.filter((x) => x.y === 0).length, s.sheets.filter((x) => x.y === last).length];
    const worth = k * (last && !piles.length && end < first / 2 ? 0.7 : 1);
    if (worth > most) [best, most] = [s, worth];
  }
  return best ?? lay(read, piles, w, h, 0.6);
}
