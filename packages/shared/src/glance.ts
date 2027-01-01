export type NeedKind =
  | 'quiet'
  | 'google_stopped'
  | 'wrote'
  | 'said_yes'
  | 'google_down'
  | 'report_ready'
  | 'people_down'
  | 'no_tag';

export interface Need {
  kind: NeedKind;
  text: string;
}

export interface GlanceReport {
  id: string;
  period: string;
  link: string;
  made_at: number;
  sent_at: number | null;
  opens: number;
  last_open_at: number | null;
  yes: number;
  unread: number;
}

export interface Glance {
  id: string;
  visitors: number;
  visitors_before: number;
  revenue: number;
  online: number;
  last_visit_at: number | null;
  days: number[];
  google: { clicks: number; before: number; to: string } | null;
  report: GlanceReport | null;
  month: string;
  month_made: boolean;
  paused: boolean;
  needs: Need[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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
export const monthWord = (month: string): string => MONTHS[Number(month.slice(5, 7)) - 1] ?? month;

export function reallyFell(now: number, before: number, by: number): boolean {
  return before >= 30 && now <= before * (1 - by) && (before - now) / Math.sqrt(before + now) >= 3;
}

export const moved = (now: number, before: number): boolean =>
  before >= 30 && Math.abs(now - before) / Math.sqrt(now + before) >= 2;

const PRESSING: NeedKind[] = [
  'quiet',
  'google_stopped',
  'wrote',
  'said_yes',
  'google_down',
  'report_ready',
  'people_down',
  'no_tag',
];
export const pressing = (needs: Need[]): number => (needs[0] ? PRESSING.indexOf(needs[0].kind) : PRESSING.length);

const fell = (now: number, before: number) => Math.round((1 - now / before) * 100);
const nice = (n: number) => Math.round(n).toLocaleString('en-US');

export function needsOf(
  g: Omit<Glance, 'needs'> & { sent_before: boolean; said: string | null; new_yes: number; created_at: number },
  now: number,
): Need[] {
  const out: Need[] = [];
  const add = (kind: NeedKind, text: string) => out.push({ kind, text });
  if (g.last_visit_at) {
    const gone = now - g.last_visit_at;
    const quietDays = Math.floor(gone / DAY) + 1;
    const usual = g.days.slice(0, Math.max(0, g.days.length - quietDays)).slice(-14);
    const mean = usual.length ? usual.reduce((a, b) => a + b, 0) / usual.length : 0;
    if (gone >= DAY && mean * (gone / DAY) >= 8)
      add(
        'quiet',
        `Nobody for ${gone < 2 * DAY ? 'a day' : `${Math.floor(gone / DAY)} days`}, usually ${nice(mean)} a day`,
      );
  } else if (g.visitors_before >= 8) {
    add('quiet', 'Nobody for 30 days');
  } else if (!g.visitors && !g.google && now - g.created_at > DAY) {
    add('no_tag', 'No visit yet. Is the line on the site?');
  }
  if (g.google) {
    const old = Math.floor((now - Date.parse(`${g.google.to}T00:00:00Z`)) / DAY);
    if (old >= 8) add('google_stopped', `Google's numbers stopped ${old} days ago`);
  }
  if (g.said) add('wrote', `Wrote back: “${g.said.length > 70 ? `${g.said.slice(0, 68).trimEnd()}…` : g.said}”`);
  if (g.new_yes) add('said_yes', `Said go ahead to ${g.new_yes === 1 ? 'a step' : `${g.new_yes} steps`}`);
  if (g.google && !out.some((n) => n.kind === 'google_stopped') && reallyFell(g.google.clicks, g.google.before, 0.2))
    add('google_down', `Google sends ${fell(g.google.clicks, g.google.before)}% fewer`);
  if (g.report && g.report.period === g.month && !g.report.sent_at && g.sent_before)
    add('report_ready', `${monthWord(g.month)}'s report is ready to send`);
  if (!out.some((n) => n.kind === 'quiet') && reallyFell(g.visitors, g.visitors_before, 0.3))
    add('people_down', `${fell(g.visitors, g.visitors_before)}% fewer people`);
  return out;
}
