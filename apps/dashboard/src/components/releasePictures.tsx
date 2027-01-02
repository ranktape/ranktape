import { useState } from 'react';
import { useData } from '../api';
import { useApp } from '../context';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Picture {
  release: string;
  at: number;
  page: string;
  w: number;
  h: number;
  boxes: Box[] | null;
  share: number;
  before: string | null;
}

const share = (x: number) => (x < 1 ? 'Less than 1%' : `${Math.round(x)}%`);

/**
 * A release's home page before and after (server pictures/pictures.ts), both at the same size. Drag across it
 * to wipe from one to the other; what changed is framed. On first sight the wipe glides once from "before" to
 * the middle, so it shows it can be dragged without a word saying so.
 */
export function ReleasePictures({ ids }: { ids: string[] }) {
  const { base } = useApp();
  const q = useData<{ on: boolean; pictures: Picture[] }>(`${base}/pictures`);
  const [at, setAt] = useState(100);
  const [glide, setGlide] = useState(true);
  const all = q.data?.pictures ?? [];
  const p = all.filter((x) => ids.includes(x.release)).sort((a, b) => b.at - a.at)[0];
  if (!p) return null;
  // The picture before may have been cleared away with the oldest releases.
  const before = p.before && all.some((x) => x.release === p.before) ? p.before : null;
  const src = (release: string) => `${base}/pictures/${encodeURIComponent(release)}/after.jpg`;
  const said =
    !before || p.boxes === null
      ? 'The first picture of your home page. The next release is compared with it.'
      : p.boxes.length === 0
        ? 'Your home page looks the same as before.'
        : `${share(p.share)} of your home page changed.`;
  const move = glide
    ? 'transition-[clip-path,left] duration-[900ms] ease-[var(--ease)] motion-reduce:transition-none'
    : '';
  return (
    <figure className="mt-3 border-t border-[var(--border)] pt-3">
      <div
        className="relative max-w-[640px] overflow-hidden rounded-lg border border-[var(--border)] bg-sunken focus-within:ring-2 focus-within:ring-[var(--d1)]"
        style={{ aspectRatio: `${p.w} / ${p.h}` }}
      >
        <img
          src={src(p.release)}
          alt="Your home page after this release"
          className="absolute inset-0 h-full w-full"
          loading="lazy"
          draggable={false}
        />
        {before && (
          <img
            src={src(before)}
            alt="Your home page before this release"
            className={`absolute inset-0 h-full w-full ${move}`}
            style={{ clipPath: `inset(0 ${100 - at}% 0 0)` }}
            loading="lazy"
            draggable={false}
            onLoad={() => requestAnimationFrame(() => setAt((x) => (x === 100 ? 50 : x)))}
          />
        )}
        {p.boxes && p.boxes.length > 0 && (
          <svg viewBox={`0 0 ${p.w} ${p.h}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
            {p.boxes.map((b, i) => (
              <g key={i}>
                <rect
                  x={b.x - 4}
                  y={b.y - 4}
                  width={b.w + 8}
                  height={b.h + 8}
                  rx={6}
                  fill="none"
                  stroke="white"
                  strokeWidth={5}
                  vectorEffect="non-scaling-stroke"
                />
                <rect
                  x={b.x - 4}
                  y={b.y - 4}
                  width={b.w + 8}
                  height={b.h + 8}
                  rx={6}
                  fill="none"
                  stroke="var(--d1)"
                  strokeWidth={2.5}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </svg>
        )}
        {before && (
          <>
            <div
              className={`pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[var(--ink)] ${move}`}
              style={{ left: `${at}%` }}
            />
            <span className="pointer-events-none absolute top-2 left-2 rounded-md bg-raised px-1.5 text-[15px] text-ink-2 shadow-sm">
              Before
            </span>
            <span className="pointer-events-none absolute top-2 right-2 rounded-md bg-raised px-1.5 text-[15px] text-ink-2 shadow-sm">
              After
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={at}
              onPointerDown={() => setGlide(false)}
              onKeyDown={() => setGlide(false)}
              onChange={(e) => setAt(Number(e.target.value))}
              aria-label="Wipe between your home page before and after this release"
              className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
            />
          </>
        )}
      </div>
      <figcaption className="mt-1.5 text-[15px] text-ink-2">{said}</figcaption>
    </figure>
  );
}
