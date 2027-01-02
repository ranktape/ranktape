import { describe, expect, test } from 'bun:test';
import { sharing } from './share';

/** A question the test answers when it chooses to. */
function server() {
  const asked: string[] = [];
  const waiting: Array<{ key: string; answer: (v: string) => void; fail: (e: Error) => void }> = [];
  const run = (key: string) =>
    new Promise<string>((answer, fail) => {
      asked.push(key);
      waiting.push({ key, answer, fail });
    });
  return { asked, waiting, run };
}

describe('the same question asked at the same moment', () => {
  test('goes to the server once, and everyone gets that answer', async () => {
    const s = server();
    const shared = sharing(s.run);
    const all = [shared.ask('/overview'), shared.ask('/overview'), shared.ask('/overview'), shared.ask('/realtime')];
    expect(s.asked).toEqual(['/overview', '/realtime']);
    s.waiting[0]!.answer('27 visitors');
    s.waiting[1]!.answer('3 online');
    expect(await Promise.all(all)).toEqual(['27 visitors', '27 visitors', '27 visitors', '3 online']);
    // Nothing is kept once the answer is here: asking again is a new trip.
    expect(shared.size()).toBe(0);
    void shared.ask('/overview');
    expect(s.asked).toEqual(['/overview', '/realtime', '/overview']);
  });

  test('a visit arriving while an answer is on its way means the next ask is a new trip, never the old answer', async () => {
    const s = server();
    const shared = sharing(s.run);
    const before = shared.ask('/overview');
    // A visit arrives (or something is saved): what is on its way was asked before it.
    shared.changed();
    const after = shared.ask('/overview');
    const alsoAfter = shared.ask('/overview');
    expect(s.asked).toEqual(['/overview', '/overview']);
    s.waiting[0]!.answer('27 visitors');
    s.waiting[1]!.answer('28 visitors');
    expect(await before).toBe('27 visitors');
    expect(await after).toBe('28 visitors');
    // The two that asked after the change share the new trip.
    expect(await alsoAfter).toBe('28 visitors');
    expect(shared.size()).toBe(0);
  });

  test('the slow old answer arriving late does not take the place of the new question', async () => {
    const s = server();
    const shared = sharing(s.run);
    const old = shared.ask('/overview');
    shared.changed();
    const fresh = shared.ask('/overview');
    // The new one answers first, then the old one.
    s.waiting[1]!.answer('28 visitors');
    expect(await fresh).toBe('28 visitors');
    expect(shared.size()).toBe(0);
    const again = shared.ask('/overview');
    s.waiting[0]!.answer('27 visitors');
    await old;
    // The old answer finishing must not close the question that is on its way now.
    expect(shared.size()).toBe(1);
    void shared.ask('/overview');
    expect(s.asked).toHaveLength(3);
    s.waiting[2]!.answer('29 visitors');
    expect(await again).toBe('29 visitors');
  });

  test('a failure is told to everyone who asked, is not kept, and the next ask tries again', async () => {
    const s = server();
    const shared = sharing(s.run);
    const a = shared.ask('/overview');
    const b = shared.ask('/overview');
    s.waiting[0]!.fail(new Error('no line'));
    await expect(a).rejects.toThrow('no line');
    await expect(b).rejects.toThrow('no line');
    expect(shared.size()).toBe(0);
    const c = shared.ask('/overview');
    expect(s.asked).toHaveLength(2);
    s.waiting[1]!.answer('27 visitors');
    expect(await c).toBe('27 visitors');
  });
});

describe('a question nobody waits for any more', () => {
  /** Like server(), but each trip remembers whether it was called off. */
  function stoppable() {
    const trips: Array<{ key: string; signal: AbortSignal; answer: (v: string) => void }> = [];
    const run = (key: string, signal: AbortSignal) =>
      new Promise<string>((answer, fail) => {
        trips.push({ key, signal, answer });
        signal.addEventListener('abort', () => fail(new DOMException('called off', 'AbortError')));
      });
    return { trips, run };
  }

  test('is called off when the last one who asked has gone (a tab you left), and the next ask is a new trip', async () => {
    const s = stoppable();
    const shared = sharing(s.run);
    const a = new AbortController();
    const b = new AbortController();
    const one = shared.ask('/sources', a.signal).catch((e: Error) => e.name);
    const two = shared.ask('/sources', b.signal).catch((e: Error) => e.name);
    expect(s.trips.length).toBe(1);
    a.abort();
    expect(s.trips[0]!.signal.aborted).toBe(false);
    b.abort();
    expect(s.trips[0]!.signal.aborted).toBe(true);
    expect(await one).toBe('AbortError');
    expect(await two).toBe('AbortError');
    expect(shared.size()).toBe(0);
    void shared.ask('/sources', new AbortController().signal);
    expect(s.trips.length).toBe(2);
  });

  test('someone who asked without a way to leave keeps the trip going', async () => {
    const s = stoppable();
    const shared = sharing(s.run);
    const gone = new AbortController();
    void shared.ask('/overview', gone.signal).catch(() => undefined);
    const stays = shared.ask('/overview');
    gone.abort();
    expect(s.trips[0]!.signal.aborted).toBe(false);
    s.trips[0]!.answer('27 visitors');
    expect(await stays).toBe('27 visitors');
  });

  test('asking with a signal that has already gone sends nothing', async () => {
    const s = stoppable();
    const shared = sharing(s.run);
    const gone = new AbortController();
    gone.abort();
    await shared.ask('/overview', gone.signal).catch(() => undefined);
    expect(s.trips.length).toBe(0);
  });
});
