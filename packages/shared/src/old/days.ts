export type OldTool = 'plausible' | 'umami' | 'fathom' | 'matomo';

export interface OldDay {
  date: string;
  people: number;
  visits: number;
  views: number;
}

export interface OldLine {
  id: string;
  name: string;
  views: string;
  from: string;
  to: string;
  visits: number;
  pages: number;
  clock: string | null;
  days: Array<[string, number, number, number]>;
}

export interface OldKind {
  id: OldTool;
  name: string;
  views: 'page views' | 'actions';
  steps: string[];
  help: string;
}

export const OLD_TOOLS: OldKind[] = [
  {
    id: 'plausible',
    name: 'Plausible',
    views: 'page views',
    steps: [
      'Open **Site settings**, then **Imports & exports**',
      'Press **Prepare download**',
      'Bring the ZIP it mails you',
    ],
    help: 'https://plausible.io/docs/export-stats',
  },
  {
    id: 'umami',
    name: 'Umami',
    views: 'page views',
    steps: [
      'Open **Settings**, then **Data**',
      'Press **Export** and pick all your dates',
      'Bring the file it mails you',
    ],
    help: 'https://umami.is/docs/cloud/export-data',
  },
  {
    id: 'fathom',
    name: 'Fathom',
    views: 'page views',
    steps: [
      'Open **Settings**, your site, **Exports**, then **New export**',
      'Pick **Pageviews**, **All Time**, **Daily**. Tick no dimension',
      'Bring the CSV',
    ],
    help: 'https://usefathom.com/docs/features/exporting',
  },
  {
    id: 'matomo',
    name: 'Matomo',
    views: 'actions',
    steps: [
      'Pick **Date range** with all your dates, then **Visitors**, **Overview**',
      'Under **Visits Over Time**, press the export button',
      'Pick **CSV**, press **Export**, and bring it',
    ],
    help: 'https://matomo.org/faq/how-to/faq_26727/',
  },
];

export const oldTool = (id: string): OldKind | undefined => OLD_TOOLS.find((t) => t.id === id);

export const MOST_OLD_DAYS = 6_000;
const MOST = 4_294_967_295;
const FIRST = '2000-01-01';

export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

export function cleanDays(raw: unknown, today: string): OldDay[] | null {
  if (!Array.isArray(raw) || raw.length > MOST_OLD_DAYS) return null;
  const out = new Map<string, OldDay>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') return null;
    const { date, people, visits, views } = r as Record<string, unknown>;
    if (!isDay(date) || date < FIRST || out.has(date)) return null;
    for (const n of [people, visits, views])
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MOST) return null;
    if (date < today)
      out.set(date, { date, people: people as number, visits: visits as number, views: views as number });
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function sumOld(days: OldDay[]): { from: string; to: string; visits: number; views: number } | null {
  if (!days.length) return null;
  let visits = 0;
  let views = 0;
  for (const d of days) {
    visits += d.visits;
    views += d.views;
  }
  return { from: days[0]!.date, to: days[days.length - 1]!.date, visits, views };
}
