import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { atOf, GUIDES, NARROW, ringSteps, type Guide } from '@ranktape/shared/src/guides';
import { seek } from '@ranktape/shared/src/seek';
import { navigate, useRoute, type Route, type View } from '../router';
import { Icon } from './icons';
import { Button, IconButton } from './ui';

const screenOf = (g: Guide): Pick<Route, 'view' | 'params'> => {
  const { view = 'overview', ...params } = Object.fromEntries(new URLSearchParams(g.open));
  return { view: view as View, params };
};
const FIRST_TAB = new Set(['site', 'setup']);
const onScreen = (r: Route, g: Guide): boolean => {
  const s = screenOf(g);
  return (
    r.view === s.view &&
    Object.entries(s.params).every(([k, v]) => r.params[k] === v || (k === 'tab' && !r.params.tab && FIRST_TAB.has(v)))
  );
};
const anySite = (g: Guide): boolean => /view=sites|add=site/.test(g.open);

const words = (s: string) =>
  s.split('**').map((t, i) =>
    i % 2 ? (
      <b key={i} className="font-semibold text-ink">
        {t}
      </b>
    ) : (
      t
    ),
  );
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const GLIDE_MS = 520;
const ease = (t: number) => 1 - (1 - t) ** 4;
const PAD = 6;

type Box = { x: number; y: number; w: number; h: number };

const PATIENCE_MS = 2600;
const PUSHED = 120;

export default function GuideRing({
  id,
  asked,
  site,
  rank,
  onClose,
}: {
  id: string;
  asked: Route;
  site?: string;
  rank: number | null;
  onClose: () => void;
}) {
  const guide = useMemo(() => GUIDES.find((g) => g.id === id) ?? null, [id]);
  const route = useRoute();
  const [at, setAt] = useState(0);
  const [el, setEl] = useState<Element | null>(null);
  const [missing, setMissing] = useState(false);
  const [away, setAway] = useState(false);
  const ring = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);

  const steps = useMemo(() => (guide ? ringSteps(guide, window.innerWidth < NARROW) : []), [guide]);
  const total = steps.length;
  const step = steps[at];
  const done = at >= total;
  const choosing = Boolean(guide) && !anySite(guide!) && !site;
  const here = guide ? onScreen(route, guide) : false;

  const start = useCallback(() => {
    setAt(0);
    setMissing(false);
    if (guide) navigate({ ...screenOf(guide), filters: {} });
  }, [guide]);

  const taken = useRef(Boolean(guide && (site || anySite(guide)) && onScreen(asked, guide)));
  useEffect(() => {
    if (!guide) return onClose();
    if (choosing || taken.current) return;
    taken.current = true;
    if (!here) start();
  }, [guide, choosing, here, start, onClose]);

  useEffect(() => {
    if (!guide || choosing) return;
    let since = Date.now();
    let last: Element | null = null;
    let mine = true;
    const theirs = () => void (mine = false);
    const place = (e: Element) => e.getBoundingClientRect().top + window.scrollY;
    let stood = 0;
    const show = (e: Element, how: ScrollBehavior) => {
      stood = place(e);
      e.scrollIntoView({ block: 'center', behavior: calm() ? 'instant' : how });
    };
    const target = (i: number, turn = true): Element | null => {
      const s = steps[i];
      if (!s?.at) return null;
      const { kind, name } = atOf(s.at);
      return seek(kind, name, s.near, turn);
    };
    const look = () => {
      const now = target(at);
      if (now) since = Date.now();
      if (now !== last) {
        last = now;
        setEl(now);
        if (now) show(now, 'smooth');
      } else if (now && mine) {
        const r = now.getBoundingClientRect();
        const mid = (r.top + Math.min(r.height, window.innerHeight) / 2) / window.innerHeight;
        if (mid < 0.12 || mid > 0.88 || Math.abs(place(now) - stood) > PUSHED) show(now, 'smooth');
      }
      const lost = !now && Boolean(steps[at]?.at) && Date.now() - since > PATIENCE_MS;
      if (lost && target(at + 1)) setAt(at + 1);
      else setMissing(lost);
    };
    const pressed = (e: Event) => {
      const on = e.target as Element;
      if (bubble.current?.contains(on)) return;
      for (const i of [at, at + 1]) {
        const s = steps[i];
        const t = s?.at && /^(press|mark):/.test(s.at) ? target(i, false) : null;
        if (t?.contains(on) && t.getAttribute('title') !== 'Show it') return setAt(i + 1);
      }
    };
    const filled = (e: Event) => {
      if (steps[at]?.at?.startsWith('type:') && target(at, false) === e.target && (e.target as HTMLInputElement).value)
        setAt(at + 1);
    };
    setMissing(false);
    look();
    const t = setInterval(look, 280);
    document.addEventListener('click', pressed, true);
    document.addEventListener('change', filled, true);
    const moves = ['wheel', 'touchmove', 'keydown'];
    for (const k of moves) window.addEventListener(k, theirs, { passive: true });
    return () => {
      clearInterval(t);
      document.removeEventListener('click', pressed, true);
      document.removeEventListener('change', filled, true);
      for (const k of moves) window.removeEventListener(k, theirs);
    };
  }, [guide, steps, at, choosing]);

  useEffect(() => {
    if (!el) return setAway(false);
    const eye = new IntersectionObserver(([e]) => setAway(!e!.isIntersecting));
    eye.observe(el);
    return () => eye.disconnect();
  }, [el]);

  const drawn = useRef<{ box: Box | null; round: number; x: number; y: number }>({
    box: null,
    round: 12,
    x: NaN,
    y: NaN,
  });
  useLayoutEffect(() => {
    const r = ring.current;
    const b = bubble.current;
    if (!r || !b) return;
    const was = { ...drawn.current };
    const began = performance.now();
    const round = el ? Math.max(8, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) + PAD : was.round;
    const side = el?.closest('[role=dialog]') ?? null;
    let frame = 0;
    const draw = () => {
      const t = calm() ? 1 : ease(Math.min(1, (performance.now() - began) / GLIDE_MS));
      const mix = (from: number, to: number) => (Number.isFinite(from) ? from + (to - from) * t : to);
      const vw = document.documentElement.clientWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const bw = b.offsetWidth;
      const bh = b.offsetHeight;
      let x = (vw - bw) / 2;
      let y = vh - bh - 20;
      if (el?.isConnected) {
        const c = el.getBoundingClientRect();
        const to = { x: c.left - PAD, y: c.top - PAD, w: c.width + PAD * 2, h: c.height + PAD * 2 };
        const f = was.box;
        const box = {
          x: mix(f?.x ?? NaN, to.x),
          y: mix(f?.y ?? NaN, to.y),
          w: mix(f?.w ?? NaN, to.w),
          h: mix(f?.h ?? NaN, to.h),
        };
        drawn.current.box = box;
        drawn.current.round = mix(was.round, round);
        r.style.transform = `translate(${box.x}px, ${box.y}px)`;
        r.style.width = `${box.w}px`;
        r.style.height = `${box.h}px`;
        r.style.borderRadius = `${Math.min(drawn.current.round, box.h / 2)}px`;
        const d = side?.getBoundingClientRect();
        if (d && d.right + 16 + bw <= vw - 12) [x, y] = [d.right + 16, c.top + c.height / 2 - bh / 2];
        else if (d && d.left - 16 - bw >= 12) [x, y] = [d.left - 16 - bw, c.top + c.height / 2 - bh / 2];
        else {
          x = c.left + Math.min(c.width / 2, 200) - bw / 2;
          y = c.bottom + PAD + 12 + bh <= vh - 12 ? c.bottom + PAD + 12 : c.top - PAD - 12 - bh;
        }
      }
      x = Math.max(12, Math.min(vw - bw - 12, x));
      y = Math.max(12, Math.min(vh - bh - 12, y));
      drawn.current.x = mix(was.x, x);
      drawn.current.y = mix(was.y, y);
      b.style.transform = `translate(${drawn.current.x}px, ${drawn.current.y}px)`;
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [el, at, choosing, guide]);

  useEffect(() => {
    const b = bubble.current;
    if (!b) return;
    const keep = (e: Event) => e.stopPropagation();
    for (const k of ['mousedown', 'pointerdown', 'touchstart']) b.addEventListener(k, keep, { passive: true });
    return () => {
      for (const k of ['mousedown', 'pointerdown', 'touchstart']) b.removeEventListener(k, keep);
    };
  }, []);

  if (!guide) return null;
  const needs = guide.who && rank !== null && rank < (guide.who === 'owner' ? 3 : 2) ? guide.who : null;
  const say = choosing ? 'First, press the website it is for.' : done ? words(guide.then) : words(step!.do);
  const gone = missing && !done && !choosing;
  return createPortal(
    <>
      <div
        ref={ring}
        data-guide-ring=""
        aria-hidden
        className={`guide-ring ${el && !away && !done && !choosing ? 'is-on' : ''}`}
      >
        <i key={at} />
      </div>
      <div ref={bubble} data-guide-ring="" role="group" aria-label={guide.title} className="guide-bubble pop">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 pt-1 text-[16px] leading-snug text-ink-2" role="status" aria-live="polite">
            {done && (
              <span className="arrive mr-2 inline-grid h-5 w-5 place-items-center rounded-full bg-[var(--neon-2)] align-[-4px] text-black">
                <Icon name="check" size={12} strokeWidth={3} />
              </span>
            )}
            {say}
          </div>
          <IconButton icon="x" label="Close the guide" onClick={onClose} className="-mr-1.5 -mt-0.5 shrink-0" />
        </div>
        {gone && (
          <div className="mt-1.5 text-[15px] text-muted">
            {needs
              ? `Only an ${needs} can do this.`
              : here
                ? 'Not on this screen yet, or done already.'
                : "It's on another screen."}
          </div>
        )}
        {!choosing && (
          <div className="mt-2 flex min-h-9 items-center justify-between gap-2">
            <span className="tnum text-[15px] text-muted">{done || total < 2 ? '' : `${at + 1} of ${total}`}</span>
            <div className="-mr-1 flex items-center">
              {done ? (
                <Button size="sm" onClick={onClose}>
                  Done
                </Button>
              ) : (
                <>
                  {gone && !needs && (
                    <Button size="sm" variant="ghost" onClick={start}>
                      {here ? 'Start again' : 'Take me there'}
                    </Button>
                  )}
                  {el && away && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => el.scrollIntoView({ block: 'center', behavior: calm() ? 'instant' : 'smooth' })}
                    >
                      Where is it?
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setAt(at + 1)}>
                    Next
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </>,
    document.body,
  );
}
