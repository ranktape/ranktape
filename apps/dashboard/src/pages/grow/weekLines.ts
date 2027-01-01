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

export const dayNo = (d: string): number => Math.round(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / DAY);
const dateOf = (n: number): Date => new Date(n * DAY);

export function mondayOf(week: string): number {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return NaN;
  const jan4 = dayNo(`${m[1]}-01-04`);
  const monday = jan4 - ((dateOf(jan4).getUTCDay() + 6) % 7);
  return monday + (Number(m[2]) - 1) * 7;
}

export function weekDays(week: string): string {
  const from = mondayOf(week);
  if (Number.isNaN(from)) return '';
  const [a, b] = [dateOf(from), dateOf(from + 6)];
  const month = (d: Date) => MONTHS[d.getUTCMonth()]!;
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${b.getUTCDate()} ${month(a)}`
    : `${a.getUTCDate()} ${month(a)} – ${b.getUTCDate()} ${month(b)}`;
}

export function dayMonth(d: string, now = Date.now()): string {
  const t = dateOf(dayNo(d));
  const year = t.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${t.getUTCFullYear()}`;
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]!.slice(0, 3)}${year}`;
}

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

const PULL = [0.55, 1, 0.4, 0.85, 0.65, 0.95, 0.35, 0.75];
const STEP = 2.5;

export function needle(shakes: Shake[], from: number, to: number, w: number, mid: number, high: number): string {
  const x = (day: number) => ((day - from) / Math.max(1, to - from)) * w;
  const spans = shakes
    .map((s) => {
      const a = x(dayNo(s.start));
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
  pile: number | null;
  nth: number;
}
export const SHEET = { w: 36, h: 46, gap: 10 };

interface Sheets {
  k: number;
  sheets: Sheet[];
  piles: Array<{ x: number; y: number; n: number }>;
  h: number;
  left: number;
}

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

export function sheets(read: number, piles: number[], w: number, h: number): Sheets {
  let best: Sheets | null = null;
  let most = 0;
  for (let k = 1.8; k > 0.59; k -= 0.05) {
    const s = lay(read, piles, w, h, k);
    if (s.left || s.h * k > h + (piles.length ? 24 : 0.5)) continue;
    const last = Math.max(0, ...s.sheets.map((x) => x.y));
    const [first, end] = [s.sheets.filter((x) => x.y === 0).length, s.sheets.filter((x) => x.y === last).length];
    const worth = k * (last && !piles.length && end < first / 2 ? 0.7 : 1);
    if (worth > most) [best, most] = [s, worth];
  }
  return best ?? lay(read, piles, w, h, 0.6);
}
