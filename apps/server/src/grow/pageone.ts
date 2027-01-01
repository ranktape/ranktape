import {
  addCounts,
  countPageOne,
  ENOUGH_LIVE,
  kindsOf,
  SIGN_IDS,
  signOf,
  type PageKind,
  type PageOneCount,
  type SerpResult,
  type Sign,
} from '@ranktape/engine';
import { db } from '../db/app';

const WHOLE_PAGE = 8;

export const quarterOf = (at: number): string => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
};
const quarterBefore = (at: number) => {
  const d = new Date(at);
  return quarterOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 3, 1));
};

export async function countPage(
  search: string,
  results: SerpResult[],
  language: string,
  at: number,
  looks: number[] = [],
): Promise<boolean> {
  const quarter = quarterOf(at);
  if (language !== 'en' || results.length < WHOLE_PAGE || looks.some((l) => l !== at && quarterOf(l) === quarter))
    return false;
  const c = countPageOne(kindsOf(results));
  const sign = signOf(search);
  const rows: Array<[string, number]> = [
    ['searches', 1],
    ['tools3', c.tools3],
    ['templates3', c.templates3],
    ...(Object.entries(c.kinds) as Array<[string, number]>),
  ];
  await db.insertMany(
    'page_one',
    ['quarter', 'sign', 'what', 'n'],
    rows.filter(([, n]) => n > 0).map(([what, n]) => [quarter, sign, what, n]),
    '(quarter, sign, what) DO UPDATE SET n = page_one.n + excluded.n',
  );
  return true;
}

export async function livePageOne(now = Date.now()): Promise<Partial<Record<Sign, PageOneCount>>> {
  const quarters = [quarterOf(now), quarterBefore(now)];
  const rows = await db.all<{ quarter: string; sign: string; what: string; n: number }>(
    'SELECT quarter, sign, what, n FROM page_one WHERE quarter = ANY(?::text[])',
    quarters,
  );
  const out: Partial<Record<Sign, PageOneCount>> = {};
  for (const sign of SIGN_IDS) {
    for (const quarter of quarters) {
      let c: PageOneCount = { searches: 0, tools3: 0, templates3: 0, kinds: {} };
      for (const r of rows) {
        if (r.sign !== sign || r.quarter !== quarter) continue;
        const n = Number(r.n);
        c =
          r.what === 'searches' || r.what === 'tools3' || r.what === 'templates3'
            ? { ...c, [r.what]: n }
            : addCounts(c, { searches: 0, tools3: 0, templates3: 0, kinds: { [r.what as PageKind]: n } });
      }
      if (c.searches >= ENOUGH_LIVE) {
        out[sign] = c;
        break;
      }
    }
  }
  return out;
}
