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

/**
 * A column that fills from the top. Cards that each wait for their own answer (and may show nothing at all)
 * would pop in whenever theirs arrives and push everything under them down: the page jumps while you read it.
 * Here every card loads at once, as before, but a card is shown only when every card above it has its answer.
 * One that is slow holds the ones under it for at most `waitMs`. Then they show without it, and when its
 * answer comes it goes under them: whatever is on screen stays where it is.
 *
 * A card says whether it has its answer with `useInOrderReady(…)`; outside a column that does nothing. One
 * that never says has nothing to wait for.
 */
const Slot = createContext<((ready: boolean) => void) | null>(null);

/**
 * The place of each card in the column: 1 is the top, 0 is not shown yet. A place once given is kept.
 * `answered`: false while a card waits for its answer, undefined for one that never waits.
 */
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
  // The cards have said whether they wait by now: what is inside speaks before what is around it.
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

/** Inside an InOrder column: this card has its answer (whether or not it shows anything). */
export function useInOrderReady(ready: boolean): void {
  const say = useContext(Slot);
  useLayoutEffect(() => {
    say?.(ready);
  }, [say, ready]);
}
