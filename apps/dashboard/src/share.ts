export function sharing<T>(run: (key: string, signal: AbortSignal) => Promise<T>) {
  let changes = 0;
  const going = new Map<string, { since: number; answer: Promise<T>; waiting: number; stop: AbortController }>();
  return {
    changed(): void {
      changes++;
    },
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
          if (going.get(key) === mine) going.delete(key);
          mine.stop.abort();
        },
        { once: true },
      );
      return mine.answer;
    },
    size: (): number => going.size,
  };
}
