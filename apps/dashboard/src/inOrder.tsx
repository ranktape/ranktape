import {
  Children,
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const Slot = createContext<((ready: boolean) => void) | null>(null);

export function places(answered: ReadonlyArray<boolean | undefined>, late: boolean, had: readonly number[]): number[] {
  let last = Math.max(0, ...had);
  let above = true;
  return answered.map((a, i) => {
    const ok = a !== false;
    const place = had[i] || (ok && (above || late) ? ++last : 0);
    above &&= ok;
    return place;
  });
}

export function InOrder({
  children,
  waitMs = 1200,
  className = 'relative flex flex-col gap-4',
}: {
  children: ReactNode;
  waitMs?: number;
  className?: string;
}) {
  const items = Children.toArray(children);
  const count = items.length;
  const answered = useRef<Array<boolean | undefined>>([]);
  const late = useRef(false);
  const [at, setAt] = useState<number[]>([]);
  const settle = useCallback(() => {
    setAt((had) => {
      const next = places(
        Array.from({ length: count }, (_, i) => answered.current[i]),
        late.current,
        had,
      );
      return next.length === had.length && next.every((p, i) => p === had[i]) ? had : next;
    });
  }, [count]);
  useLayoutEffect(settle, [settle]);
  useLayoutEffect(() => {
    const t = setTimeout(() => {
      late.current = true;
      settle();
    }, waitMs);
    return () => clearTimeout(t);
  }, [waitMs, settle]);
  const reporters = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => (ok: boolean) => {
        if (answered.current[i] === ok) return;
        answered.current[i] = ok;
        settle();
      }),
    [count, settle],
  );
  const waiting = at.indexOf(0);
  return (
    <div className={className}>
      {items.map((child, i) => (
        <Slot.Provider key={i} value={reporters[i]!}>
          <div
            className={at[i] || i === waiting ? 'empty:hidden' : 'pointer-events-none invisible absolute inset-x-0'}
            style={{ order: at[i] || count + 1 }}
            aria-hidden={at[i] || i === waiting ? undefined : true}
          >
            {child}
          </div>
        </Slot.Provider>
      ))}
    </div>
  );
}

export function useInOrderReady(ready: boolean): void {
  const say = useContext(Slot);
  useLayoutEffect(() => {
    say?.(ready);
  }, [say, ready]);
}
