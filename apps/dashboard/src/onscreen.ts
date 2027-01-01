import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepRoom } from './room';

export interface Onscreen {
  readonly now: boolean;
  watch(fn: () => void): () => void;
  fail?(id: string, f: Failure | null): void;
  failures?(): Failure[];
  watchFail?(fn: () => void): () => void;
}

interface Failure {
  retry: () => void;
}
interface FailSink {
  fail(id: string, f: Failure | null): void;
}
export const FailContext = createContext<FailSink | null>(null);

export function useFailures(): { sink: FailSink; failing: Failure[] } {
  const [failing, setFailing] = useState<ReadonlyMap<string, Failure>>(() => new Map());
  const sink = useMemo<FailSink>(
    () => ({
      fail: (id, f) =>
        setFailing((m) => {
          if (f ? m.get(id) === f : !m.has(id)) return m;
          const n = new Map(m);
          if (f) n.set(id, f);
          else n.delete(id);
          return n;
        }),
    }),
    [],
  );
  return { sink, failing: [...failing.values()] };
}

export function useFailing(where: Onscreen | null | undefined): Failure[] {
  const [list, setList] = useState<Failure[]>(() => where?.failures?.() ?? []);
  useEffect(() => {
    if (!where?.watchFail) return;
    setList(where.failures!());
    return where.watchFail(() => setList(where.failures!()));
  }, [where]);
  return list;
}

export interface Hold {
  asks(id: string): void;
  came(id: string): void;
}
export const HoldContext = createContext<Hold | null>(null);

export const OnscreenContext = createContext<Onscreen | null>(null);

const AHEAD = '75% 0px';
const FAR = '75% 0px 250% 0px';
const waiting = new Set<() => void>();
let scrolled = false;
const onScroll = () => {
  scrolled = true;
  removeEventListener('scroll', onScroll, true);
  for (const go of [...waiting]) go();
  waiting.clear();
};
if (typeof addEventListener === 'function') addEventListener('scroll', onScroll, { capture: true, passive: true });

export interface Near<E extends Element> {
  ref: (el: E | null) => void;
  where: Onscreen;
  seen: boolean;
}

export function useOnscreen<E extends Element>(room?: string): Near<E> {
  const [seen, setSeen] = useState(false);
  const state = useRef<{ now: boolean; fns: Set<() => void>; where: Onscreen } | null>(null);
  if (!state.current) {
    const s = {
      now: false,
      fns: new Set<() => void>(),
      failed: new Map<string, Failure>(),
      failFns: new Set<() => void>(),
      where: null as unknown as Onscreen,
    };
    s.where = {
      get now() {
        return s.now;
      },
      watch(fn) {
        s.fns.add(fn);
        return () => s.fns.delete(fn);
      },
      fail(id, f) {
        if (f ? s.failed.get(id) === f : !s.failed.has(id)) return;
        if (f) s.failed.set(id, f);
        else s.failed.delete(id);
        for (const fn of [...s.failFns]) fn();
      },
      failures: () => [...s.failed.values()],
      watchFail(fn) {
        s.failFns.add(fn);
        return () => s.failFns.delete(fn);
      },
    };
    state.current = s;
  }
  const io = useRef<IntersectionObserver | null>(null);
  const leave = useRef<(() => void) | null>(null);
  const free = useRef<(() => void) | null>(null);
  const ref = useCallback(
    (el: E | null) => {
      const s = state.current!;
      const set = (now: boolean) => {
        if (now) setSeen(true);
        if (s.now === now) return;
        s.now = now;
        for (const fn of [...s.fns]) fn();
      };
      io.current?.disconnect();
      io.current = null;
      leave.current?.();
      leave.current = null;
      free.current?.();
      free.current = el instanceof HTMLElement && room ? keepRoom(el, room) : null;
      if (!el) return;
      if (typeof IntersectionObserver === 'undefined') return set(true);
      io.current = new IntersectionObserver((entries) => set(entries[entries.length - 1]!.isIntersecting), {
        rootMargin: AHEAD,
      });
      io.current.observe(el);
      const early = () => {
        const far = new IntersectionObserver(
          (entries) => {
            if (!entries.some((e) => e.isIntersecting)) return;
            far.disconnect();
            if (s.now) return;
            s.now = true;
            for (const fn of [...s.fns]) fn();
            s.now = false;
          },
          { rootMargin: FAR },
        );
        far.observe(el);
        leave.current = () => far.disconnect();
      };
      if (scrolled) early();
      else {
        waiting.add(early);
        leave.current = () => waiting.delete(early);
      }
    },
    [room],
  );
  return { ref, where: state.current.where, seen };
}
