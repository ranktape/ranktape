import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useData } from './api';
import { useApp } from './context';
import { useLiveEvent } from './live';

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

export function useSeen(people: number | null) {
  const { base } = useApp();
  useEffect(() => say(people === null ? null : { base, people }), [base, people]);
  useEffect(() => () => say(null), []);
}

export function useOnline() {
  const { base, site } = useApp();
  const asked = useData<{ visitors: number; active: number }>(site.paused ? null : `${base}/realtime`, 15_000);
  const here = useSyncExternalStore(hear, () => (seen?.base === base ? seen.people : null));
  return here === null ? asked : { ...asked, data: { active: asked.data?.active ?? here, visitors: here } };
}

const REST_MS = 1400;
export function useArrivals(): number {
  const { base, route, site } = useApp();
  const [n, setN] = useState(0);
  const last = useRef(0);
  useLiveEvent<Array<{ kind: string }>>(route.view === 'live' || site.paused ? null : base, 'feed', (items) => {
    if (document.hidden || Date.now() - last.current < REST_MS || !items.some((i) => i.kind === 'arrive')) return;
    last.current = Date.now();
    setN((x) => x + 1);
  });
  return n;
}
