import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePhone } from '../media';
import { HoldContext, type Hold } from '../onscreen';

/** How tall a card usually is, on a wide screen and on a phone. */
export type Room = [wide: number, phone: number];

/**
 * What a card draws while its own answer is still coming: the same empty shape that stood there before the
 * page was shown. It used to draw nothing, and when its answer took more than AtOnce's four seconds it pushed
 * the page down as it came.
 */
export function StillComing({ room }: { room: Room }) {
  return (
    <div
      className="card"
      role="status"
      aria-busy="true"
      aria-label="Loading"
      style={{ height: room[usePhone() ? 1 : 0] }}
    />
  );
}

/**
 * A page whose first cards come from different questions: shown at once, when all of them have been answered.
 * Without it each card appeared above one already being read and pushed it down. Until then its cards stand
 * there empty, as tall as they usually are (`rooms`, on a wide screen and on a phone; 0 where it has none),
 * never a spinner in place of the page. Four seconds at most: then what is here is shown, and a card above it
 * whose answer is still on its way keeps its empty place (StillComing). Coming back to the page there is
 * nothing to wait for, so it is there with the first frame.
 */
export function AtOnce({ children, rooms, most = 4000 }: { children: ReactNode; rooms: Room[]; most?: number }) {
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const asked = useRef(new Set<string>());
  const hold = useMemo<Hold>(
    () => ({
      asks: (id) => asked.current.add(id),
      came: (id) => {
        asked.current.delete(id);
        if (!asked.current.size) setOpen(true);
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    if (!asked.current.size) return setOpen(true);
    const t = setTimeout(() => setOpen(true), most);
    return () => clearTimeout(t);
  }, [most]);
  return (
    <HoldContext.Provider value={open ? null : hold}>
      {!open && (
        <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading">
          {rooms.map(
            ([wide, small], i) =>
              (phone ? small : wide) > 0 && <div key={i} className="card" style={{ height: phone ? small : wide }} />,
          )}
        </div>
      )}
      <div hidden={!open}>{children}</div>
    </HoldContext.Provider>
  );
}
