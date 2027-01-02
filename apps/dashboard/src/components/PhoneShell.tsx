import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { goTo, PlaceIcon, PlaceLock, type Place } from './nav';
import { Sheet, useEdgeFade } from './ui';

/**
 * RankTape on a phone is laid out like an app: who and where at the top in one line, the page, and the main
 * places in a bar at the bottom that never moves and never covers anything (the page ends above it:
 * styles.css, `--dock`). What the bar has no room for comes up from the bottom as pictures. Simple's bar is
 * pictures alone; in Pro each has its word.
 */
export interface Tab {
  key: string;
  label: string;
  icon: string;
  on: boolean;
  go: () => void;
  /** a finger is down on it: its code can start coming */
  warm?: () => void;
  badge?: ReactNode;
  tour?: string;
}

export function TabBar({
  tabs,
  more,
  words,
}: {
  tabs: Tab[];
  more?: { groups: Place[][]; on: boolean };
  words: boolean;
}) {
  const [open, setOpen] = useState(false);
  const key = (t: Omit<Tab, 'key'> & { expanded?: boolean }) => (
    <button
      type="button"
      onPointerDown={t.warm}
      onClick={t.go}
      aria-label={words ? undefined : t.label}
      aria-current={t.on ? 'page' : undefined}
      aria-expanded={t.expanded}
      data-tour={t.tour}
      className="tab-key press"
    >
      <span className="relative">
        <Icon name={t.icon} size={words ? 23 : 25} strokeWidth={t.on ? 2.3 : 1.75} />
        {t.badge && <span className="tab-badge">{t.badge}</span>}
      </span>
      {words && <span>{t.label}</span>}
    </button>
  );
  return (
    <>
      <nav className="tab-bar" aria-label="Main">
        {tabs.map((t) => (
          <div key={t.key}>{key(t)}</div>
        ))}
        {more && more.groups.length > 0 && (
          <div>
            {key({ label: 'More', icon: 'grid', on: more.on, go: () => setOpen(true), tour: 'places', expanded: open })}
          </div>
        )}
      </nav>
      {open && more && <PlacesSheet label="More" groups={more.groups} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Places as pictures with their names, three across. A bunch that has a name says it. */
function PlacesSheet({ label, groups, onClose }: { label: string; groups: Place[][]; onClose: () => void }) {
  return (
    <Sheet label={label} onClose={onClose}>
      <nav aria-label={label} className="px-3 pb-2">
        {groups.map((g) => (
          <div key={g[0]!.key}>
            {g[0]!.bunch && (
              <h3 className="px-2 pb-1 pt-4 text-[16px] font-semibold text-muted">{g[0]!.bunch.title}</h3>
            )}
            <div className="place-tiles">
              {g.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  aria-current={p.active ? 'page' : undefined}
                  onClick={() => {
                    goTo(p);
                    onClose();
                  }}
                  className="place-tile press"
                >
                  <PlaceIcon p={p} size={23} />
                  <span>
                    {p.label}
                    {p.locked && <PlaceLock className="ml-1 align-[-2px]" />}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </nav>
    </Sheet>
  );
}

/** More than this many places don't stand in one row: the ones beside you do, and a key opens them all. */
const ROW = 6;

/**
 * The line under the top: the places beside the one you're on, and at its end what belongs to the screen (its
 * dates, its filter). It scrolls sideways when it has to, and the one you're on is always in sight.
 */
export function PhoneRow({
  label,
  groups,
  pictures,
  two = false,
  children,
}: {
  label: string;
  groups: Place[][];
  pictures: boolean;
  two?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const strip = useEdgeFade<HTMLElement>();
  const all = groups.flat();
  const many = all.length > ROW;
  const shown = many ? (groups.find((g) => g.some((p) => p.active)) ?? groups[0]!) : all;
  const here = all.find((p) => p.active)?.key;
  useEffect(() => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    el.scrollTo({ left: on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2 });
  }, [here, strip, shown.length]);
  return (
    <div className="phone-row" data-two={(two && all.length > 1) || undefined}>
      {many && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          aria-label={`Everything in ${label}`}
          className="chip chip-all press"
          data-tour="all-places"
        >
          <Icon name="grid" size={20} />
        </button>
      )}
      {all.length > 1 && (
        <nav ref={strip} className="chips edge-fade no-scrollbar" aria-label={label}>
          {shown.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => goTo(p)}
              aria-current={p.active ? 'page' : undefined}
              aria-label={pictures && !p.active ? p.label : undefined}
              className="chip press"
            >
              {(pictures || p.active) && <PlaceIcon p={p} size={18} />}
              {(!pictures || p.active) && p.label}
              {p.locked && <PlaceLock />}
            </button>
          ))}
        </nav>
      )}
      {children && <div className="phone-tools">{children}</div>}
      {open && <PlacesSheet label={`Everything in ${label}`} groups={groups} onClose={() => setOpen(false)} />}
    </div>
  );
}
