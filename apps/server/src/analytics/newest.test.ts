import { describe, expect, test } from 'bun:test';
import { newestVisits } from './sessions';

/**
 * The newest visits are found by looking at the last few hours first, then further back. Whatever the visits
 * look like, the list must be the one adding up every visit gives.
 */

const HOUR = 3_600_000;
const to = Date.UTC(2026, 11, 23, 20);
const from = to - 30 * 24 * HOUR;
const at = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

type Row = { sid: string; ts: number; page: boolean };

/** Answers like ClickHouse would, and keeps what was asked. */
function database(rows: Row[]) {
  const asked: Array<{ kind: 'pick' | 'facts' | 'all'; params: Record<string, unknown> }> = [];
  const inDates = rows.filter((r) => r.ts >= from && r.ts < to);
  const visits = (list: Row[]) => {
    const by = new Map<string, Row[]>();
    for (const r of list) by.set(r.sid, [...(by.get(r.sid) ?? []), r]);
    return [...by]
      .filter(([, rs]) => rs.some((r) => r.page))
      .map(([sid, rs]) => ({
        session_id: sid,
        started: at(Math.min(...rs.map((r) => r.ts))),
        first: Math.min(...rs.map((r) => r.ts)),
      }));
  };
  const newestFirst = <V extends { first: number; session_id: string }>(v: V[]) =>
    v.sort((a, b) => b.first - a.first || a.session_id.localeCompare(b.session_id));
  const ask = async (sql: string, params: Record<string, unknown>) => {
    if (sql.startsWith('SELECT session_id FROM')) {
      asked.push({ kind: 'pick', params });
      expect(sql).toContain("ts >= {since:DateTime64(3, 'UTC')}");
      const since = Date.parse(`${String(params.since).replace(' ', 'T')}Z`);
      return newestFirst(visits(inDates.filter((r) => r.ts >= since)))
        .slice(0, Number(params.need))
        .map((v) => ({ session_id: v.session_id }));
    }
    if (sql.includes('session_id IN {ids:Array(String)}')) {
      asked.push({ kind: 'facts', params });
      const ids = new Set(params.ids as string[]);
      return newestFirst(visits(inDates.filter((r) => ids.has(r.sid))));
    }
    asked.push({ kind: 'all', params });
    expect(sql).toContain('LIMIT {limit:UInt32} OFFSET {offset:UInt32}');
    return newestFirst(visits(inDates)).slice(Number(params.offset), Number(params.offset) + Number(params.limit));
  };
  const everything = (skip: number, take: number) =>
    newestFirst(visits(inDates))
      .slice(skip, skip + take)
      .map((v) => v.session_id);
  return { ask, asked, everything };
}

const list = (skip: number, take: number, db: ReturnType<typeof database>) =>
  newestVisits<{ session_id: string; started: string }>('1', {}, skip, take, from, to, db.ask).then((rs) =>
    rs.map((r) => r.session_id),
  );

/** A visit of a few pages, a minute apart. */
const visit = (sid: string, start: number, pages = 3): Row[] =>
  Array.from({ length: pages }, (_, i) => ({ sid, ts: start + i * 60_000, page: true }));

describe('the newest visits, without adding up every visit', () => {
  test('a busy site: the last few hours hold them, and only those visits are added up', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => visit(`s${i}`, to - i * 10 * 60_000 - 5 * 60_000)).flat();
    const db = database(rows);
    expect(await list(0, 5, db)).toEqual(db.everything(0, 5));
    expect(db.asked.map((a) => a.kind)).toEqual(['pick', 'facts']);
    expect(db.asked[0]!.params.since).toBe(at(to - 6 * HOUR));
    expect((db.asked[1]!.params.ids as string[]).length).toBe(5);
  });

  test('a visit that began earlier and went on into the last hours is not taken for a new one', async () => {
    // Opened a page 9 hours ago and another 10 minutes ago: in the last 6 hours it looks like the newest
    // visit.
    const rows = [...visit('long', to - 9 * HOUR, 1), ...visit('long', to - 10 * 60_000, 1)];
    for (let i = 0; i < 20; i++) rows.push(...visit(`s${i}`, to - (i + 1) * 15 * 60_000));
    const db = database(rows);
    expect(await list(0, 5, db)).toEqual(db.everything(0, 5));
    expect(db.everything(0, 5)).not.toContain('long');
    // It looked again, 8 times further back, and that look was right.
    expect(db.asked.map((a) => a.kind)).toEqual(['pick', 'facts', 'pick', 'facts']);
    expect(db.asked[2]!.params.since).toBe(at(to - 48 * HOUR));
  });

  test('a quiet site: it looks further back, and in the end adds up the whole dates', async () => {
    const rows = [...visit('a', from + 2 * HOUR), ...visit('b', from + 20 * 24 * HOUR), ...visit('c', to - 30 * HOUR)];
    const db = database(rows);
    expect(await list(0, 5, db)).toEqual(['c', 'b', 'a']);
    expect(db.asked.at(-1)!.kind).toBe('all');
    expect(db.asked.at(-1)!.params).toMatchObject({ limit: 5, offset: 0 });
  });

  test('time on a page alone is no visit, here as in the full list', async () => {
    const rows = [{ sid: 'ghost', ts: to - 60_000, page: false }];
    for (let i = 0; i < 10; i++) rows.push(...visit(`s${i}`, to - (i + 1) * 20 * 60_000));
    const db = database(rows);
    expect(await list(0, 3, db)).toEqual(db.everything(0, 3));
    expect(db.everything(0, 3)).not.toContain('ghost');
  });

  test('pages further down the list match too', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => visit(`s${i}`, to - i * 7 * 60_000 - 60_000)).flat();
    const db = database(rows);
    expect(await list(50, 50, db)).toEqual(db.everything(50, 50));
  });

  test('a thousand made-up sites: always the list adding up everything gives', async () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let site = 0; site < 1000; site++) {
      const rows: Row[] = [];
      const n = Math.floor(rnd() * 60);
      // Visits spread anywhere in the dates, more of them lately on some sites; a few last for hours or days.
      for (let i = 0; i < n; i++) {
        const start = to - Math.floor(rnd() ** (1 + (site % 3)) * 31 * 24 * HOUR);
        const pages = 1 + Math.floor(rnd() * 4);
        const gap = rnd() < 0.1 ? rnd() * 40 * HOUR : rnd() * 20 * 60_000;
        for (let k = 0; k < pages; k++)
          rows.push({ sid: `v${i}`, ts: Math.floor(start + k * gap), page: rnd() < 0.85 });
      }
      const db = database(rows);
      const skip = rnd() < 0.2 ? Math.floor(rnd() * 10) : 0;
      const take = 1 + Math.floor(rnd() * 8);
      expect(await list(skip, take, db)).toEqual(db.everything(skip, take));
    }
  });
});
