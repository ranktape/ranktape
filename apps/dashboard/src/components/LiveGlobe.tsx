import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Earth, type EarthPadding, type EarthPin } from '@ranktape/earth/engine';
import { impacts } from '@ranktape/earth/impact';
import { realSky } from '@ranktape/earth/sky';
import { titleCase } from '../format';
import { useTheme } from '../theme';
import { Logo } from './brand';
import { DimIcon } from './logos';
import { Face } from './face';
import { goes, lands } from './landing';
import { WorldMap } from './WorldMap';

export const EARTH_ASSETS = '/assets/earth/v1/';

export function EarthLoading({ ready }: { ready: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (ready) return;
    const t = setTimeout(() => setLate(true), 900);
    return () => clearTimeout(t);
  }, [ready]);
  if (ready || !late) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center" aria-live="polite">
      <span className="fade-in text-[16px] text-white/70">Bringing in the Earth…</span>
    </div>
  );
}

const SPIN = 7.5;
const CALM_SPIN = 2.2;

export interface GlobeVisitor {
  id: string;
  lat: number | null;
  lon: number | null;
  country: string;
  source: string;
  state: 'active' | 'idle' | 'past';
  leaving?: boolean;
  revenue: number;
  name: string;
  path: string;
  face?: string;
}

interface GlobeDot {
  lat: number;
  lon: number;
  paid: boolean;
}

export interface LiveGlobeHandle {
  focus(lat: number, lon: number, zoom?: number): void;
  overview(): void;
  zoomBy(f: number): void;
  reset(): void;
  ripple(lat: number, lon: number, kind: 'arrive' | 'money' | 'click', label?: string): void;
  arrive(id: string, lat: number, lon: number, struck?: () => void): void;
  depart(id: string): void;
  sunAt(ms: number | null): void;
}

const CARD = 400;

interface Room {
  aside: boolean;
  calm: boolean;
  card: boolean;
}

function layout(w: number, h: number, { aside, calm, card }: Room): { pad: EarthPadding; fit: number } {
  if (calm) return { pad: { top: 0, bottom: 0, left: 0, right: 0 }, fit: w < h ? 0.43 : 0.36 };
  if (w < 640) return { pad: { top: card ? 196 : 56, bottom: 60, left: 0, right: 0 }, fit: 0.47 };
  if (w < 1024) return { pad: { top: Math.min(190, h * 0.16), bottom: 70, left: 0, right: 0 }, fit: 0.47 };
  const right = aside ? 392 : 0;
  const r = 0.45 * (h - 24);
  const left = Math.max(0, 2 * (CARD + r * 1.06) - (w - right));
  return { pad: { top: 24, bottom: 0, left: w - right - left > r * 1.95 ? left : 0, right }, fit: 0.45 };
}

function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export const LiveGlobe = forwardRef<
  LiveGlobeHandle,
  {
    visitors: GlobeVisitor[];
    selected: string | null;
    onSelect: (id: string | null) => void;
    dots: GlobeDot[] | null;
    countries: Map<string, number>;
    initial?: { lat: number; lon: number };
    aside?: boolean;
    calm?: boolean;
    card?: boolean;
    onLean?: (leaned: boolean) => void;
  }
>(function LiveGlobe(
  { visitors, selected, onSelect, dots, countries, initial, aside = false, calm = false, card = false, onLean },
  ref,
) {
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const earth = useRef<Earth | null>(null);
  const [failed, setFailed] = useState(() => !hasWebGL());
  const [ready, setReady] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const size = narrow || visitors.length > 36 ? 34 : 44;
  const sizeNow = useRef(size);
  sizeNow.current = size;
  const theme = useTheme();
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const shown = useRef(new Map<string, EarthPin>());
  const [, setVersion] = useState(0);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  const room = useRef<Room>({ aside, calm, card });
  room.current = { aside, calm, card };
  const lean = useRef(onLean);
  lean.current = onLean;
  const falling = useRef(new Set<string>());

  useEffect(() => {
    if (failed || !box.current || !layer.current) return;
    const b = box.current;
    let e: Earth;
    try {
      e = new Earth(b, layer.current, {
        theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
        lat: Math.max(-30, Math.min(40, initial?.lat ?? 22)),
        lon: initial?.lon ?? 20,
        assets: EARTH_ASSETS,
        quality: 'full',
        labels: true,
        space: true,
        sky: realSky,
        impacts,
      });
    } catch {
      setFailed(true);
      return;
    }
    if (!e.ok) {
      e.dispose();
      setFailed(true);
      return;
    }
    earth.current = e;
    e.onReady = () => setReady(true);
    e.onTap = () => pick.current(null);
    let leaned = false;
    e.onFrame = () => {
      if (e.leaning === leaned) return;
      leaned = e.leaning;
      lean.current?.(leaned);
    };
    const fit = () => {
      const { width, height } = b.getBoundingClientRect();
      setNarrow(width < 640);
      const l = layout(width, height, room.current);
      e.setLayout(l.pad, l.fit);
      e.setSkyTop(width < 1024 && !room.current.calm ? 90 : 0);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => {
      ro.disconnect();
      e.dispose();
      earth.current = null;
    };
  }, [failed]);

  useEffect(() => earth.current?.setTheme(theme), [theme]);

  useEffect(() => {
    const b = box.current;
    if (!b || !earth.current) return;
    const { width, height } = b.getBoundingClientRect();
    const l = layout(width, height, { aside, calm, card });
    earth.current.setLayout(l.pad, l.fit);
    earth.current.setSkyTop(width < 1024 && !calm ? 90 : 0);
  }, [aside, calm, card]);
  const wasCalm = useRef(false);
  useEffect(() => {
    if (calm === wasCalm.current) return;
    wasCalm.current = calm;
    earth.current?.setCalm(calm);
    earth.current?.setSpin(calm ? CALM_SPIN : SPIN);
    if (calm) earth.current?.reset();
  }, [calm]);

  useEffect(() => {
    const e = earth.current;
    const host = layer.current;
    if (!e || !host) return;
    const pins = new Map<string, EarthPin>();
    let changed = false;
    for (const v of visitors) {
      if (v.lat === null || v.lon === null) continue;
      let el = nodes.current.get(v.id);
      if (!el) {
        el = document.createElement('div');
        el.className = falling.current.has(v.id) ? 'omh-marker falls' : 'omh-marker';
        el.dataset.at = String(Date.now());
        el.style.visibility = 'hidden';
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pick.current(v.id);
        });
        el.addEventListener('pointerenter', () => earth.current?.setHovering(true));
        el.addEventListener('pointerleave', () => earth.current?.setHovering(false));
        host.appendChild(el);
        nodes.current.set(v.id, el);
        changed = true;
      }
      const was = shown.current.get(v.id)?.aside;
      pins.set(v.id, {
        lat: v.lat,
        lon: v.lon,
        el,
        box: [-size / 2 - 2, -size / 2 - 2, size / 2 + 2, size / 2 + 2],
        apart: falling.current.has(v.id) ? undefined : size + 3,
        aside: was,
      });
    }
    for (const [id, el] of nodes.current) {
      if (pins.has(id)) continue;
      el.remove();
      nodes.current.delete(id);
      changed = true;
    }
    shown.current = pins;
    e.setPins(pins);
    if (changed) setVersion((n) => n + 1);
  }, [visitors, ready, size]);

  useEffect(() => {
    for (const [id, el] of nodes.current) el.classList.toggle('is-sel', id === selected);
  }, [selected, visitors]);

  useEffect(() => earth.current?.setDots(dots), [dots, ready]);

  useImperativeHandle(ref, () => ({
    focus(lat, lon, zoom) {
      earth.current?.flyTo(lat, lon, zoom);
    },
    overview() {
      earth.current?.overview();
    },
    ripple(lat, lon, kind, label) {
      earth.current?.ripple(lat, lon, kind, label);
    },
    arrive(id, lat, lon, struck) {
      const e = earth.current;
      if (!e) return struck?.();
      const el = nodes.current.get(id);
      if (!el || Date.now() - Number(el.dataset.at) < 1500) {
        falling.current.add(id);
        el?.classList.add('falls');
      }
      e.arrive(lat, lon, () => {
        if (falling.current.delete(id)) {
          lands(nodes.current.get(id));
          const pin = shown.current.get(id);
          if (pin) pin.apart = sizeNow.current + 3;
        }
        struck?.();
      });
    },
    depart(id) {
      const el = nodes.current.get(id);
      const pin = shown.current.get(id);
      if (!el || !pin) return;
      goes(el);
      earth.current?.depart(pin.lat, pin.lon);
    },
    zoomBy(f) {
      earth.current?.zoomBy(f);
    },
    reset() {
      earth.current?.reset();
    },
    sunAt(ms) {
      earth.current?.setClockSkew(ms === null ? 0 : ms - Date.now());
      earth.current?.setNight(ms !== null);
    },
  }));

  const byId = useMemo(() => new Map(visitors.map((v) => [v.id, v])), [visitors]);

  if (failed) {
    return (
      <div className="flex h-full items-center px-6">
        <WorldMap
          values={countries}
          dots={visitors
            .filter((v) => v.lat !== null && v.lon !== null)
            .map((v) => [v.lon!, v.lat!] as [number, number])}
          className="w-full"
        />
      </div>
    );
  }

  return (
    <>
      <EarthLoading ready={ready} />
      <div
        ref={box}
        className={`omh-globe absolute inset-0 isolate z-[1] transition-opacity duration-700 ${calm ? 'calm' : ''} ${ready ? 'opacity-100' : 'opacity-0'}`}
      >
        <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden" />
        {[...nodes.current].map(([id, node]) => {
          const v = byId.get(id);
          if (!v) return null;
          const sel = selected === id;
          return createPortal(
            <div
              style={{ width: size, height: size }}
              className={`omh-pin face ${v.leaving ? 'leaving' : v.state === 'idle' ? 'idle' : v.state === 'active' ? 'live' : ''} ${sel ? 'sel' : ''}`}
              title={v.path ? `${titleCase(v.name)} · ${v.path}` : titleCase(v.name)}
            >
              <Face seed={v.face ?? v.id} size={size} />
              {sel && (
                <span className="tag inline-flex items-center gap-1.5">
                  <DimIcon dim="source" value={v.source} size={14} /> {titleCase(v.name)}
                  {v.path && (
                    <>
                      {' '}
                      · <span className="font-mono">{v.path}</span>
                    </>
                  )}
                </span>
              )}
            </div>,
            node,
            id,
          );
        })}
        <div className="earth-badge absolute bottom-[26px] right-[76px] z-[3] hidden items-center lg:flex">
          <Logo size={20} quiet />
        </div>
      </div>
    </>
  );
});
