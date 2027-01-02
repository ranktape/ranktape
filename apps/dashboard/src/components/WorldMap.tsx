import { useEffect, useMemo, useState } from 'react';
import { countryName } from '../format';
import { Flag } from './logos';
import { loadCountries } from './world';

/**
 * A flat world map (Equal Earth projection, so countries keep their true size), each country shaded by how
 * many visitors it sent, in one gray ramp. Live visitors pulse on top. Click a country to filter.
 */

const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const M = Math.sqrt(3) / 2;

function equalEarth(lon: number, lat: number): [number, number] {
  const l = (lon * Math.PI) / 180;
  const t = Math.asin(M * Math.sin((lat * Math.PI) / 180));
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  const x = (l * Math.cos(t)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [x, y];
}

const W = 1000;
const X_MAX = equalEarth(180, 0)[0];
const Y_TOP = equalEarth(0, 84)[1];
const Y_BOTTOM = equalEarth(0, -57)[1];
const S = W / (2 * X_MAX);
const H = Math.round((Y_TOP - Y_BOTTOM) * S);

function toXY(lon: number, lat: number): [number, number] {
  const [x, y] = equalEarth(lon, lat);
  return [(x + X_MAX) * S, (Y_TOP - y) * S];
}

interface Shape {
  code: string;
  d: string;
}

function ringPath(ring: Array<[number, number]>): string {
  let out = '';
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = toXY(ring[i]![0], Math.max(-57, ring[i]![1]));
    out += `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
  }
  return out + 'Z';
}

let cache: Promise<Shape[]> | null = null;
function loadShapes(): Promise<Shape[]> {
  cache ??= loadCountries().then((fc) =>
    fc.features
      .filter((f) => !f.properties.antarctica)
      .map((f) => {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        return { code: f.properties.code, d: polys.map((rings) => rings.map(ringPath).join('')).join('') };
      }),
  );
  return cache;
}

const RAMP = ['var(--q2)', 'var(--q3)', 'var(--q4)', 'var(--q5)', 'var(--q6)', 'var(--q7)'];

export function WorldMap({
  values,
  onPick,
  dots = [],
  className = '',
}: {
  /** visitors per country (alpha-2) */
  values: Map<string, number>;
  onPick?: (code: string) => void;
  /** live visitors [lon, lat] */
  dots?: Array<[number, number]>;
  className?: string;
}) {
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [hover, setHover] = useState<{ code: string; x: number; y: number } | null>(null);
  useEffect(() => {
    let on = true;
    void loadShapes().then((s) => on && setShapes(s));
    return () => {
      on = false;
    };
  }, []);
  // Log steps: one country with 10x the visitors shouldn't make every other country look empty.
  const max = Math.max(1, ...values.values());
  const step = useMemo(
    () => (v: number) =>
      v <= 0 ? -1 : Math.min(RAMP.length - 1, Math.floor((Math.log1p(v) / Math.log1p(max)) * RAMP.length * 0.999)),
    [max],
  );

  return (
    <div className={`relative ${className}`} onMouseLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full overflow-hidden"
        role="img"
        aria-label="Visitors by country"
      >
        {shapes?.map((s, i) => {
          const v = values.get(s.code) ?? 0;
          const k = step(v);
          return (
            <path
              key={s.code || i}
              d={s.d}
              fill={k < 0 ? 'var(--q1)' : RAMP[k]}
              stroke="var(--surface)"
              strokeWidth={0.6}
              className={`transition-[fill,opacity] duration-300 ${onPick && v ? 'cursor-pointer' : ''} ${hover && hover.code !== s.code ? 'opacity-80' : ''}`}
              onMouseMove={(e) => {
                const r = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                if (s.code) setHover({ code: s.code, x: e.clientX - r.left, y: e.clientY - r.top });
              }}
              onClick={() => v && s.code && onPick?.(s.code)}
            />
          );
        })}
        {dots.map(([lon, lat], i) => {
          const [x, y] = toXY(lon, lat);
          return (
            <g key={i} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`} pointerEvents="none">
              <circle r="9" fill="var(--up-good)" opacity="0.18">
                <animate
                  attributeName="r"
                  values="4;12;4"
                  dur="2.4s"
                  begin={`${(i % 6) * 0.4}s`}
                  repeatCount="indefinite"
                />
                <animate
                  attributeName="opacity"
                  values="0.35;0;0.35"
                  dur="2.4s"
                  begin={`${(i % 6) * 0.4}s`}
                  repeatCount="indefinite"
                />
              </circle>
              <circle r="3.2" fill="var(--up-good)" stroke="var(--surface)" strokeWidth="1.2" />
            </g>
          );
        })}
      </svg>
      {hover && (
        <div
          className="pop pointer-events-none absolute z-10 flex items-center gap-2 whitespace-nowrap px-2.5 py-1.5 text-xs"
          style={{ left: Math.min(hover.x + 12, 9999), top: hover.y + 12 }}
        >
          <Flag code={hover.code} size={16} />
          <span>{countryName(hover.code)}</span>
          <b className="tnum">{(values.get(hover.code) ?? 0).toLocaleString('en-US')}</b>
        </div>
      )}
    </div>
  );
}
