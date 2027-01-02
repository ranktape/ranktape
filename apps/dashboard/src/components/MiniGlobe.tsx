import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../theme';
import { COUNTRY_CENTERS } from './countryCenters';
import { WorldMap } from './WorldMap';

/**
 * A small real globe, as a dotted planet that turns slowly: a dot for each country that sent visitors, sized
 * by how many, and green dots for people on the site right now. Drag to spin it. The library (cobe) is 16 KB
 * and draws with the graphics card. It only draws while it's on screen, and falls back to the flat map where
 * WebGL isn't available.
 */

type GlobeApi = import('cobe').Globe;
type Marker = import('cobe').Marker;

const LIVE_GREEN: [number, number, number] = [0.13, 0.77, 0.37];
const TURN_PER_FRAME = 0.0026;

/** cobe's angles that put a place in the middle of the disc. */
const facing = (lat: number, lon: number): [number, number] => [
  Math.PI - ((lon * Math.PI) / 180 - Math.PI / 2),
  (lat * Math.PI) / 180,
];

const shortestTurn = (from: number, to: number): number => {
  const d = (to - from) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
};

function palette(dark: boolean) {
  return dark
    ? {
        dark: 1,
        baseColor: [0.32, 0.32, 0.32] as [number, number, number],
        glowColor: [0.16, 0.16, 0.16] as [number, number, number],
        ink: [0.96, 0.96, 0.96] as [number, number, number],
        mapBrightness: 3.6,
        diffuse: 1.3,
      }
    : {
        dark: 0,
        baseColor: [0.97, 0.97, 0.95] as [number, number, number],
        glowColor: [0.97, 0.97, 0.95] as [number, number, number],
        ink: [0.08, 0.08, 0.08] as [number, number, number],
        mapBrightness: 2.2,
        diffuse: 1.15,
      };
}

function markersFor(
  values: Map<string, number>,
  dots: Array<[number, number]>,
  ink: [number, number, number],
): Marker[] {
  const rows = [...values.entries()]
    .filter(([code]) => COUNTRY_CENTERS[code])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 60);
  const most = rows[0]?.[1] ?? 1;
  const places: Marker[] = rows.map(([code, n]) => ({
    location: COUNTRY_CENTERS[code]!,
    // Log steps: one big country shouldn't make every other dot invisible.
    size: 0.012 + 0.03 * (Math.log1p(n) / Math.log1p(most)),
    color: ink,
  }));
  const here: Marker[] = dots
    .slice(0, 40)
    .map(([lon, lat]) => ({ location: [lat, lon], size: 0.034, color: LIVE_GREEN }));
  return [...places, ...here];
}

export function MiniGlobe({
  values,
  dots,
  focus,
  onPick,
  className = '',
}: {
  /** visitors per country (alpha-2) */
  values: Map<string, number>;
  /** people on the site now, as [longitude, latitude] */
  dots: Array<[number, number]>;
  /** a country to turn towards */
  focus?: string | null;
  /** used by the flat map when there's no WebGL */
  onPick?: (code: string) => void;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const globe = useRef<GlobeApi | null>(null);
  const motion = useRef({
    phi: 0,
    theta: 0.3,
    spin: 0,
    target: null as null | [number, number],
    dragging: false,
    x: 0,
    y: 0,
    moved: false,
  });
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const theme = useTheme();
  const dark = theme === 'dark';
  const latest = useRef({ values, dots, dark });
  latest.current = { values, dots, dark };

  // Start looking at the country that sent the most visitors, once that's known.
  const biggest = [...values.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const startedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!biggest || startedAt.current || !COUNTRY_CENTERS[biggest]) return;
    startedAt.current = biggest;
    const [lat, lon] = COUNTRY_CENTERS[biggest]!;
    const [phi] = facing(lat, lon);
    motion.current.target = [phi, 0.3];
  }, [biggest]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let stopped = false;
    let frame = 0;
    let visible = true;
    let size = el.clientWidth || 240;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const seen = new IntersectionObserver(([e]) => {
      visible = Boolean(e?.isIntersecting);
    });
    seen.observe(el);
    const sized = new ResizeObserver(() => {
      if (el.clientWidth && el.clientWidth !== size) {
        size = el.clientWidth;
        globe.current?.update({ width: size, height: size });
      }
    });
    sized.observe(el);

    void import('cobe')
      .then(({ default: createGlobe }) => {
        if (stopped) return;
        const look = palette(latest.current.dark);
        const m = motion.current;
        globe.current = createGlobe(el, {
          devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
          width: size,
          height: size,
          phi: m.phi,
          theta: m.theta,
          dark: look.dark,
          diffuse: look.diffuse,
          mapSamples: 16000,
          markerElevation: 0,
          mapBrightness: look.mapBrightness,
          baseColor: look.baseColor,
          markerColor: look.ink,
          glowColor: look.glowColor,
          markers: markersFor(latest.current.values, latest.current.dots, look.ink),
        });
        const tick = () => {
          if (stopped) return;
          frame = requestAnimationFrame(tick);
          if (!visible || document.hidden || !globe.current) return;
          if (m.target && !m.dragging) {
            const dPhi = shortestTurn(m.phi, m.target[0]);
            const dTheta = m.target[1] - m.theta;
            m.phi += dPhi * 0.08;
            m.theta += dTheta * 0.08;
            if (Math.abs(dPhi) < 0.002 && Math.abs(dTheta) < 0.002) m.target = null;
          } else if (!m.dragging) {
            m.phi += m.spin;
            m.spin *= 0.94;
            if (!still && Math.abs(m.spin) < TURN_PER_FRAME) m.phi += TURN_PER_FRAME;
          }
          globe.current.update({ phi: m.phi, theta: m.theta });
        };
        frame = requestAnimationFrame(tick);
        setReady(true);
      })
      .catch(() => setFailed(true));

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      seen.disconnect();
      sized.disconnect();
      globe.current?.destroy();
      globe.current = null;
    };
    // Only once: everything that changes later goes through update().
  }, []);

  // New numbers or a new theme: same globe, new look.
  useEffect(() => {
    const look = palette(dark);
    globe.current?.update({
      dark: look.dark,
      diffuse: look.diffuse,
      mapBrightness: look.mapBrightness,
      baseColor: look.baseColor,
      markerColor: look.ink,
      glowColor: look.glowColor,
      markers: markersFor(values, dots, look.ink),
    });
  }, [values, dots, dark, ready]);

  useEffect(() => {
    if (!focus || !COUNTRY_CENTERS[focus]) return;
    const [lat, lon] = COUNTRY_CENTERS[focus]!;
    const [phi, theta] = facing(lat, lon);
    motion.current.target = [phi, Math.max(-0.5, Math.min(0.7, theta))];
  }, [focus]);

  if (failed) return <WorldMap values={values} dots={dots} onPick={onPick} className={className} />;

  return (
    <div className={`relative mx-auto aspect-square w-full ${className}`}>
      <canvas
        ref={canvas}
        role="img"
        aria-label="Globe showing where visitors come from"
        className={`absolute inset-0 h-full w-full cursor-grab touch-pan-y transition-opacity duration-500 active:cursor-grabbing ${ready ? 'opacity-100' : 'opacity-0'}`}
        onPointerDown={(e) => {
          const m = motion.current;
          m.dragging = true;
          m.target = null;
          m.x = e.clientX;
          m.y = e.clientY;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const m = motion.current;
          if (!m.dragging) return;
          const dx = (e.clientX - m.x) / 120;
          const dy = (e.clientY - m.y) / 200;
          m.x = e.clientX;
          m.y = e.clientY;
          m.phi += dx;
          m.spin = dx;
          m.theta = Math.max(-0.7, Math.min(0.9, m.theta + dy));
        }}
        onPointerUp={() => {
          motion.current.dragging = false;
        }}
        onPointerCancel={() => {
          motion.current.dragging = false;
        }}
      />
    </div>
  );
}
