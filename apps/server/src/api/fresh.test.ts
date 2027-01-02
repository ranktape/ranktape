import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { InsertBuffer } from '../db/clickhouse';
import { addRead } from '../db/cost';
import { asked, dataChanged, datesKey, freshAnswer, rowsSaved, standsFor } from './fresh';
import { TooBusy } from '../db/line';
import { publish, subscribe } from '../live/live';

const wait = (ms: number) => Bun.sleep(ms);
let n = 0;
const site = () => `fresh-test-${++n}`;

describe('reports stay fresh and cheap', () => {
  test('tabs asking at once share one piece of work, and the same data never costs a second', async () => {
    const id = site();
    let runs = 0;
    const work = async () => ++runs;
    const [a, b] = await Promise.all([freshAnswer(id, 'r', work), freshAnswer(id, 'r', work)]);
    expect([a, b]).toEqual([1, 1]);
    expect(await freshAnswer(id, 'r', work)).toBe(1);
    expect(runs).toBe(1);
  });

  test('new data is in the very next answer', async () => {
    const id = site();
    let runs = 0;
    const work = async () => ++runs;
    expect(await freshAnswer(id, 'r', work)).toBe(1);
    dataChanged(id);
    expect(await freshAnswer(id, 'r', work)).toBe(2);
  });

  test('rows saved while a report runs are not missed by the next one', async () => {
    const id = site();
    let release = () => {};
    const slow = freshAnswer(id, 'r', () => new Promise<string>((r) => (release = () => r('old'))));
    dataChanged(id);
    expect(await freshAnswer(id, 'r', async () => 'new')).toBe('new');
    release();
    expect(await slow).toBe('old');
  });

  test('a failure is not remembered, and sites and reports keep apart', async () => {
    const id = site();
    await expect(freshAnswer(id, 'r', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await freshAnswer(id, 'r', async () => 'ok')).toBe('ok');
    expect(await freshAnswer(id, 'other', async () => 'other')).toBe('other');
    expect(await freshAnswer(site(), 'r', async () => 'elsewhere')).toBe('elsewhere');
  });

  test('while the database is too busy, the last answer shows for a moment instead of an error', async () => {
    const id = site();
    let busy = false;
    let runs = 0;
    const work = async () => {
      if (busy) throw new TooBusy('now');
      return ++runs;
    };
    expect(await freshAnswer(id, 'k', work)).toBe(1);
    dataChanged(id);
    busy = true;
    expect(await freshAnswer(id, 'k', work)).toBe(1);
    // Never seen before: nothing to show, so the dashboard hears "busy" and asks again by itself.
    await expect(freshAnswer(id, 'other', work)).rejects.toBeInstanceOf(TooBusy);
    // Any other failure is never covered up.
    await expect(freshAnswer(site(), 'k', async () => Promise.reject(new Error('bad SQL')))).rejects.toThrow('bad SQL');
  });

  test('a report made of many questions is worked out again at most once in its steady time, even on a busy site', async () => {
    const id = site();
    let runs = 0;
    const work = async () => ++runs;
    expect(await freshAnswer(id, 'story', work, 80)).toBe(1);
    dataChanged(id);
    expect(await freshAnswer(id, 'story', work, 80)).toBe(1);
    // Without one, new data is in the very next answer.
    expect(await freshAnswer(id, 'chart', work)).toBe(2);
    dataChanged(id);
    expect(await freshAnswer(id, 'chart', work)).toBe(3);
    await wait(100);
    expect(await freshAnswer(id, 'story', work, 80)).toBe(4);
  });

  test('open dashboards are told when data changes', () => {
    const id = site();
    const heard: string[] = [];
    publish(id, 'nobody', {});
    const off = subscribe(id, (event) => heard.push(event));
    dataChanged(id);
    off();
    expect(heard).toEqual(['data']);
  });
});

describe('a very big site', () => {
  afterEach(() => void setSystemTime());
  /** What the database says after a question that read this many rows. */
  const read = (rows: number) => addRead({ 'x-clickhouse-summary': JSON.stringify({ read_rows: String(rows) }) });
  const later = (ms: number) => void setSystemTime(new Date(Date.now() + ms));
  const report = (rows: number) => {
    const r = { runs: 0, work: async () => (read(rows), ++r.runs) };
    return r;
  };

  test('its heavy reports stand while visits come in, longer the more they read; a small report stays live', async () => {
    expect([standsFor(999_999), standsFor(1_000_000), standsFor(10_000_000), standsFor(4_000_000_000)]).toEqual([
      0, 2_000, 20_000, 120_000,
    ]);
    const id = site();
    const heavy = report(12_000_000);
    const light = report(600_000);
    await freshAnswer(id, 'heavy', heavy.work);
    await freshAnswer(id, 'light', light.work);
    for (let i = 0; i < 10; i++) {
      later(2_000);
      rowsSaved(id);
      expect(await freshAnswer(id, 'heavy', heavy.work)).toBe(1);
      expect(await freshAnswer(id, 'light', light.work)).toBe(i + 2);
    }
    expect(heavy.runs).toBe(1);
  });

  test('then the last answer shows at once, and open dashboards are told when the next one is there', async () => {
    const id = site();
    let release = () => {};
    let runs = 0;
    const work = () => (
      read(2_000_000),
      ++runs === 1 ? Promise.resolve('first') : new Promise<string>((r) => (release = () => r('second')))
    );
    expect(await freshAnswer(id, 'k', work)).toBe('first');
    later(11_000);
    rowsSaved(id);
    // Two people look at the same time: both see the last answer now, and one new one is made for both.
    expect(await Promise.all([freshAnswer(id, 'k', work), freshAnswer(id, 'k', work)])).toEqual(['first', 'first']);
    expect(runs).toBe(2);
    later(10_500);
    const heard: string[] = [];
    const off = subscribe(id, (e) => heard.push(e));
    release();
    await wait(5);
    off();
    expect(heard).toEqual(['data']);
    expect(await freshAnswer(id, 'k', work)).toBe('second');
    expect(runs).toBe(2);
  });

  test("somebody's own change is in the very next answer, however heavy the report", async () => {
    const id = site();
    const r = report(50_000_000);
    expect(await freshAnswer(id, 'k', r.work)).toBe(1);
    dataChanged(id);
    expect(await freshAnswer(id, 'k', r.work)).toBe(2);
  });

  test('the last visit is never missed: dashboards are told when the answer stops standing', async () => {
    const id = site();
    const r = report(8_000_000);
    await freshAnswer(id, 'k', r.work);
    rowsSaved(id);
    later(15_950);
    const heard: string[] = [];
    const off = subscribe(id, (e) => heard.push(e));
    expect(await freshAnswer(id, 'k', r.work)).toBe(1);
    expect(heard).toEqual([]);
    await wait(100);
    off();
    expect(heard).toEqual(['data']);
  });

  test('a report made from others is as old as its oldest part, and never made from an answer on its way out', async () => {
    const id = site();
    const part = report(25_000_000);
    const whole = async () => `made from ${await freshAnswer(id, 'part', part.work)}`;
    await freshAnswer(id, 'part', part.work);
    later(40_000);
    rowsSaved(id);
    expect(await freshAnswer(id, 'whole', whole)).toBe('made from 1');
    // The part is 55 seconds old here and the whole only 15: it goes with its part, not 50 seconds after it
    // was made.
    later(15_000);
    rowsSaved(id);
    expect(await freshAnswer(id, 'whole', whole)).toBe('made from 1');
    await wait(5);
    expect(await freshAnswer(id, 'whole', whole)).toBe('made from 2');
  });

  test('when the next answer fails, the last one stays, the log says so, and it is not tried again at once', async () => {
    const id = site();
    let runs = 0;
    const work = async () => {
      read(2_000_000);
      if (++runs === 2) throw new Error('the database went away');
      return runs;
    };
    expect(await freshAnswer(id, 'k', work)).toBe(1);
    later(11_000);
    rowsSaved(id);
    const said: unknown[][] = [];
    const error = console.error;
    console.error = (...a) => void said.push(a);
    try {
      expect(await freshAnswer(id, 'k', work)).toBe(1);
      await wait(5);
      expect(await freshAnswer(id, 'k', work)).toBe(1);
      expect(runs).toBe(2);
      expect(String(said)).toContain('the database went away');
      later(31_000);
      expect(await freshAnswer(id, 'k', work)).toBe(1);
      await wait(5);
      expect(await freshAnswer(id, 'k', work)).toBe(3);
    } finally {
      console.error = error;
    }
  });

  test('an answer from long ago is never shown as if it were now', async () => {
    const id = site();
    const r = report(10_000_000);
    await freshAnswer(id, 'k', r.work);
    rowsSaved(id);
    later(16 * 60_000);
    expect(await freshAnswer(id, 'k', r.work)).toBe(2);
  });

  test('a slow report asked for again while it is being made is made once', async () => {
    const id = site();
    await freshAnswer(id, 'known to be heavy', report(5_000_000).work);
    let release = () => {};
    let runs = 0;
    const work = () => (runs++, new Promise<string>((r) => (release = () => r('done'))));
    const first = freshAnswer(id, 'k', work);
    later(1_500);
    rowsSaved(id);
    const second = freshAnswer(id, 'k', work);
    release();
    expect(await Promise.all([first, second])).toEqual(['done', 'done']);
    expect(runs).toBe(1);
  });

  test('"today" after midnight is a new question; "the last 24 hours" is one question all day', () => {
    const c = { req: { path: '/api/sites/x/overview', query: () => ({ period: 'today', share: 'secret' }) } };
    const day = (d: number) => ({
      key: 'today',
      from: new Date(Date.UTC(2026, 11, d)),
      to: new Date(Date.UTC(2026, 11, d, 23, 59)),
    });
    expect(asked(c, day(24))).not.toBe(asked(c, day(25)));
    expect(asked(c, day(24))).not.toContain('secret');
    const now = Date.UTC(2026, 11, 24, 12);
    const last24 = (at: number) => ({ key: '24h', from: new Date(at - 86_400_000), to: new Date(at) });
    expect(datesKey(last24(now), now)).toBe(datesKey(last24(now + 90_000), now + 90_000));
    // Dates that ended are their own question, to the minute.
    expect(datesKey(last24(now), now + 3_600_000)).not.toBe(datesKey(last24(now + 90_000), now + 3_600_000));
  });
});

describe('saving visits', () => {
  type Row = { site_id: string };
  const buffer = (insert: (table: string, values: unknown[]) => Promise<unknown>) => {
    const b = new InsertBuffer<Row>('t', 5000, insert);
    b.auto = true;
    return b;
  };

  test('a quiet site is saved within a fraction of a second', async () => {
    const saved: number[] = [];
    const b = buffer(async (_t, v) => saved.push(v.length));
    b.push({ site_id: 'a' });
    b.push({ site_id: 'a' });
    expect(saved).toEqual([]);
    await wait(250);
    expect(saved).toEqual([2]);
    b.stop();
  });

  test('a busy site saves at most twice a second, and nothing is left behind', async () => {
    let saves = 0;
    let rows = 0;
    const b = buffer(async (_t, v) => {
      saves++;
      rows += v.length;
    });
    for (let i = 0; i < 24; i++) {
      b.push({ site_id: 'a' });
      await wait(50);
    }
    await wait(700);
    expect(rows).toBe(24);
    expect(saves).toBeLessThanOrEqual(4);
    b.stop();
  });

  test('a failed save keeps its rows and tries again', async () => {
    let tries = 0;
    const saved: unknown[] = [];
    const b = new InsertBuffer<Row>('t', 5000, async (_t, v) => {
      if (++tries === 1) throw new Error('down');
      saved.push(...v);
    });
    const error = console.error;
    console.error = () => {};
    try {
      b.push({ site_id: 'a' });
      await b.flush();
      expect(saved).toEqual([]);
      expect(b.size).toBe(1);
      b.retry();
      expect(saved).toEqual([]);
      await wait(1050);
      b.retry();
      await b.flush();
      expect(saved).toEqual([{ site_id: 'a' }]);
      expect(b.size).toBe(0);
    } finally {
      console.error = error;
    }
  });

  test('nothing waits on a timer unless the server is running', async () => {
    let saves = 0;
    const b = new InsertBuffer<Row>('t', 5000, async () => saves++);
    b.push({ site_id: 'a' });
    await wait(200);
    expect(saves).toBe(0);
    await b.flush();
    expect(saves).toBe(1);
  });
});

describe('a busy site and its open dashboards', () => {
  test('told at once, then at most every 2 seconds, and the last change is never missed', async () => {
    const id = site();
    const heard: number[] = [];
    const off = subscribe(id, (event) => event === 'data' && heard.push(Date.now()));
    const start = Date.now();
    for (let i = 0; i < 6; i++) dataChanged(id);
    expect(heard.length).toBe(1);
    await wait(2100);
    expect(heard.length).toBe(2);
    expect(heard[1]! - start).toBeGreaterThanOrEqual(1950);
    off();
  });

  test('reports are worked out again as soon as data changes, before dashboards are told', async () => {
    const id = site();
    let runs = 0;
    const work = async () => ++runs;
    expect(await freshAnswer(id, 'k', work)).toBe(1);
    dataChanged(id);
    dataChanged(id);
    expect(await freshAnswer(id, 'k', work)).toBe(2);
  });
});
