import { describe, expect, test } from 'bun:test';
import type { Site } from '../db/app';
import type { OutsideRow } from '../db/clickhouse';
import type { Ask } from './composio';
import { GA4_MONTHS, ga4Properties, matchGa4, readGa4Span, syncGa4 } from './ga4';

const site = { id: 's1', domain: 'example.com' } as Site;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

/** Google Analytics, with one row per report for any month that has data. */
function analytics(monthsWithData: (month: string) => boolean) {
  const asked: string[] = [];
  const ask: Ask = async (url, init) => {
    if (url.includes('accountSummaries'))
      return json({
        accountSummaries: [
          {
            propertySummaries: [
              { property: 'properties/1', displayName: 'Main' },
              { property: 'properties/2', displayName: 'Blog' },
            ],
          },
        ],
      });
    if (url.includes('/properties/1/dataStreams'))
      return json({ dataStreams: [{ webStreamData: { defaultUri: 'https://www.example.com/' } }] });
    if (url.includes('/properties/2/dataStreams'))
      return json({ dataStreams: [{ webStreamData: { defaultUri: 'blog.other.com' } }] });
    const body = JSON.parse(init?.body ?? '{}') as {
      requests: Array<{ dateRanges: Array<{ startDate: string }>; dimensions: Array<{ name: string }> }>;
    };
    const from = body.requests[0]!.dateRanges[0]!.startDate;
    asked.push(from);
    const d = from.replaceAll('-', '');
    if (!monthsWithData(from.slice(0, 7))) return json({ reports: body.requests.map(() => ({})) });
    return json({
      reports: body.requests.map((r) => ({
        rows: [
          {
            dimensionValues: [{ value: d }, ...(r.dimensions.length > 1 ? [{ value: 'Organic Search' }] : [])],
            metricValues: [{ value: '10' }, { value: '8' }, { value: '30' }, { value: '2' }, { value: '99.5' }],
          },
          ...(r.dimensions.length > 1
            ? [{ dimensionValues: [{ value: d }, { value: '(not set)' }], metricValues: [{ value: '1' }] }]
            : []),
        ],
      })),
    });
  };
  return { ask, asked };
}

describe('finding the right property', () => {
  test('by the website each one measures, with or without www', async () => {
    const props = await ga4Properties(analytics(() => true).ask);
    expect(props.map((p) => p.host)).toEqual(['example.com', 'blog.other.com']);
    expect(matchGa4('example.com', props)?.id).toBe('1');
    expect(matchGa4('www.example.com', props)?.id).toBe('1');
  });
  test("asks the owner when it can't be sure", () => {
    const two = [
      { id: '1', name: 'A', host: 'example.com' },
      { id: '2', name: 'B', host: 'example.com' },
    ];
    expect(matchGa4('example.com', two)).toBeNull();
    expect(matchGa4('nothing.com', [{ id: '1', name: 'A', host: 'example.com' }])).toBeNull();
  });
});

describe('reading', () => {
  test('a report becomes rows: dates in our format, and no "(not set)"', async () => {
    const rows: OutsideRow[] = [];
    const n = await readGa4Span(
      site,
      '1',
      '2026-10-01',
      '2026-10-31',
      analytics(() => true).ask,
      async (_t, r) => void rows.push(...(r as OutsideRow[])),
    );
    expect(n).toBe(5);
    expect(rows.every((r) => r.date === '2026-10-01' && r.provider === 'ga4' && r.site_id === 's1')).toBe(true);
    const total = rows.find((r) => r.dim === '')!;
    expect(total).toMatchObject({ key: '', visits: 10, people: 8, views: 30, sales: 2, revenue: 99.5 });
    expect(rows.filter((r) => r.dim).every((r) => r.key === 'Organic Search')).toBe(true);
  });

  test("whose clock the days follow comes with them, and nothing is made up when Google doesn't say", async () => {
    const save = async () => undefined;
    const said: string[] = [];
    const plain = analytics(() => true).ask;
    const withZone: Ask = async (url, init) => {
      const r = (await (await plain(url, init)).json()) as { reports: object[] };
      return json({
        reports: r.reports.map((x) => ({ ...x, metadata: { currencyCode: 'USD', timeZone: 'America/New_York' } })),
      });
    };
    await readGa4Span(site, '1', '2026-10-01', '2026-10-31', withZone, save, (tz) => said.push(tz));
    expect(said).toEqual(['America/New_York']);
    await readGa4Span(site, '1', '2026-10-01', '2026-10-31', plain, save, (tz) => said.push(tz));
    expect(said).toHaveLength(1);
  });
  test('the first read goes back month by month, and stops at two empty months', async () => {
    const now = Date.UTC(2026, 10, 5);
    const { ask, asked } = analytics((m) => m >= '2026-09');
    const done: number[] = [];
    const r = await syncGa4(site, '1', { backTo: null, backfillDone: false }, ask, {
      now,
      onMonth: (d) => done.push(d),
      save: async () => {},
    });
    expect(r.backfillDone).toBe(true);
    expect(r.backTo).toBe('2026-07');
    // today's days, then Nov, Oct, Sep, and the two empty ones
    expect(asked).toEqual(['2026-11-03', '2026-11-01', '2026-10-01', '2026-09-01', '2026-08-01', '2026-07-01']);
    expect(done).toEqual([1, 2, 3, 4, 5]);
  });

  test('a read cut short carries on from where it stopped, and never goes past the limit', async () => {
    const now = Date.UTC(2026, 10, 5);
    const { ask, asked } = analytics(() => true);
    const r = await syncGa4(site, '1', { backTo: '2026-01', backfillDone: false }, ask, { now, save: async () => {} });
    expect(asked[0]).toBe('2026-11-03');
    expect(asked[1]).toBe('2025-12-01');
    expect(asked).toHaveLength(1 + GA4_MONTHS - 11);
    expect(r.backTo).toBe('2025-10');
  });

  test('after that, only the newest days', async () => {
    const { ask, asked } = analytics(() => true);
    await syncGa4(site, '1', { backTo: '2025-10', backfillDone: true }, ask, {
      now: Date.UTC(2026, 10, 5),
      save: async () => {},
    });
    expect(asked).toEqual(['2026-11-03']);
  });

  test('saying no is plain, and running out of quota is not an error to show', async () => {
    const refuse: Ask = async () => json({}, 403);
    await expect(readGa4Span(site, '1', '2026-10-01', '2026-10-31', refuse)).rejects.toThrow('Connect it again');
    const full: Ask = async () => json({}, 429);
    await expect(readGa4Span(site, '1', '2026-10-01', '2026-10-31', full)).rejects.toThrow('quota');
  });
});
