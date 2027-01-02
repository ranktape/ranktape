import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepRoom } from './room';

/**
 * Whether a part of the page is on screen, or close enough to be soon.
 *
 * The main screen used to ask for every card at once, the ones far below and the tabs nobody had opened too,
 * and then kept every one of them up to date while visits arrived. A card now loads as it comes within most
 * of a screen of view, and while it is out of sight it waits; the moment it is back it catches up. Grafana
 * has done the same for its dashboards since 2019 (v6.2).
 */
export interface Onscreen {
  readonly now: boolean;
  /** Told each time `now` changes. Returns the way to stop listening. */
  watch(fn: () => void): () => void;
  /** What loads for this part of the page says it couldn't (a Failure), or that it can again (null). */
  fail?(id: string, f: Failure | null): void;
  /** What is failing now, and a way to hear when that changes. */
  failures?(): Failure[];
  watchFail?(fn: () => void): () => void;
}

/** Something a card needed couldn't be had, after its own retries. `retry` asks again now. */
interface Failure {
  retry: () => void;
}
interface FailSink {
  fail(id: string, f: Failure | null): void;
}
/**
 * A card listens here for what fails inside it (api.ts useData reports), so one endpoint failing shows
 * "Couldn't load this" in its own card only, and every other card goes on working.
 */
export const FailContext = createContext<FailSink | null>(null);

/** A card's own list of what failed in it, and the sink to hand down through FailContext. */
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

/** What is failing for a part of the page that loads near the screen (its `where`), kept up to date. */
export function useFailing(where: Onscreen | null | undefined): Failure[] {
  const [list, setList] = useState<Failure[]>(() => where?.failures?.() ?? []);
  useEffect(() => {
    if (!where?.watchFail) return;
    setList(where.failures!());
    return where.watchFail(() => setList(where.failures!()));
  }, [where]);
  return list;
}

/**
 * A page that is shown when everything on it has come (components/AtOnce.tsx): each question on it says so
 * here.
 */
export interface Hold {
  asks(id: string): void;
  came(id: string): void;
}
export const HoldContext = createContext<Hold | null>(null);

/** Cards share theirs with what they hold, so a list inside a card waits with it. */
export const OnscreenContext = createContext<Onscreen | null>(null);

/** How far ahead of the screen a card starts loading: three quarters of a screen above and below. */
const AHEAD = '75% 0px';
/**
 * Once somebody scrolls, what they haven't reached yet is asked for from two and a half screens away. On a
 * slow network the cards below are then full before they are seen, so nothing grows under the reader's eyes.
 * Somebody who never scrolls asks for no more than before, and a card that far down isn't kept up to date
 * until it comes near.
 */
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
  /** Has been near the screen at least once. */
  seen: boolean;
}

/** `room`: the card's name for its height (room.ts), so what is under it doesn't jump when its numbers come. */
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
      // A browser without it (very old) loads everything, as before.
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
            // Asked for once, and then it waits like any card out of sight.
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
