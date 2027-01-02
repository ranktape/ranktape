import { describe, expect, test } from 'bun:test';
import { directInWords } from '../analytics/source-routes';
import type { Site } from '../db/app';
import { directSql, directSplit, readDirect } from './direct';
import { resolvePeriod } from './period';

/** Rows the way the query hands them back: the "by themselves" row of a group first, then its biggest. */
const row = (
  g_kind: 'back' | 'link' | 'shared' | 'typed' | 'open',
  g_key: string,
  g_visits: number,
  g_total: number,
  g_kept_all = 4,
  g_open = 0,
) => ({ g_kind, g_key, g_visits, g_total, g_kept_all, g_open });

describe('"Direct", explained', () => {
  test('three groups, in the order an owner reads them, with what we know about each', () => {
    const split = readDirect([
      row('back', '', 9, 25),
      row('back', 'Google', 12, 25),
      row('back', 'ChatGPT', 4, 25),
      row('shared', '/blog/x', 5, 8),
      row('shared', '/tools/y', 3, 8),
      row('typed', '', 7, 7),
    ]);
    expect(split.total).toBe(40);
    expect(split.remembers).toBe(true);
    expect(split.groups.map((g) => [g.id, g.visits, g.share])).toEqual([
      ['back', 25, 63],
      ['shared', 8, 20],
      ['typed', 7, 18],
    ]);
    expect(split.groups[0]).toMatchObject({
      own: 9,
      top: [
        { name: 'Google', visits: 12 },
        { name: 'ChatGPT', visits: 4 },
      ],
    });
    expect(split.groups[1]!.top).toEqual([
      { name: '/blog/x', visits: 5 },
      { name: '/tools/y', visits: 3 },
    ]);
    expect(split.groups[2]!.top).toEqual([]);
    expect(split.groups[1]!.own).toBeUndefined();
  });

  test('a group nobody is in is still there, at zero, and nothing is made up', () => {
    const split = readDirect([row('typed', '', 3, 3, 0)]);
    expect(split).toEqual({
      total: 3,
      remembers: false,
      groups: [
        { id: 'back', visits: 0, share: 0, top: [], own: 0, open: 0 },
        { id: 'shared', visits: 0, share: 0, top: [] },
        { id: 'typed', visits: 3, share: 100, top: [] },
      ],
    });
    expect(readDirect([])).toMatchObject({ total: 0, remembers: false });
  });

  test('a link that hides its name is its own group, known and not guessed, only where the server can hear of it', () => {
    const split = readDirect([
      row('back', 'Google', 12, 12),
      row('link', '/pricing', 6, 9),
      row('link', '/', 3, 9),
      row('shared', '/blog/x', 10, 10),
      row('typed', '', 9, 9),
    ]);
    expect(split.groups.map((g) => [g.id, g.visits, g.share])).toEqual([
      ['back', 12, 30],
      ['link', 9, 23],
      ['shared', 10, 25],
      ['typed', 9, 23],
    ]);
    expect(split.groups[1]!.top).toEqual([
      { name: '/pricing', visits: 6 },
      { name: '/', visits: 3 },
    ]);
    expect((directInWords(split) as any).pressed_a_link_that_hides_its_name).toMatchObject({
      visits: 9,
      pages: [
        { page: '/pricing', visits: 6 },
        { page: '/', visits: 3 },
      ],
    });
    expect(directInWords(readDirect([row('typed', '', 9, 9)]))).not.toHaveProperty(
      'pressed_a_link_that_hides_its_name',
    );
    // The browser's word beats the guess by page, and never beats a tab that was already open.
    const sql = directSql('x');
    expect(sql.indexOf("'open', d.d_sent, 'link'")).toBeGreaterThan(0);
    expect(sql.indexOf("'link'")).toBeLessThan(sql.indexOf("'typed'"));
  });

  test('a tab that was already open is someone who came back, even with no earlier visit on record', () => {
    // 20 came back on the record (6 of them to a tab still open); 5 more had the tab open but no record of
    // before (a site that forgets visitors overnight). All 25 are returning people, and 11 never left.
    const split = readDirect([
      row('back', '', 8, 20, 4, 6),
      row('back', 'Google', 12, 20, 4, 6),
      row('open', '', 5, 5, 4, 5),
      row('shared', '/blog/x', 10, 10),
      row('typed', '', 5, 5),
    ]);
    expect(split.total).toBe(40);
    expect(split.groups[0]).toEqual({
      id: 'back',
      visits: 25,
      share: 63,
      top: [{ name: 'Google', visits: 12 }],
      own: 8,
      open: 11,
    });
    // nobody is counted twice, and nobody whose tab was open is called new
    expect(split.groups.map((g) => g.visits)).toEqual([25, 10, 5]);
    const words = directInWords(split) as any;
    expect(words.came_back.had_it_open.visits).toBe(11);
    expect(words.came_back.had_it_open.meaning).toContain('still open in a tab');
    // an answer from before this was counted reads as before
    const old = readDirect([{ g_kind: 'back', g_key: 'Google', g_visits: 3, g_total: 3, g_kept_all: 1 }]);
    expect(old.groups[0]).toMatchObject({ visits: 3, open: 0 });
    expect((directInWords(old) as any).came_back.had_it_open).toBeUndefined();
  });

  test('only the five biggest are named, the rest still count', () => {
    const many = Array.from({ length: 6 }, (_, i) => row('shared', `/p${i}`, 10 - i, 60));
    const g = readDirect(many).groups[1]!;
    expect(g.visits).toBe(60);
    expect(g.top).toHaveLength(5);
    expect(g.top[0]).toEqual({ name: '/p0', visits: 10 });
  });

  test('numbers that arrive as text are read as numbers', () => {
    const split = readDirect([{ g_kind: 'back', g_key: 'Google', g_visits: '12', g_total: '12', g_kept_all: '3' }]);
    expect(split.groups[0]).toMatchObject({ visits: 12, share: 100, own: 0, top: [{ name: 'Google', visits: 12 }] });
    expect(split.remembers).toBe(true);
  });

  test('the query never names a result after a real column (the database would pick the column)', () => {
    const sql = directSql('site_id = {site:String}');
    const columns = [
      'site_id',
      'ts',
      'type',
      'name',
      'visitor_id',
      'session_id',
      'pageview_id',
      'hostname',
      'path',
      'entry_path',
      'channel',
      'source',
      'ai_engine',
      'country',
      'revenue',
      'via',
      'link_id',
      'user_id',
    ];
    const aliases = [...sql.matchAll(/\bAS\s+([a-z_]+)\b/gi)]
      .map((m) => m[1]!.toLowerCase())
      .filter((a) => a !== 'd' && a !== 'h');
    expect(aliases.length).toBeGreaterThan(8);
    for (const a of aliases) expect(columns).not.toContain(a);
    // and it gives up by itself on a site too large for it
    expect(sql).toContain('max_execution_time');
    // only visits with no trail, and only this site's history
    expect(sql).toContain("channel = 'direct'");
    // a visit cut in two by the edge of the period is one visit, and an open tab is told apart
    expect(sql).toContain('h.h_sid != d.d_sid');
    expect(sql).toContain("via = 'reopen'");
    expect(sql.match(/site_id = \{site:String\}/g)!.length).toBe(2);
  });

  test('an AI is told the same split in words it can repeat to the owner', () => {
    const words = directInWords(
      readDirect([
        row('back', '', 9, 25),
        row('back', 'Google', 12, 25),
        row('back', 'ChatGPT', 4, 25),
        row('shared', '/blog/x', 8, 8),
        row('typed', '', 7, 7),
      ]),
    ) as any;
    expect(words.visits).toBe(40);
    expect(words.came_back.first_brought_by).toEqual([
      { source: 'Google', visits: 12 },
      { source: 'by themselves', visits: 9 },
      { source: 'ChatGPT', visits: 4 },
    ]);
    expect(words.were_sent_a_link.pages).toEqual([{ page: '/blog/x', visits: 8 }]);
    expect(words.typed_the_address).toMatchObject({ visits: 7, share_pct: 18 });
    expect(words.caution).toBeUndefined();
    // a site that forgets visitors overnight: the AI must not call them new
    expect((directInWords(readDirect([row('typed', '', 3, 3, 0)])) as any).caution).toContain(
      'Remember visitors for a year',
    );
    // too large to answer: said, not guessed
    expect(directInWords(null)).toEqual({ note: expect.stringContaining('too large') });
  });

  test('the heavy question is asked once a minute per site, however often the panel is opened', async () => {
    const site = { id: `direct-keep-${Date.now().toString(36)}`, timezone: 'UTC' } as Site;
    const p = resolvePeriod('30d', 'UTC', new Date('2026-11-13T10:00:00Z'));
    let asked = 0;
    const run = async (sql: string, params: Record<string, unknown>) => {
      asked++;
      expect(sql).toContain("channel = 'direct'");
      // the dashboard's own filter is kept; "source: Direct" is what we are explaining, so it is not applied
      // twice
      expect(params.f_country).toBe('IN');
      expect(params.f_source).toBeUndefined();
      expect(String(params.hist)).toContain('2026-07');
      return [row('typed', '', 3, 3)];
    };
    const f = { source: 'Direct', country: 'IN' };
    const [a, b] = await Promise.all([
      directSplit(site, p, f, run, 1000),
      directSplit(site, p, { channel: 'direct', country: 'IN' }, run, 2000),
    ]);
    expect(a).toEqual(b);
    expect(a!.total).toBe(3);
    expect(asked).toBe(1);
    await directSplit(site, p, f, run, 59_000);
    expect(asked).toBe(1);
    await directSplit(site, p, f, run, 62_000);
    expect(asked).toBe(2);
    // another filter is another question
    await directSplit(site, p, { source: 'Direct', country: 'US' }, async () => (asked++, []), 62_000);
    expect(asked).toBe(3);
  });

  test('a site too large to answer in time is told so, and not asked again for ten minutes; a fault is never kept', async () => {
    const site = { id: `direct-large-${Date.now().toString(36)}`, timezone: 'UTC' } as Site;
    const p = resolvePeriod('7d', 'UTC', new Date('2026-11-13T10:00:00Z'));
    let asked = 0;
    const tooLong = async () => {
      asked++;
      throw Object.assign(new Error('Timeout exceeded'), { code: '159' });
    };
    expect(await directSplit(site, p, {}, tooLong, 1000)).toBeNull();
    expect(await directSplit(site, p, {}, tooLong, 5 * 60_000)).toBeNull();
    expect(asked).toBe(1);
    expect(await directSplit(site, p, {}, tooLong, 11 * 60_000)).toBeNull();
    expect(asked).toBe(2);

    const other = { id: `direct-fault-${Date.now().toString(36)}`, timezone: 'UTC' } as Site;
    const broken = async () => {
      asked++;
      throw Object.assign(new Error('Unknown identifier'), { code: '47' });
    };
    await expect(directSplit(other, p, {}, broken, 1000)).rejects.toThrow('Unknown identifier');
    await expect(directSplit(other, p, {}, broken, 2000)).rejects.toThrow('Unknown identifier');
    expect(asked).toBe(4);
  });
});
