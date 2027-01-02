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

/**
 * What stands on Google's page one, counted from the page ones we read for every website: how many showed
 * tools, templates, lists or articles, by what the search asked for ("… calculator", "how to …"). The engine
 * carries a study of 220 searches (oss/ranktape/studies/page-one). With each website that follows a search
 * this grows past it, and is used in its place: what we say about page one gets better with everybody on it.
 *
 * Only counts are kept. No search, no website and no owner is in it, so nothing here can tell what anybody
 * looks for.
 */

/** Fewer results than this is a page Google didn't fill, or one we didn't read whole. */
const WHOLE_PAGE = 8;

export const quarterOf = (at: number): string => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
};
const quarterBefore = (at: number) => {
  const d = new Date(at);
  return quarterOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 3, 1));
};

/**
 * Counts one page one, on its website's first look at that search in a quarter (`looks`: when it looked
 * before). The signs are English words, so only searches asked in English count.
 */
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

/**
 * This quarter's counts for each sign, or last quarter's while this one is young. A sign with too few in both
 * is left out.
 */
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
