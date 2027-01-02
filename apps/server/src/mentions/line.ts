/**
 * Small lines for checks that ask other people's servers (domains, handles): never too many at once, never
 * the same server twice in a row without a pause.
 */

/**
 * Jobs for the whole server: at most `atOnce` run together and at most `most` wait. A key already waiting
 * isn't added twice.
 */
export function workLine(opts: { atOnce: number; most: number; tag: string; run: (key: string) => Promise<void> }) {
  const waiting = new Set<string>();
  let running = 0;
  const pump = (): void => {
    while (running < opts.atOnce && waiting.size) {
      const key = waiting.values().next().value as string;
      waiting.delete(key);
      running++;
      void opts
        .run(key)
        .catch((e) => console.error(`[${opts.tag}] check failed`, key, (e as Error).message))
        .finally(() => {
          running--;
          pump();
        });
    }
  };
  return {
    /** Adds keys. False when the line is full: the card says so and asks again later. */
    want(keys: string[]): boolean {
      let added = false;
      for (const k of keys) {
        if (waiting.has(k)) continue;
        if (waiting.size >= opts.most) return false;
        waiting.add(k);
        added = true;
      }
      if (added) pump();
      return true;
    },
    /** Tests: wait until the line is empty. */
    async drain(): Promise<void> {
      while (waiting.size || running) await Bun.sleep(5);
    },
  };
}

/** One question at a time to each server, with a pause after each. */
export function hostLine(gapMs: (host: string) => number) {
  const last = new Map<string, Promise<unknown>>();
  return function inLine<T>(host: string, job: () => Promise<T>): Promise<T> {
    const before = last.get(host) ?? Promise.resolve();
    const mine = before.then(job, job);
    const pause = () => Bun.sleep(gapMs(host));
    const next = mine.then(pause, pause);
    last.set(host, next);
    void next.then(() => last.get(host) === next && last.delete(host));
    return mine;
  };
}
