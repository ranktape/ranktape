import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePhone } from '../media';
import { HoldContext, type Hold } from '../onscreen';

export type Room = [wide: number, phone: number];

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
