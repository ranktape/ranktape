import { deflateRawSync } from 'node:zlib';

/** For tests only: a ZIP as every tool writes one, packed files first, then the list of them at its end. */
export function zip(files: Record<string, string | Uint8Array>, how: 8 | 0 = 8): Uint8Array<ArrayBuffer> {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const whole = Buffer.from(body as string);
    const packed = how === 8 ? deflateRawSync(whole) : whole;
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(how, 8);
    head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(how, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(whole.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(head, n, packed);
    list.push(entry, n);
    at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, dir, end]));
}

/** Text as Excel wants it, which is how Matomo writes. */
export const sixteenBit = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));

export interface Planted {
  date: string;
  people: number;
  visits: number;
  views: number;
}

/**
 * The same days as each tool would export them, with everything around them that is in a real export and must
 * not be counted.
 */
export function exportsOf(
  days: Planted[],
): Record<
  'plausible' | 'umami' | 'fathom' | 'fathomBefore2026' | 'matomo',
  { name: string; data: Uint8Array<ArrayBuffer> }
> {
  const [first, last] = [days[0]!.date.replaceAll('-', ''), days[days.length - 1]!.date.replaceAll('-', '')];
  const lines = (head: string, f: (d: Planted) => string) => [head, ...days.map(f)].join('\r\n');
  let n = 0;
  const umami = days.flatMap((d) => {
    const people = Array.from({ length: d.people }, (_, i) => `s-${d.date}-${i}`);
    const visits = Array.from(
      { length: d.visits },
      (_, i) => [people[i % people.length]!, `v-${d.date}-${i}`] as const,
    );
    return [
      ...Array.from({ length: d.views }, (_, i) => {
        const [s, v] = visits[i % visits.length]!;
        return `w1,${s},${v},e${++n},example.com,chrome,Mac OS,desktop,1512x982,en-US,IN,Pune,/page-${i % 5},,google.com,"Notes, ""quick"" ones",1,,${d.date} ${String(i % 24).padStart(2, '0')}:30:00`;
      }),
      ...(people.length
        ? [
            `w1,${people[0]},v-${d.date}-0,e${++n},example.com,chrome,Mac OS,desktop,1512x982,en-US,IN,Pune,/,,,Home,2,signup,${d.date} 12:00:00`,
          ]
        : []),
    ];
  });
  return {
    plausible: {
      name: `example.com_${first}_${last}.zip`,
      data: zip({
        [`imported_browsers_${first}_${last}.csv`]: lines(
          '"date","browser","browser_version","visitors","visits","visit_duration","bounces","pageviews"',
          (d) => `"${d.date}","Chrome","150.0",${d.people},${d.visits},9,1,${d.views}`,
        ),
        [`imported_visitors_${first}_${last}.csv`]: lines(
          '"date","visitors","pageviews","bounces","visits","visit_duration"',
          (d) => `"${d.date}",${d.people},${d.views},1,${d.visits},9`,
        ),
        [`imported_pages_${first}_${last}.csv`]: lines(
          '"date","hostname","page","visits","visitors","pageviews"',
          (d) => `"${d.date}","example.com","/",${d.visits},${d.people},${d.views}`,
        ),
      }),
    },
    umami: {
      name: 'export.zip',
      data: zip({
        'website_event.csv': [
          'website_id,session_id,visit_id,event_id,hostname,browser,os,device,screen,language,country,city,url_path,url_query,referrer_domain,page_title,event_type,event_name,created_at',
          ...umami,
        ].join('\n'),
        'session_data.csv':
          'website_id,session_id,data_key,string_value,created_at\nw1,s-1,plan,pro,2026-01-01 00:00:00\n',
      }),
    },
    fathom: {
      name: 'pageviews-site-totals.csv',
      data: new Uint8Array(
        Buffer.from(
          lines(
            'date,pageviews,visits,uniques,bounce_rate,avg_duration',
            (d) => `${d.date},${d.views},${d.people},${d.people},0.41,63.2`,
          ),
        ),
      ),
    },
    fathomBefore2026: {
      name: 'export.zip',
      data: zip({
        'Site.csv': [
          'Timestamp,Pageviews,Visits,Avg Duration,Bounce Rate',
          ...days.flatMap((d) => [
            `${d.date} 09:00:00,${Math.floor(d.views / 2)},${Math.floor(d.people / 2)},120.0000,0.33`,
            `${d.date} 21:00:00,${Math.ceil(d.views / 2)},${Math.ceil(d.people / 2)},95.0000,0.40`,
          ]),
        ].join('\n'),
        'Pages.csv': lines(
          'Timestamp,Hostname,Pathname,Views,Uniques',
          (d) => `${d.date} 09:00:00,https://example.com,/,${d.views},${d.people}`,
        ),
      }),
    },
    matomo: {
      name: 'Export _ Visits Summary.csv',
      data: sixteenBit(
        lines(
          'Date,Unique visitors,Users,Visits,Actions,Visits with Conversions,Bounces,Total time spent by visitors (in seconds),Maximum actions in one visit,Bounce Rate,Actions per Visit,Avg. Visit Duration (in seconds)',
          (d) => `${d.date},${d.people},1,${d.visits},${d.views},4,5,900,9,67%,2.3,175`,
        ),
      ),
    },
  };
}
