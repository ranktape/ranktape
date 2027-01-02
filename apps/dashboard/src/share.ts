/**
 * One trip to the server for the same question asked at the same moment. Three cards on the dashboard want
 * the overview; they ask once and all get that answer.
 *
 * An answer is only shared while nothing says the data has changed since the question was asked. A visit
 * arriving, something being saved, a timer saying "look again": each of those is a change, and whoever asks
 * after it gets a new trip, never the answer to a question from before. Nothing is kept once an answer has
 * arrived.
 *
 * Someone who stops waiting (a tab you left, a card scrolled away and gone) says so with their `signal`. When
 * everyone who asked has gone, the trip is called off, so moving fast between tabs never leaves a queue of
 * questions nobody will read. A caller without a signal always stays, so their trip is never called off.
 */
export function sharing<T>(run: (key: string, signal: AbortSignal) => Promise<T>) {
  let changes = 0;
  const going = new Map<string, { since: number; answer: Promise<T>; waiting: number; stop: AbortController }>();
  return {
    /** Something says the data may have changed: answers already on their way were made before it. */
    changed(): void {
      changes++;
    },
    /** How many changes so far (an answer seen at one count is still current while the count hasn't moved). */
    version: (): number => changes,
    ask(key: string, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Gone', 'AbortError'));
      let entry = going.get(key);
      if (!entry || entry.since !== changes) {
        const stop = new AbortController();
        const fresh = { since: changes, answer: run(key, stop.signal), waiting: 0, stop };
        going.set(key, fresh);
        const done = () => {
          if (going.get(key) === fresh) going.delete(key);
        };
        fresh.answer.then(done, done);
        entry = fresh;
      }
      const mine = entry;
      if (!signal) {
        mine.waiting = Infinity;
        return mine.answer;
      }
      mine.waiting++;
      signal.addEventListener(
        'abort',
        () => {
          mine.waiting--;
          if (mine.waiting > 0) return;
          // Nobody is waiting for it any more: called off, and the next ask is a new trip.
          if (going.get(key) === mine) going.delete(key);
          mine.stop.abort();
        },
        { once: true },
      );
      return mine.answer;
    },
    /** How many questions are on their way. */
    size: (): number => going.size,
  };
}
