import { describe, expect, test } from 'bun:test';
import { asking, makeLine, SAVING_VISITS, TooBusy, type Lane } from './line';

/** A question that finishes when the test says so. */
function held() {
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  return { done, work: () => finished };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('the line at the database door', () => {
  test('never more questions with the database than it allows', async () => {
    const line = makeLine(3);
    let now = 0;
    let most = 0;
    const jobs = Array.from({ length: 20 }, () =>
      line.turn(async () => {
        most = Math.max(most, ++now);
        await Bun.sleep(2);
        now--;
      }),
    );
    await Promise.all(jobs);
    expect(most).toBe(3);
    expect(line.stats()).toEqual({ working: 0, waiting: 0, turnedAway: 0 });
  });

  test('what a person sees first goes first, background work last', async () => {
    const line = makeLine(1);
    const busy = held();
    const order: string[] = [];
    const first = line.turn(busy.work);
    const ask = (lane: Lane, name: string) =>
      asking({ lane, site: 's' }, () => line.turn(async () => void order.push(name)));
    const all = [ask('later', 'job'), ask('soon', 'deep report'), ask('now', 'top numbers')];
    busy.done();
    await Promise.all([first, ...all]);
    expect(order).toEqual(['top numbers', 'deep report', 'job']);
  });

  test('websites take turns: fifty tabs on one site cannot hold another site up', async () => {
    const line = makeLine(1);
    const busy = held();
    const order: string[] = [];
    const first = line.turn(busy.work);
    const ask = (site: string, name: string) =>
      asking({ lane: 'now', site }, () => line.turn(async () => void order.push(name)));
    const all = [...Array.from({ length: 5 }, (_, i) => ask('big', `big ${i}`)), ask('small', 'small')];
    busy.done();
    await Promise.all([first, ...all]);
    expect(order.indexOf('small')).toBe(1);
  });

  test('one website never takes every place: another site starts at once, the big one keeps its order', async () => {
    const line = makeLine(4, undefined, undefined, 2);
    const order: string[] = [];
    let bigNow = 0;
    let bigMost = 0;
    const slow = Array.from({ length: 10 }, () => held());
    const big = slow.map((h, i) =>
      asking({ lane: i < 8 ? 'soon' : 'now', site: 'big' }, () =>
        line.turn(async () => {
          bigMost = Math.max(bigMost, ++bigNow);
          order.push(i < 8 ? `big soon ${i}` : `big now ${i}`);
          await h.work();
          bigNow--;
        }),
      ),
    );
    await tick();
    const small = asking({ lane: 'soon', site: 'small' }, () => line.turn(async () => void order.push('small')));
    await tick();
    // The big site holds 2 places; the small site's question went in at once, before any big one finished.
    expect(order).toEqual(['big soon 0', 'big soon 1', 'small']);
    await small;
    slow[0]!.done();
    await tick();
    await tick();
    // A place freed by the big site goes to its own top numbers first.
    expect(order.slice(3)).toEqual(['big now 8']);
    for (const h of slow) h.done();
    await Promise.all(big);
    expect(bigMost).toBe(2);
    expect(line.stats()).toEqual({ working: 0, waiting: 0, turnedAway: 0 });
  });

  test('saving visits is never held to a share', async () => {
    const line = makeLine(4, undefined, undefined, 1);
    const slow = [held(), held(), held()];
    const all = slow.map((h) => asking({ lane: 'now', site: SAVING_VISITS }, () => line.turn(h.work)));
    await tick();
    expect(line.stats()).toEqual({ working: 3, waiting: 0, turnedAway: 0 });
    for (const h of slow) h.done();
    await Promise.all(all);
  });

  test('a question that would wait too long is turned away, and the line carries on', async () => {
    const line = makeLine(1, { now: 20, soon: 20, later: 20 });
    const busy = held();
    const first = line.turn(busy.work);
    const late = asking({ lane: 'now', site: 's' }, () => line.turn(async () => 'answer'));
    await expect(late).rejects.toBeInstanceOf(TooBusy);
    expect(line.stats()).toEqual({ working: 1, waiting: 0, turnedAway: 1 });
    busy.done();
    await first;
    expect(await line.turn(async () => 'next')).toBe('next');
    expect(line.stats().working).toBe(0);
  });

  test('a line already too long turns a new question away at once', async () => {
    const line = makeLine(1, undefined, 2);
    const busy = held();
    const first = line.turn(busy.work);
    const waiting = [line.turn(async () => 1), line.turn(async () => 2)];
    await expect(line.turn(async () => 3)).rejects.toBeInstanceOf(TooBusy);
    busy.done();
    expect(await Promise.all([first, ...waiting])).toEqual([undefined, 1, 2]);
  });

  test('a question that fails still hands its turn on', async () => {
    const line = makeLine(1);
    await expect(line.turn(async () => Promise.reject(new Error('bad SQL')))).rejects.toThrow('bad SQL');
    await tick();
    expect(await line.turn(async () => 'fine')).toBe('fine');
    expect(line.stats()).toEqual({ working: 0, waiting: 0, turnedAway: 0 });
  });
});

describe('every read waits in the line', () => {
  test('nothing but db/clickhouse.ts talks to the database client, and it reads in one place', async () => {
    const root = `${import.meta.dir}/..`;
    const offenders: string[] = [];
    for await (const f of new Bun.Glob('**/*.ts').scan({ cwd: root })) {
      if (f.endsWith('.test.ts') || f === 'db/clickhouse.ts') continue;
      const text = await Bun.file(`${root}/${f}`).text();
      if (/createClient\(|import\s*\{[^}]*\bch\b[^}]*\}\s*from\s*'[^']*clickhouse'/.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
    const own = await Bun.file(`${root}/db/clickhouse.ts`).text();
    // query(), which takes its turn first.
    expect(own.match(/\bch\.query\(/g)?.length).toBe(1);
  });
});
