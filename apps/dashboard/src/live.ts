import { useEffect, useRef } from 'react';
import { withShare } from './api';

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
    setTimeout(() => {
      if (lines.get(base) === line && [...listeners.values()].every((s) => s.size === 0)) {
        es.close();
        lines.delete(base);
      }
    }, 1000);
  };
}

export function useLiveEvent<T>(base: string | null, event: string, on: (data: T) => void): void {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    if (!base) return;
    return listen(base, event, (d) => latest.current(d as T));
  }, [base, event]);
}
