import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { Csv } from './csv';
import { cleanDays, isDay, MOST_OLD_DAYS, OLD_TOOLS, sumOld, type OldDay } from './days';
import { coarse, dayIn, OldFileError, readOldFiles, Seen, type OldFile } from './read';
import { sixteenBit as excel, zip } from './samples';

const file = (name: string, body: string | Uint8Array): OldFile => ({ name, data: new Blob([body as BlobPart]) });
const read = (name: string, body: string | Uint8Array, tz = 'UTC') => readOldFiles([file(name, body)], tz);
const refused = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (e) {
    if (e instanceof OldFileError) return `${e.tool ?? '?'}: ${e.message}`;
    throw e;
  }
  return 'it was read';
};
const day = (date: string, people: number, visits: number, views: number): OldDay => ({ date, people, visits, views });

describe('Plausible', () => {
  // The first lines of the example in its own document, which its full export is written in.
  const VISITORS =
    '"date","visitors","pageviews","bounces","visits","visit_duration"\r\n"2023-02-09",119,304,77,134,21070\r\n"2023-02-10",166,325,117,180,21467\r\n"2023-02-11",117,233,92,128,16506\r\n';
  const days = [day('2023-02-09', 119, 134, 304), day('2023-02-10', 166, 180, 325), day('2023-02-11', 117, 128, 233)];
  const PAGES = '"date","hostname","page","visits","visitors","pageviews"\n"2023-02-09","plausible.io","/docs",8,8,9\n';

  test('the whole export: the visitors file is read, the ten others are not added to it', async () => {
    const all = zip({
      'imported_browsers_20230209_20230211.csv':
        '"date","browser","browser_version","visitors","visits","visit_duration","bounces","pageviews"\n"2023-02-09","Safari","16.3",5,6,512,2,10\n',
      'imported_pages_20230209_20230211.csv': PAGES,
      'imported_visitors_20230209_20230211.csv': VISITORS,
    });
    expect(await read('example.com_2023.zip', all)).toEqual({ tool: 'plausible', days });
  });
  test('the file alone, and a ZIP that a Mac made again', async () => {
    expect((await read('imported_visitors_20230209_20230211.csv', VISITORS)).days).toEqual(days);
    expect(
      (
        await read(
          'again.zip',
          zip({ 'export/imported_visitors_1.csv': VISITORS, '__MACOSX/export/._imported_visitors_1.csv': 'junk' }, 0),
        )
      ).days,
    ).toEqual(days);
  });
  test("the dashboard's export, whose other files stand for all the dates at once", async () => {
    const top =
      'date,visitors,pageviews,visits,views_per_visit,bounce_rate,visit_duration\r\n2021-10-01,3,6,4,1.5,50,60\r\n2021-10-02,0,0,0,0.0,,\r\n2021-10-03,1,1,1,1.0,100,0\r\n';
    const r = await read(
      'Plausible export.zip',
      zip({
        'visitors.csv': top,
        'pages.csv': 'name,visitors,pageviews,bounce_rate,time_on_page,scroll_depth\n/,3,4,50,60,20\n',
        'devices.csv': 'name,visitors\nMobile,3\n',
      }),
    );
    expect(r).toEqual({
      tool: 'plausible',
      days: [day('2021-10-01', 3, 4, 6), day('2021-10-02', 0, 0, 0), day('2021-10-03', 1, 1, 1)],
    });
  });
  test('weeks, months, hours, a filter and one part are refused, each with what to do', async () => {
    const top = 'date,visitors,pageviews,visits,views_per_visit,bounce_rate,visit_duration\n';
    const rows = (...d: string[]) => top + d.map((x) => `${x},3,6,4,1.5,50,60\n`).join('');
    expect(await refused(read('v.csv', rows('2026-01-01', '2026-02-01', '2026-03-01')))).toContain(
      'one line a week or a month',
    );
    expect(await refused(read('v.csv', rows('2026-01-05', '2026-01-12', '2026-01-19')))).toContain(
      'one line a week or a month',
    );
    expect(await refused(read('v.csv', rows('2026-01-05 00:00:00', '2026-01-05 01:00:00')))).toContain(
      'one line an hour',
    );
    expect(await refused(read('v.csv', 'date,visitors,events,group_conversion_rate\n2026-01-05,3,6,4\n'))).toContain(
      'plausible: This Plausible export is filtered',
    );
    expect(await refused(read('p.csv', PAGES))).toContain('Bring the whole ZIP');
  });
});

describe('Umami', () => {
  const HEAD =
    'website_id,session_id,visit_id,event_id,hostname,browser,url_path,url_query,page_title,event_type,event_name,created_at';
  const line = (o: { s: string; v?: string; e: string; at: string; type?: number; title?: string; web?: string }) =>
    `${o.web ?? 'w1'},${o.s},${o.v ?? `${o.s}-1`},${o.e},example.com,chrome,/,,"${o.title ?? 'Home'}",${o.type ?? 1},,${o.at}`;
  const events = [
    line({ s: 'ann', e: '1', at: '2026-03-01 10:00:00' }),
    line({ s: 'ann', e: '2', at: '2026-03-01 10:01:00', title: 'Prices, ""and""\nmore' }),
    line({ s: 'ann', e: '2', at: '2026-03-01 10:01:00' }),
    line({ s: 'ann', v: 'ann-2', e: '3', at: '2026-03-01 18:00:00' }),
    line({ s: 'bob', e: '4', at: '2026-03-01 23:50:00' }),
    line({ s: 'bob', e: '5', at: '2026-03-02 00:10:00' }),
    line({ s: 'bob', e: '6', at: '2026-03-02 00:11:00', type: 2 }),
    line({ s: 'cat', e: '7', at: '2026-03-02 09:00:00', type: 5 }),
  ];
  const CSV = [HEAD, ...events].join('\n');
  const inUtc = [day('2026-03-01', 2, 3, 4), day('2026-03-02', 1, 0, 1)];

  test('counted as Umami counts: people by session, visits, page views without events', async () => {
    expect(await read('website_event.csv', CSV)).toEqual({ tool: 'umami', days: inUtc });
  });
  test('as it is mailed: packed, alone or beside its other tables', async () => {
    expect((await read('website_event.csv.gz', new Uint8Array(gzipSync(CSV)))).days).toEqual(inUtc);
    expect(
      (
        await read(
          'export.zip',
          zip({
            'event_data.csv': 'website_id,event_id,data_key\nw1,6,plan\n',
            'session_data.csv': 'website_id,session_id,data_key,created_at\nw1,ann,plan,2026-03-01 10:00:00\n',
            'website_event.csv': CSV,
          }),
        )
      ).days,
    ).toEqual(inUtc);
  });
  test('in two halves, brought together: the day that was cut in two is whole again', async () => {
    const r = await readOldFiles(
      [file('a.csv', [HEAD, ...events.slice(0, 3)].join('\n')), file('b.csv', [HEAD, ...events.slice(3)].join('\n'))],
      'UTC',
    );
    expect(r.days).toEqual(inUtc);
  });
  test("moments are written in UTC and shown in the site's own days", async () => {
    // 23:50 on 1 March in London is 05:20 on the 2nd in India.
    expect((await read('website_event.csv', CSV, 'Asia/Kolkata')).days).toEqual([
      day('2026-03-01', 1, 2, 3),
      day('2026-03-02', 1, 1, 2),
    ]);
    const at = dayIn('Asia/Kolkata');
    expect([
      at('2026-03-01 18:29:59'),
      at('2026-03-01 18:30:00'),
      at('2026-03-01T18:30:00.123Z'),
      at('2026-03-01 20:00:00+02'),
      at('2026-03-01 20:30:00+02:00'),
      at('yesterday'),
    ]).toEqual(['2026-03-01', '2026-03-02', '2026-03-02', '2026-03-01', '2026-03-02', null]);
  });
  test('the picture export (totals, no days), two websites in one file, and a line cut short are refused', async () => {
    const xy = 'x,y\n/,3\n';
    expect(
      await refused(
        read(
          'download.zip',
          zip({
            'events.csv': xy,
            'pages.csv': xy,
            'referrers.csv': xy,
            'browsers.csv': xy,
            'os.csv': xy,
            'devices.csv': xy,
            'countries.csv': xy,
          }),
        ),
      ),
    ).toBe('umami: This Umami file has totals and no days. In Umami, open Settings, Data, Export.');
    expect(
      await refused(
        read('website_event.csv', `${CSV}\n${line({ s: 'x', e: '9', at: '2026-03-02 09:00:00', web: 'w2' })}`),
      ),
    ).toContain('more than one website');
    expect(await refused(read('website_event.csv', `${CSV}\nw1,ann`))).toContain(
      'Line 10 of this Umami file is cut short',
    );
  });
});

describe('Fathom', () => {
  test('its export by day, with no split', async () => {
    // Two NUL bytes, and other columns it can add, change nothing.
    expect(
      await read(
        'pageviews-site-totals.csv',
        'date,pageviews,visits,uniques,bounce_rate,avg_duration\n2026-10-15,304,119,119,0.44,61.5\n2026-10-16,325,166,166,0.4,60\n',
      ),
    ).toEqual({ tool: 'fathom', days: [day('2026-10-15', 119, 119, 304), day('2026-10-16', 166, 166, 325)] });
    expect((await read('x.csv', 'date,visitors,pageviews\n2026-10-15,119,304\n')).days).toEqual([
      day('2026-10-15', 119, 119, 304),
    ]);
  });
  test('its export from before 2026: a ZIP with a line for each hour', async () => {
    const old = zip({
      'Site.csv':
        'Timestamp,Pageviews,Visits,Avg Duration,Bounce Rate\n2024-01-15 10:00:00,150,45,120.0000,0.3333\n2024-01-15 11:00:00,280,85,95.0000,0.4\n2024-01-16 00:00:00,20,5,95.0000,0.4\n',
      'Pages.csv': 'Timestamp,Hostname,Pathname,Views,Uniques\n2024-01-15 10:00:00,https://example.com,/,80,30\n',
    });
    expect((await read('export.zip', old)).days).toEqual([
      day('2024-01-15', 130, 130, 430),
      day('2024-01-16', 5, 5, 20),
    ]);
  });
  test('split by page, one person is counted once a page: refused, and told why', async () => {
    expect(
      await refused(read('p.csv', 'date,pathname,pageviews,visits,uniques\n2026-10-15,/,3,2,2\n2026-10-15,/b,3,2,2\n')),
    ).toBe(
      'fathom: This Fathom export is split up, and a person would be counted once in every part. Export again and tick no dimension.',
    );
    expect(await refused(read('p.csv', 'datetime,pageviews,visits\n2026-10-15 10:00:00,3,2\n'))).toBe(
      'fathom: Export again from Fathom, and pick Daily.',
    );
    expect(await refused(read('p.csv', 'date,pageviews\n2026-10-15,3\n'))).toContain('tick Site Visitors');
    expect(await refused(read('p.csv', 'date,pageviews,visits\n2026-10,3,2\n2026-11,3,2\n'))).toContain(
      'one line a week or a month',
    );
    expect(
      await refused(
        read('d.zip', zip({ 'Summary.csv': 'Visitors,Pageviews\n3,4\n', 'Pages.csv': 'Page,Views\n/,4\n' })),
      ),
    ).toContain('no days');
  });
});

describe('Matomo', () => {
  // Made by Matomo's own public demo.
  const REAL =
    'Date,Unique visitors,Users,Visits,Actions,Visits with Conversions,Bounces,Total time spent by visitors (in seconds),Maximum actions in one visit,Bounce Rate,Actions per Visit,Avg. Visit Duration (in seconds)\n2026-12-01,11783,1,14722,33440,1105,9846,2575898,59,67%,2.3,175\n2026-12-02,11336,6,14222,32748,975,9479,2466014,62,67%,2.3,173\n2026-12-03,11227,1,14230,33687,1061,9385,2608993,75,66%,2.4,183';
  const days = [
    day('2026-12-01', 11783, 14722, 33440),
    day('2026-12-02', 11336, 14222, 32748),
    day('2026-12-03', 11227, 14230, 33687),
  ];
  test('as it writes it: in 16-bit letters for Excel, with commas or with tabs', async () => {
    expect(await read('Export.csv', excel(REAL))).toEqual({ tool: 'matomo', days });
    expect((await read('Export.tsv', excel(REAL.replaceAll(',', '\t')))).days).toEqual(days);
    expect((await read('Export.csv', REAL)).days).toEqual(days);
  });
  test('by its own names, and with the numbers written for people', async () => {
    expect(
      (await read('e.csv', 'date,nb_uniq_visitors,nb_users,nb_visits,nb_actions\n2026-12-01,11783,1,14722,33440\n'))
        .days,
    ).toEqual([days[0]!]);
    expect(
      (await read('e.csv', 'Date,Unique visitors,Visits,Actions\n2026-12-01,"11,783","14,722","33,440"\n')).days,
    ).toEqual([days[0]!]);
  });
  test('weeks, months, one sum for all dates and one bare number are refused', async () => {
    expect(
      await refused(
        read('w.csv', 'Date,Unique visitors,Users,Visits,Actions\n"2026-11-30,2026-12-06",75372,14,98913,229664\n'),
      ),
    ).toContain('one line a week or a month');
    expect(
      await refused(read('m.csv', 'Date,Visits,Actions,Visits with Conversions\n2026-10,438464,1019146,32409\n')),
    ).toContain('one line a week or a month');
    expect(await refused(read('r.csv', 'Unique visitors,Users,Visits,Actions\n11783,1,14722,33440\n'))).toContain(
      'matomo: This Matomo export has no days',
    );
    expect(await refused(read('v.csv', 'Date,value\n2026-12-01,14722\n'))).toContain('has one number');
  });
});

describe('anything else', () => {
  test('is refused in plain words, never half read', async () => {
    expect(await refused(read('cats.csv', 'name,age\nTom,3\n'))).toContain("isn't an export we know");
    expect(await refused(read('photo.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])))).toContain(
      "isn't an export we know",
    );
    expect(await refused(read('none.csv', ''))).toContain('empty');
    expect(await refused(read('cut.zip', zip({ 'a.csv': 'x' }).slice(0, 40)))).toContain('cut short');
    expect(
      await refused(read('v.csv', 'date,visitors,pageviews,bounces,visits,visit_duration\n2026-01-01,many,3,1,2,3\n')),
    ).toBe('plausible: Line 2 has "many" where a number should be.');
    expect(
      await refused(read('v.csv', 'date,visitors,pageviews,bounces,visits,visit_duration\n2026-02-30,1,3,1,2,3\n')),
    ).toContain('where a day should be');
    expect(await refused(read('v.csv', 'date,visitors,pageviews,bounces,visits,visit_duration\n'))).toContain(
      'no days in this Plausible file',
    );
  });
  test('two tools at once are asked for one at a time', async () => {
    const [p, m] = [
      file('p.csv', 'date,visitors,pageviews,bounces,visits,visit_duration\n2026-01-01,1,3,1,2,3\n'),
      file('m.csv', 'Date,Unique visitors,Visits,Actions\n2026-01-01,1,2,3\n'),
    ];
    expect(await refused(readOldFiles([p, m], 'UTC'))).toContain('from two tools');
  });
});

describe('the CSV itself', () => {
  const rows = (text: string, size: number) => {
    const out: string[][] = [];
    const csv = new Csv((r) => out.push(r));
    for (let i = 0; i < text.length; i += size) csv.push(text.slice(i, i + size));
    csv.end();
    return out;
  };
  test('reads the same however it is cut into pieces', () => {
    const text = 'a,b,c\r\n"1, ""x""\r\ny",2,\r\n\r\n,"",3\n4,5" wide,6';
    const want = [
      ['a', 'b', 'c'],
      ['1, "x"\r\ny', '2', ''],
      ['', '', '3'],
      ['4', '5" wide', '6'],
    ];
    for (let size = 1; size <= text.length; size++) expect(rows(text, size)).toEqual(want);
  });
  test('a quote that never closes ends the read, not the memory', () => {
    const csv = new Csv(() => undefined, 1000);
    expect(() => {
      for (let i = 0; i < 100; i++) csv.push(`"${'x'.repeat(50)}`.slice(i ? 1 : 0));
    }).toThrow('without an end');
  });
});

test('the set of numbers remembers as a Set does', () => {
  const mine = new Seen();
  const real = new Set<number>();
  for (let i = 0; i < 60_000; i++) {
    const n = (i * 7919) % 40_013;
    expect(mine.add(n)).toBe(!real.has(n));
    real.add(n);
  }
  expect(mine.size).toBe(real.size);
});

test('a small site with a few quiet days is not taken for weeks', () => {
  expect(coarse(['2026-01-05', '2026-01-08', '2026-01-19'])).toBe(false);
  expect(coarse(['2026-01-05'])).toBe(false);
  expect(coarse(['2026-01-05', '2026-01-12'])).toBe(false);
  expect(coarse(['2026-01-01', '2026-02-01'])).toBe(true);
});

describe('days as they reach our server', () => {
  const ok = { date: '2026-01-05', people: 1, visits: 2, views: 3 };
  test('are kept in order, up to yesterday', () => {
    expect(
      cleanDays(
        [{ ...ok, date: '2026-01-06' }, ok, { ...ok, date: '2026-01-07' }, { ...ok, date: '2099-01-01' }],
        '2026-01-07',
      )?.map((d) => d.date),
    ).toEqual(['2026-01-05', '2026-01-06']);
  });
  test('and anything odd turns the whole of it away', () => {
    for (const bad of [
      null,
      {},
      'x',
      [null],
      [5],
      [{ ...ok, people: -1 }],
      [{ ...ok, people: 1.5 }],
      [{ ...ok, people: '1' }],
      [{ ...ok, visits: 2 ** 32 }],
      [{ ...ok, views: Number.NaN }],
      [{ ...ok, date: '2026-02-30' }],
      [{ ...ok, date: '1999-12-31' }],
      [{ ...ok, date: "2026-01-05'; DROP" }],
      [ok, ok],
      Array.from({ length: MOST_OLD_DAYS + 1 }, () => ok),
    ])
      expect(cleanDays(bad, '2027-01-01')).toBeNull();
  });
  test('extra fields never come along', () => {
    expect(cleanDays([{ ...ok, site_id: 'other', revenue: 9 }], '2027-01-01')).toEqual([ok]);
  });
  test('a sum never holds people: one person on two days would be two', () => {
    expect(sumOld([day('2026-01-01', 5, 6, 7), day('2026-01-02', 5, 6, 7)])).toEqual({
      from: '2026-01-01',
      to: '2026-01-02',
      visits: 12,
      views: 14,
    });
    expect(sumOld([])).toBeNull();
    expect([isDay('2026-02-28'), isDay('2026-02-29'), isDay('2028-02-29'), isDay('26-02-01')]).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });
});

test('each tool has its steps and its own page', () => {
  for (const t of OLD_TOOLS) {
    expect(t.steps).toHaveLength(3);
    expect(t.help).toStartWith('https://');
  }
});
