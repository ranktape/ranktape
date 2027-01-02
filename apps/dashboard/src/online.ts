import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useData } from './api';
import { useApp } from './context';
import { useLiveEvent } from './live';

/** What the open Live screen counts, face by face. The menu above it says the same number at the same moment. */
let seen: { base: string; people: number } | null = null;
const ears = new Set<() => void>();
const hear = (fn: () => void) => {
  ears.add(fn);
  return () => void ears.delete(fn);
};
const say = (next: typeof seen) => {
  seen = next;
  ears.forEach((fn) => fn());
};

/** The Live screen says who it sees (null: its line isn't open yet, so it knows nothing). */
export function useSeen(people: number | null) {
  const { base } = useApp();
  useEffect(() => say(people === null ? null : { base, people }), [base, people]);
  useEffect(() => () => say(null), []);
}

/** People on the site right now. Refreshes the moment a visit arrives, and every 15 seconds anyway. */
export function useOnline() {
  const { base, site } = useApp();
  // A website that waits has nobody to show.
  const asked = useData<{ visitors: number; active: number }>(site.paused ? null : `${base}/realtime`, 15_000);
  const here = useSyncExternalStore(hear, () => (seen?.base === base ? seen.people : null));
  return here === null ? asked : { ...asked, data: { active: asked.data?.active ?? here, visitors: here } };
}

/**
 * Each time it goes up, somebody has just arrived. In a rush not every one of them: a light that never rests
 * says nothing.
 */
const REST_MS = 1400;
export function useArrivals(): number {
  const { base, route, site } = useApp();
  const [n, setN] = useState(0);
  const last = useRef(0);
  // The Live screen shows the real thing.
  useLiveEvent<Array<{ kind: string }>>(route.view === 'live' || site.paused ? null : base, 'feed', (items) => {
    if (document.hidden || Date.now() - last.current < REST_MS || !items.some((i) => i.kind === 'arrive')) return;
    last.current = Date.now();
    setN((x) => x + 1);
  });
  return n;
}
