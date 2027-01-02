import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { SIFT_BANDS, bandOf, type SiftDot } from '@ranktape/shared/src/sift';
import { useTheme } from '../../theme';
import { placeLabels, type Label } from './labels';
import { across, jump, nudge, pile, step, upward, type Grain, type Look } from './falling';
import { useWidth } from './trafficKit';

/**
 * The searches Google shows this site for, one dot each: further left is nearer the top of Google, higher is
 * shown more often. Under them lies a mesh. What isn't asked for falls through it and lies in a heap below;
 * take the question away and it rises back. A full dot brings clicks, a hollow one never did.
 */

const less = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const short = (n: number) =>
  n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.0', '')}k` : String(n);
/** The dots pour in once, the first time this screen is opened. After that they are simply there. */
let poured = false;

function frameOf(width: number) {
  const w = Math.max(280, width);
  const small = w < 480;
  const H = small ? 340 : 456;
  const left = small ? 30 : 42;
  const floor = H - 32;
  const mesh = floor - (small ? 36 : 54);
  const top = small ? 88 : 104;
  const bottom = mesh - 18;
  return { w, H, small, left, right: w, top, bottom, mesh, floor, big: small ? 4 : 5 };
}
type Frame = ReturnType<typeof frameOf>;
const xOf = (f: Frame, place: number) => f.left + 8 + across(place, f.small) * (f.right - f.left - 18);

interface World {
  dots: SiftDot[];
  grains: Grain[];
  /** the threads of the mesh: how far each is pushed down just now, and how fast */
  down: Float32Array;
  speed: Float32Array;
  names: Label[];
  /** how clearly the names can be read: they wait until everything has landed */
  ink: number;
  raf: number;
  at: number;
}
const THREAD = 13;

export function Sieve({
  dots,
  on,
  bands,
  place,
  onPlace,
  onPick,
  picked,
  falls,
  label,
}: {
  dots: SiftDot[];
  /** which dots stay, in their order */
  on: boolean[];
  bands: number[];
  place?: [number, number];
  onPlace: (p: [number, number] | null) => void;
  onPick: (q: string) => void;
  picked: string | null;
  /** how many searches fell in all, the ones too rare to be drawn too */
  falls: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(560);
  const theme = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const f = useMemo(() => frameOf(width), [width]);
  const [hover, setHover] = useState<number | null>(null);
  const [least, most] = useMemo(
    () => dots.reduce(([lo, hi], d) => [Math.min(lo, d.shown), Math.max(hi, d.shown)], [Infinity, 10]),
    [dots],
  );
  const yOf = (shown: number) => f.bottom - upward(shown, least, most) * (f.bottom - f.top);
  const world = useRef<World>({
    dots: [],
    grains: [],
    down: new Float32Array(0),
    speed: new Float32Array(0),
    names: [],
    ink: 0,
    raf: 0,
    at: 0,
  });
  const live = useRef({
    f,
    hover,
    picked,
    look: { mesh: f.mesh, big: f.big, small: 3 } as Look,
    ink: '',
    blue: '',
    grey: '',
    paper: '',
    thread: '',
    font: '',
  });
  live.current.f = f;
  live.current.hover = hover;
  live.current.picked = picked;

  /** Draws this moment, and moves everything on until nothing has anywhere left to go. */
  const turn = useRef<(t?: number) => void>(() => undefined);
  turn.current = (t) => {
    const w = world.current;
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const l = live.current;
    const now = t ?? performance.now();
    const dt = Math.min(1 / 30, w.at ? (now - w.at) / 1000 : 1 / 60);
    w.at = now;
    let moving = false;
    if (t !== undefined) {
      const pluck = (x: number) => {
        const i = Math.floor((x - l.f.left) / THREAD);
        if (i >= 0 && i < w.speed.length) w.speed[i] = Math.min(260, w.speed[i]! + 150);
      };
      for (const g of w.grains) if (step(g, dt, l.look, pluck)) moving = true;
      for (let i = 0; i < w.down.length; i++) {
        if (!w.speed[i] && !w.down[i]) continue;
        w.speed[i] = w.speed[i]! + (-1400 * w.down[i]! - 26 * w.speed[i]!) * dt;
        w.down[i] = w.down[i]! + w.speed[i]! * dt;
        if (Math.abs(w.down[i]!) < 0.05 && Math.abs(w.speed[i]!) < 1) w.down[i] = w.speed[i] = 0;
        else moving = true;
      }
      if (!moving && w.ink < 1) {
        w.ink = Math.min(1, w.ink + dt * 6);
        moving = true;
      }
    }
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, l.f.w, l.f.H);
    // The mesh, and the ground the heap lies on.
    ctx.lineCap = 'round';
    ctx.lineWidth = 2;
    ctx.strokeStyle = l.thread;
    ctx.beginPath();
    for (let i = 0; i < w.down.length; i++) {
      const x = l.f.left + i * THREAD + 3;
      ctx.moveTo(x, l.f.mesh + w.down[i]!);
      ctx.lineTo(x + THREAD - 6, l.f.mesh + w.down[i]!);
    }
    ctx.stroke();
    // What fell first, under what stays.
    ctx.fillStyle = l.grey;
    ctx.beginPath();
    for (const g of w.grains) {
      if (g.stays) continue;
      ctx.moveTo(g.x + g.r, g.y);
      ctx.arc(g.x, g.y, g.r, 0, 6.2832);
    }
    ctx.fill();
    const dot = (i: number, more = 0) => {
      const g = w.grains[i]!;
      const hollow = !w.dots[i]!.clicks;
      ctx.beginPath();
      ctx.arc(g.x, g.y, g.r + 1.5 + more, 0, 6.2832);
      ctx.fillStyle = l.paper;
      ctx.fill();
      ctx.beginPath();
      if (hollow) {
        ctx.arc(g.x, g.y, g.r - 0.9 + more, 0, 6.2832);
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = l.blue;
        ctx.stroke();
      } else {
        ctx.arc(g.x, g.y, g.r + more, 0, 6.2832);
        ctx.fillStyle = l.blue;
        ctx.fill();
      }
    };
    // From the least shown to the most, so the big ones are never covered.
    for (let i = w.grains.length - 1; i >= 0; i--)
      if (w.grains[i]!.stays && i !== l.hover && w.dots[i]!.q !== l.picked) dot(i);
    w.dots.forEach((d, i) => (i === l.hover || d.q === l.picked) && w.grains[i]!.stays && dot(i, 2.5));
    if (w.ink > 0 && w.names.length) {
      ctx.globalAlpha = w.ink;
      ctx.font = l.font;
      for (const n of w.names) {
        ctx.textAlign = n.anchor === 'middle' ? 'center' : n.anchor;
        ctx.fillStyle = l.ink;
        ctx.fillText(n.text, n.x, n.y);
      }
      ctx.globalAlpha = 1;
    }
    w.raf = moving ? requestAnimationFrame((x) => turn.current(x)) : 0;
    if (!moving) w.at = 0;
  };
  const go = () => {
    const w = world.current;
    if (!w.raf) w.raf = requestAnimationFrame((x) => turn.current(x));
  };

  // Colours are read when the theme changes, never on every picture.
  useLayoutEffect(() => {
    const s = getComputedStyle(document.documentElement);
    const v = (name: string) => s.getPropertyValue(name).trim();
    Object.assign(live.current, {
      ink: v('--ink'),
      blue: v('--d1'),
      grey: v('--prev'),
      paper: v('--surface'),
      thread: v('--prev'),
      font: `500 16px ${getComputedStyle(document.body).fontFamily}`,
    });
    turn.current();
  }, [theme]);

  // Dots of its own size on a sharp screen.
  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.round(f.w * dpr);
    c.height = Math.round(f.H * dpr);
  }, [f]);

  const shape = useRef<Frame | null>(null);
  useLayoutEffect(() => {
    const w = world.current;
    const l = live.current;
    const was = w.dots === dots ? null : new Map(w.dots.map((d, i) => [d.q, w.grains[i]!]));
    const resized = shape.current !== f;
    shape.current = f;
    const still = less();
    if (was || resized) {
      const pour = !poured && !still && was !== null && !was.size;
      const old = w.grains;
      w.grains = dots.map((d, i): Grain => {
        const hx = Math.max(f.left + 7, Math.min(f.right - 7, xOf(f, d.place) + nudge(d.q, 1) * 3));
        const hy = yOf(d.shown) + nudge(d.q, 2) * 5;
        const g = was ? was.get(d.q) : old[i];
        if (g) return { ...g, hx, hy };
        return {
          hx,
          hy,
          rx: hx,
          ry: f.floor,
          x: hx,
          y: pour ? -30 - Math.abs(nudge(d.q, 3)) * 90 : hy,
          vx: 0,
          vy: 0,
          r: f.big,
          stays: true,
          wait: pour ? 0.1 + Math.abs(nudge(d.q, 4)) * 0.3 : 0,
          through: false,
          lying: false,
        };
      });
      w.dots = dots;
      if (dots.length) poured = true;
      const threads = Math.floor((f.right - f.left) / THREAD);
      w.down = new Float32Array(threads);
      w.speed = new Float32Array(threads);
    }
    const fallen: number[] = [];
    let let_go = 0;
    w.grains.forEach((g, i) => {
      const stays = on[i] ?? true;
      if (g.stays !== stays) {
        g.stays = stays;
        // Not all in the same instant: a sieve that is shaken, not a trapdoor.
        g.wait = still ? 0 : Math.abs(nudge(dots[i]!.q, 5)) * 0.13;
        if (!stays) g.vx = g.vy = 0;
        let_go++;
      }
      if (!stays) fallen.push(i);
    });
    const heap = pile(
      fallen.map((i) => w.grains[i]!.hx),
      { left: f.left, right: f.right, top: f.mesh + 8, floor: f.floor },
    );
    fallen.forEach((i, k) => ([w.grains[i]!.rx, w.grains[i]!.ry] = heap.at[k]!));
    l.look = { mesh: f.mesh, big: f.big, small: Math.max(1.2, heap.pitch / 2 - 0.5) };
    // Names only for what can be read at once: a long question is read by pointing at it, or in the list.
    const seen = dots
      .map((d, i) => ({ key: d.q, x: w.grains[i]!.hx, y: w.grains[i]!.hy, i }))
      .filter((d) => on[d.i] ?? true);
    w.names = f.small
      ? []
      : placeLabels(
          seen.slice(0, 12).filter((d) => d.key.length <= 24),
          seen,
          { left: f.left + 4, right: f.right - 4 },
        );
    if (let_go || was) w.ink = 0;
    if (still || (resized && !was)) {
      for (const g of w.grains) jump(g, l.look);
      w.ink = 1;
      turn.current();
    } else go();
    // The frame carries yOf; the rest are read from refs. eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dots, on, f]);

  // The tab was in the background, or a dot is pointed at: one fresh picture.
  useEffect(() => {
    if (!world.current.raf) turn.current();
  }, [hover, picked]);
  useEffect(() => () => cancelAnimationFrame(world.current.raf), []);

  const nearest = (e: PointerEvent | MouseEvent): number | null => {
    const box = e.currentTarget.getBoundingClientRect();
    const [px, py] = [e.clientX - box.left, e.clientY - box.top];
    let best: number | null = null;
    let how = 18 * 18;
    world.current.grains.forEach((g, i) => {
      if (!g.stays) return;
      const d = (g.x - px) ** 2 + (g.y - py) ** 2;
      if (d < how) [best, how] = [i, d];
    });
    return best;
  };
  const hit = hover === null ? null : dots[hover];
  const at = hover === null ? null : world.current.grains[hover];
  const ticks = [1, 10, 100, 1000, 10_000, 100_000, 1_000_000].filter((t) => t >= least && t <= most);

  return (
    <div
      ref={ref}
      className="relative select-none"
      style={{ height: f.H, cursor: hit ? 'pointer' : undefined }}
      onPointerMove={(e) => e.pointerType !== 'touch' && setHover(nearest(e))}
      onPointerLeave={() => setHover(null)}
      onClickCapture={(e) => {
        // From the keyboard it is the band that was pressed; and a finger between the dots means the band
        // too.
        const i = e.detail === 0 ? null : nearest(e);
        if (i === null) return;
        e.stopPropagation();
        onPick(dots[i]!.q);
      }}
    >
      {SIFT_BANDS.map(([from, to, name], i) => {
        const x0 = i === 0 ? f.left : xOf(f, from - 0.5);
        const x1 = i === SIFT_BANDS.length - 1 ? f.right : xOf(f, to + 0.5);
        const pressed = place ? bandOf(place[0]) === i : false;
        return (
          <button
            key={name}
            type="button"
            aria-pressed={pressed}
            onClick={() => onPlace(pressed ? null : [from, to])}
            className="sv-band press absolute top-0 flex flex-col items-start rounded-xl px-1.5 pt-3 text-left sm:rounded-2xl sm:px-3 sm:pt-3.5"
            style={{ left: x0 + 1.5, width: x1 - x0 - 3, height: f.mesh - 8, opacity: place && !pressed ? 0.55 : 1 }}
          >
            <span className="num text-[22px] sm:text-[30px]">{short(bands[i] ?? 0)}</span>
            <span className="mt-1 whitespace-nowrap text-[15px] text-muted">{name}</span>
          </button>
        );
      })}
      {ticks.map((t) => (
        <span
          key={t}
          aria-hidden
          className="tnum pointer-events-none absolute -translate-y-1/2 text-right text-[15px] text-muted"
          style={{ left: 0, width: f.left - 7, top: yOf(t) }}
        >
          {t >= 1000 ? `${t / 1000}k` : t}
        </span>
      ))}
      <span
        aria-hidden
        className="pointer-events-none absolute flex -translate-y-1/2 justify-end whitespace-nowrap text-[15px] text-muted"
        style={{ left: 0, width: f.left - 7, top: f.top - 28 }}
      >
        {f.small ? '' : 'Shown'}
      </span>
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        className="pointer-events-none absolute inset-0"
        style={{ width: f.w, height: f.H }}
      />
      <div
        className="pointer-events-none absolute bottom-0 flex items-baseline justify-between gap-3 text-[15px] text-muted"
        style={{ left: f.left, right: 2 }}
      >
        <span className="tnum whitespace-nowrap" aria-live="polite">
          {falls > 0 && <span className="fade-in">{falls.toLocaleString('en-US')} fell through</span>}
        </span>
        <span className="flex items-center gap-3 whitespace-nowrap">
          <span className="inline-flex items-center gap-1.5">
            <i className="sv-key" /> clicked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="sv-key is-none" /> never
          </span>
        </span>
      </div>
      {hit && at && (
        <div
          className="pointer-events-none absolute z-10 w-[260px] rounded-2xl bg-[var(--raised)] p-3.5 text-[16px]"
          style={{
            left: Math.max(0, Math.min(f.w - 262, at.x + 16)),
            top: Math.max(0, Math.min(f.H - 120, at.y - 34)),
            boxShadow: 'var(--shadow)',
          }}
        >
          <div className="font-semibold leading-snug">{hit.q}</div>
          <div className="tnum mt-1.5 text-muted">
            Place {Math.round(hit.place)}, shown {hit.shown.toLocaleString('en-US')}
            {hit.clicks ? `, ${hit.clicks.toLocaleString('en-US')} ${hit.clicks === 1 ? 'click' : 'clicks'}` : ''}
          </div>
        </div>
      )}
    </div>
  );
}
