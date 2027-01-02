import { useEffect, useRef } from 'react';
import { withShare } from './api';

/**
 * One live connection per site, however many parts of the screen want to hear from it. This is what makes the
 * dashboard change the same second something happens: a visit arrives, a payment company connects, or
 * someone's AI finishes a step.
 */

type Listener = (data: unknown) => void;
interface Line {
  es: EventSource;
  listeners: Map<string, Set<Listener>>;
}

const lines = new Map<string, Line>();

export function listen(base: string, event: string, fn: Listener): () => void {
  let line = lines.get(base);
  if (!line) {
    line = { es: new EventSource(withShare(`${base}/live/stream`), { withCredentials: true }), listeners: new Map() };
    lines.set(base, line);
  }
  const { es, listeners } = line;
  let set = listeners.get(event);
  if (!set) {
    const fresh = new Set<Listener>();
    listeners.set(event, fresh);
    set = fresh;
    // "open" fires again after a dropped connection comes back: a good moment to catch up.
    if (event === 'open') es.addEventListener('open', () => fresh.forEach((l) => l(null)));
    else
      es.addEventListener(event, (e) => {
        const data = JSON.parse((e as MessageEvent).data) as unknown;
        fresh.forEach((l) => l(data));
      });
  }
  const mine = set;
  mine.add(fn);
  return () => {
    mine.delete(fn);
    // Changing the period swaps every listener at once: don't drop and redial the line for that.
    setTimeout(() => {
      if (lines.get(base) === line && [...listeners.values()].every((s) => s.size === 0)) {
        es.close();
        lines.delete(base);
      }
    }, 1000);
  };
}

/** Run `on` every time this event arrives for the site. Pass null while there's no site yet. */
export function useLiveEvent<T>(base: string | null, event: string, on: (data: T) => void): void {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!base) return;
    return listen(base, event, (d) => latest.current(d as T));
  }, [base, event]);
}
