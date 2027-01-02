import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { impacts } from '@ranktape/earth/impact';
import { realSky } from '@ranktape/earth/sky';
import { Earth, type EarthPin } from '@ranktape/earth/engine';
import { useData, type Row } from '../api';
import { useApp } from '../context';
import { compact, countryName, titleCase } from '../format';
import { navigate, statsQuery } from '../router';
import { useTheme } from '../theme';
import { EARTH_ASSETS, EarthLoading } from './LiveGlobe';
import { MiniGlobe } from './MiniGlobe';
import { apart, gatherPlaces, type Place } from './earthPlaces';
import { Face } from './face';
import { goes, lands } from './landing';
import { Icon } from './icons';
import { Sign } from './Sign';
import { Flag } from './logos';
import { openGroup, openLive } from './open';
import { LiveDot } from './ui';

const EarthShare = lazy(() => import('./EarthShare'));

/**
 * The dashboard's Earth: the same planet in the same deep space as Live. Everyone on the site right now is a
 * face; where people came from in the chosen dates shows as small faces with how many. The top countries
 * float beside it. Point at a country and the planet turns to it. Press a country to see the people from
 * there, or a face to see that person's visit so far, at the side (people.tsx). A share link can't see
 * people: there a press narrows the page.
 */

interface Person {
  id: string;
  lat: number | null;
  lon: number | null;
  source: string;
  revenue: number;
  name: string;
  path: string;
  state: 'active' | 'idle';
}

/** Degrees within which two faces would touch on the dashboard's planet. */
const GAP = 8;

function canDraw(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * Where the planet sits in the card: centred in the room the country list leaves, beside it on a computer and
 * under it on a phone.
 */
function layout(
  w: number,
  bare: boolean,
  fill: boolean,
): { pad: { top: number; right: number; bottom: number; left: number }; fit: number } {
  if (fill && w < 640) return { pad: { top: 6, right: 0, bottom: 104, left: 0 }, fit: 0.47 };
  if (w < 640) return { pad: { top: 8, right: 0, bottom: 8, left: 0 }, fit: 0.44 };
  return { pad: { top: 12, right: bare ? 130 : Math.min(360, w * 0.4) + 12, bottom: 12, left: 12 }, fit: 0.45 };
}

/**
 * `bare`: the countries as flags and numbers, without their names (Simple). The names still show when
 * somebody points at one. `fill`: on a phone the sky is the whole card, as tall as the cards beside it, and
 * the flags stand at its foot.
 */
export function HomeEarth({ bare = false, fill = false }: { bare?: boolean; fill?: boolean }) {
  const { base, route, site, isShare } = useApp();
  const places = useData<{ places: Place[] }>(`${base}/places?${statsQuery(route)}`);
  const byCountry = useData<Row[]>(
    `${base}/breakdown?${statsQuery(route, { dim: 'country', limit: '250', compare: '1' })}`,
  );
  // Faces of people here now: the team always; outside it, only if the owner shares the live Earth.
  const live = useData<{ visitors: Person[] }>(isShare && !site.shared?.live ? null : `${base}/live?feed=0`, 15_000);
  const theme = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const earth = useRef<Earth | null>(null);
  const [ok, setOk] = useState(canDraw);
  const [ready, setReady] = useState(false);
  const [sharing, setSharing] = useState(false);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const [, setVersion] = useState(0);
  // A face is made once and keeps its press; this way the press always uses what's on screen now.
  const pickRef = useRef<(code: string) => void>(() => undefined);

  // Shares of visitors: a place with money and no visits (a payment not tied to one) would only read "0%".
  const rows = (byCountry.data ?? []).filter((r) => r.visitors > 0);
  const total = rows.reduce((s, r) => s + r.visitors, 0);
  const top = rows.slice(0, 6);
  const here = useMemo(
    () => (live.data?.visitors ?? []).filter((v) => v.lat !== null && v.lon !== null).slice(0, 40),
    [live.data],
  );
  // One face per area, so they never pile up: the busiest places of the chosen dates (with how many), a green
  // dot on any of them where someone is right now, and a face of their own for people here now anywhere else.
  const spots = useMemo(() => gatherPlaces(places.data?.places ?? [], 12, GAP), [places.data]);
  const people = useMemo(
    () => here.filter((v) => !spots.some((s) => apart(s, { lat: v.lat!, lon: v.lon! }) < GAP)),
    [here, spots],
  );
  const liveSpots = useMemo(
    () =>
      new Set(
        spots
          .filter((s) => here.some((v) => apart(s, { lat: v.lat!, lon: v.lon! }) < GAP))
          .map((s) => `s:${s.lat},${s.lon}`),
      ),
    [here, spots],
  );
  // The busiest spot of each country, for turning the planet to it.
  const spotOf = useMemo(() => {
    const m = new Map<string, Place>();
    for (const p of places.data?.places ?? []) if (!m.has(p.country) || m.get(p.country)!.n < p.n) m.set(p.country, p);
    return m;
  }, [places.data]);

  // the planet, once
  useEffect(() => {
    if (!ok || !box.current || !layer.current) return;
    const b = box.current;
    const first = (places.data?.places ?? [])[0];
    let e: Earth;
    try {
      e = new Earth(b, layer.current, {
        theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
        lat: Math.max(-25, Math.min(38, first ? first.lat * 0.6 : 22)),
        lon: first ? first.lon : -new Date().getTimezoneOffset() / 4,
        assets: EARTH_ASSETS,
        quality: 'full',
        labels: true,
        space: true,
        sky: realSky,
        impacts,
        zoom: false,
        spin: 4,
        pageScroll: true,
      });
    } catch {
      setOk(false);
      return;
    }
    if (!e.ok) {
      e.dispose();
      setOk(false);
      return;
    }
    earth.current = e;
    e.onReady = () => setReady(true);
    const fit = () => {
      const l = layout(b.getBoundingClientRect().width, bare, fill);
      e.setLayout(l.pad, l.fit);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => {
      ro.disconnect();
      e.dispose();
      earth.current = null;
    };
    // Created once; data and theme are applied below. eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ok]);

  useEffect(() => earth.current?.setTheme(theme), [theme]);

  // Once we know where people came from, the planet turns (slowly) to face the busiest place.
  const facedRef = useRef(false);
  useEffect(() => {
    const top = spots[0];
    if (!ready || !top || facedRef.current) return;
    facedRef.current = true;
    earth.current?.flyTo(Math.max(-25, Math.min(38, top.lat * 0.7)), top.lon, 1);
  }, [ready, spots]);

  // Who came since the last look lands, and who went leaves. The first look finds everybody already there.
  const met = useRef<Map<string, Person> | null>(null);
  const falling = useRef(new Set<string>());
  useEffect(() => {
    const e = earth.current;
    if (!e || !ready || !live.data) return;
    const had = met.current;
    met.current = new Map(live.data.visitors.map((v) => [v.id, v]));
    if (!had) return;
    for (const [id, v] of met.current) {
      if (had.has(id) || v.lat === null || v.lon === null) continue;
      falling.current.add(`p:${id}`);
      e.arrive(v.lat, v.lon, () => {
        falling.current.delete(`p:${id}`);
        lands(nodes.current.get(`p:${id}`));
      });
    }
    for (const [id, v] of had) {
      if (met.current.has(id) || v.lat === null || v.lon === null) continue;
      const el = nodes.current.get(`p:${id}`);
      if (el) goes(el);
      e.depart(v.lat, v.lon);
    }
  }, [live.data, ready]);

  // Faces: the busiest places of the chosen dates first, then everyone here now. Near the planet's edge,
  // where places crowd together, a face steps aside rather than cover a busier one.
  useEffect(() => {
    const e = earth.current;
    const host = layer.current;
    if (!e || !host) return;
    const pins = new Map<string, EarthPin>();
    let changed = false;
    const ensure = (id: string, onClick: () => void) => {
      let el = nodes.current.get(id);
      if (!el) {
        el = document.createElement('div');
        el.className = falling.current.has(id) ? 'rt-marker falls' : 'rt-marker';
        el.style.visibility = 'hidden';
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onClick();
        });
        el.addEventListener('pointerenter', () => earth.current?.setHovering(true));
        el.addEventListener('pointerleave', () => earth.current?.setHovering(false));
        host.appendChild(el);
        nodes.current.set(id, el);
        changed = true;
      }
      return el;
    };
    for (const s of spots) {
      const id = `s:${s.lat},${s.lon}`;
      pins.set(id, {
        lat: s.lat,
        lon: s.lon,
        box: [-16, -16, s.n > 1 ? 48 : 16, 16],
        giveWay: true,
        el: ensure(id, () => pickRef.current(s.country)),
      });
    }
    for (const v of people)
      pins.set(`p:${v.id}`, {
        lat: v.lat!,
        lon: v.lon!,
        box: [-19, -19, 19, 19],
        giveWay: true,
        el: ensure(`p:${v.id}`, () => (isShare ? navigate({ view: 'live' }) : openLive(v.id))),
      });
    for (const [id, el] of nodes.current) {
      if (pins.has(id)) continue;
      el.remove();
      nodes.current.delete(id);
      changed = true;
    }
    e.setPins(pins);
    if (changed) setVersion((n) => n + 1);
    // route.filters only matters for what a press does, and that's read when it happens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, spots, ready]);

  const turnTo = (code: string) => {
    const p = spotOf.get(code);
    if (p) earth.current?.flyTo(p.lat * 0.75, p.lon, 1);
  };
  const pick = (code: string) =>
    isShare ? navigate({ filters: { ...route.filters, country: code } }) : openGroup('country', code);
  pickRef.current = pick;
  const byId = new Map(people.map((v) => [`p:${v.id}`, v]));
  const bySpot = new Map(spots.map((s) => [`s:${s.lat},${s.lon}`, s]));

  if (!ok) {
    const values = new Map(rows.map((r) => [r.name, r.visitors]));
    return (
      <MiniGlobe
        values={values}
        dots={here.map((v) => [v.lon!, v.lat!] as [number, number])}
        focus={null}
        onPick={pick}
        className="max-w-[300px]"
      />
    );
  }

  return (
    <div className={`flex flex-1 flex-col gap-3 sm:block ${fill ? 'max-sm:h-full' : ''}`}>
      <div
        className={`earth-space relative overflow-hidden rounded-[16px] ${fill ? 'max-sm:min-h-[350px] max-sm:flex-1 sm:h-[380px]' : 'h-[360px] sm:h-[500px]'}`}
      >
        <EarthLoading ready={ready} />
        <div
          ref={box}
          className={`rt-globe absolute inset-0 isolate z-[1] transition-opacity duration-1000 ${ready ? 'opacity-100' : 'opacity-0'}`}
        >
          <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden" />
        </div>
        {[...nodes.current].map(([id, node]) => {
          const v = byId.get(id);
          if (v)
            return createPortal(
              <div
                className={`rt-pin face small ${v.state === 'idle' ? 'idle' : 'live'}`}
                title={v.path ? `${titleCase(v.name)} · ${v.path}` : titleCase(v.name)}
              >
                <Face seed={v.id} size={36} />
              </div>,
              node,
              id,
            );
          const s = bySpot.get(id);
          if (!s) return null;
          const where = s.city || countryName(s.country);
          return createPortal(
            <div
              className={`rt-pin sticker ${liveSpots.has(id) ? 'live' : ''}`}
              aria-label={`${where}: ${s.n} visitors`}
            >
              <Face seed={id} size={28} />
              {s.n > 1 && <span className="n tnum">{compact(s.n)}</span>}
              <span className="tag">
                <Flag code={s.country} size={14} round /> {where} · <b className="tnum">{compact(s.n)}</b>
              </span>
            </div>,
            node,
            id,
          );
        })}
        <div className="absolute left-3 top-3 z-[3] flex gap-1.5">
          <button
            type="button"
            onClick={() => setSharing(true)}
            className="space-key"
            title="Make a picture to post"
            aria-label="Make a picture to post"
          >
            <Icon name="download" size={16} />
          </button>
          <button
            type="button"
            onClick={() => navigate({ view: 'live' })}
            className="space-key"
            title="Open the live Earth"
            aria-label="Open the live Earth"
          >
            <Icon name="external" size={16} />
          </button>
        </div>
        <div
          className={`absolute bottom-4 right-4 top-4 z-[2] hidden flex-col justify-center sm:flex ${bare ? 'w-[168px]' : 'w-[min(340px,38%)]'}`}
        >
          <Countries
            bare={bare}
            top={top}
            known={byCountry.data !== null}
            total={total}
            here={here.length}
            onTurn={turnTo}
            onPick={pick}
          />
        </div>
        {fill && (
          <div className="absolute inset-x-1 bottom-1 z-[2] sm:hidden">
            <Countries
              bare
              foot
              top={top}
              known={byCountry.data !== null}
              total={total}
              here={0}
              onTurn={turnTo}
              onPick={pick}
            />
          </div>
        )}
      </div>
      {!fill && (
        <div className="sm:hidden">
          <Countries
            bare={bare}
            top={top}
            known={byCountry.data !== null}
            total={total}
            here={here.length}
            onTurn={turnTo}
            onPick={pick}
          />
        </div>
      )}
      {sharing && (
        <Suspense fallback={null}>
          <EarthShare onClose={() => setSharing(false)} />
        </Suspense>
      )}
    </div>
  );
}

/** `known`: the list has arrived. Before that nobody can say there were no visits. */
function Countries({
  bare,
  foot = false,
  top,
  known,
  total,
  here,
  onTurn,
  onPick,
}: {
  bare: boolean;
  foot?: boolean;
  top: Row[];
  known: boolean;
  total: number;
  here: number;
  onTurn: (code: string) => void;
  onPick: (code: string) => void;
}) {
  return (
    <div className={`earth-list rounded-[16px] p-1.5 ${bare ? 'max-sm:grid max-sm:grid-cols-3' : ''}`}>
      {top.map((r) => (
        <button
          key={r.name}
          type="button"
          onClick={() => onPick(r.name)}
          onPointerEnter={() => onTurn(r.name)}
          onFocus={() => onTurn(r.name)}
          title={`${countryName(r.name)}: ${total ? Math.round((r.visitors / total) * 100) : 0}%`}
          className={`press flex w-full min-w-0 items-center gap-2.5 rounded-[12px] px-2.5 text-left hover:bg-hover ${foot ? 'py-1' : 'py-2'}`}
        >
          <Flag code={r.name} size={bare ? 22 : 18} />
          <span className={bare ? 'sr-only' : 'min-w-0 flex-1 truncate text-[16px] text-ink-2'}>
            {countryName(r.name)}
          </span>
          <span className={foot ? 'flex min-w-0 flex-col items-start' : 'contents'}>
            <b className={`tnum text-[17px] ${foot ? 'leading-[19px]' : bare ? 'flex-1' : 'shrink-0 text-right'}`}>
              {compact(r.visitors)}
            </b>
            {r.before !== undefined && r.before !== null && (
              <span className={`flex shrink-0 justify-end ${foot ? '-mt-0.5' : bare ? '' : 'w-[56px]'}`}>
                <Sign now={r.visitors} before={r.before} small />
              </span>
            )}
          </span>
        </button>
      ))}
      {!known &&
        [72, 58, 64, 46, 54, 40].map((w, i) => (
          <span key={i} aria-hidden className="flex h-[40px] items-center gap-2.5 px-2.5 motion-safe:animate-pulse">
            <i className="h-[18px] w-[18px] shrink-0 rounded-full bg-hover" />
            <i className="h-3 rounded-full bg-hover" style={{ width: `${w}%` }} />
          </span>
        ))}
      {known && !top.length && <div className="px-3 py-2 text-[16px] text-muted">No visits in these dates</div>}
      {here > 0 && (
        <div className="mt-1 flex items-center gap-2 px-2.5 py-1.5 text-[15px] text-muted">
          <LiveDot /> <b className="tnum text-ink">{compact(here)}</b> {!bare && 'here now'}
        </div>
      )}
    </div>
  );
}
