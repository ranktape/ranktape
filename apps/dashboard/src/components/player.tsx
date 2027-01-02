import { useEffect, useRef, useState } from 'react';
import { Replayer } from '@rrweb/replay';
import '@rrweb/replay/dist/style.css';
import { boxLabel, fromB64, openBox, unpack, type OwnerKey } from '@ranktape/shared/src/seal';
import { getJSON } from '../api';
import { Icon } from './icons';
import { Seg, Spinner } from './ui';

/**
 * Watching one recorded visit. Everything is opened here, in the owner's browser, with their key: the server
 * sends locked boxes. The page is rebuilt in a frame that runs none of its scripts (rrweb's own sandbox,
 * scripts never on). Each page load is its own recording; the row of pages under the picture moves between
 * them.
 */

export interface RecordedPart {
  part: string;
  started: string;
  ended: string;
  boxes: number;
  bytes: number;
  path: string;
}

type Ev = { type: number; timestamp: number };
type Opened = { events: Ev[]; missing: number } | { wrongKey: true };

const FULL_SNAPSHOT = 2;
const META = 4;

/**
 * Open a page load's boxes with any key kept here. A box that won't open is skipped; none opening means
 * another key.
 */
async function openPart(
  base: string,
  session: string,
  domain: string,
  part: string,
  keys: OwnerKey[],
): Promise<Opened> {
  const { boxes } = await getJSON<{ boxes: Array<{ n: number; box: string }> }>(
    `${base}/recordings/${encodeURIComponent(session)}/${part}`,
  );
  let key: OwnerKey | null = null;
  const events: Ev[] = [];
  let missing = 0;
  for (const b of boxes) {
    const box = fromB64(b.box);
    const label = boxLabel(domain, part, b.n);
    let plain: Uint8Array | null = null;
    const tries: OwnerKey[] = key ? [key] : keys;
    for (const k of tries) {
      try {
        plain = await openBox(k.pair, box, label);
        key = k;
        break;
      } catch {}
    }
    if (!plain) {
      missing++;
      continue;
    }
    events.push(...((await unpack(plain)) as Ev[]));
  }
  if (!key) return { wrongKey: true };
  events.sort((a, b) => a.timestamp - b.timestamp);
  // A replay starts from a full picture of the page: anything before the first one can't be drawn.
  const first = events.findIndex((e) => e.type === FULL_SNAPSHOT);
  if (first < 0) return { events: [], missing };
  const meta = events
    .slice(0, first)
    .filter((e) => e.type === META)
    .pop();
  return { events: [...(meta ? [meta] : []), ...events.slice(first)], missing };
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export default function Player({
  base,
  session,
  domain,
  parts,
  keys,
}: {
  base: string;
  session: string;
  domain: string;
  parts: RecordedPart[];
  keys: OwnerKey[];
}) {
  const [at, setAt] = useState(0);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [total, setTotal] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [skip, setSkip] = useState(true);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [room, setRoom] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<Replayer | null>(null);
  const part = parts[at];

  // Open the page load that's chosen.
  useEffect(() => {
    if (!part) return;
    let live = true;
    setOpened(null);
    setError(null);
    openPart(base, session, domain, part.part, keys)
      .then((o) => live && setOpened(o))
      .catch((e) => live && setError((e as Error).message || 'Could not open this recording'));
    return () => {
      live = false;
    };
  }, [base, session, domain, part, keys]);

  // Draw it.
  useEffect(() => {
    const root = stage.current;
    if (!root || !opened || 'wrongKey' in opened || opened.events.length < 2) return;
    root.innerHTML = '';
    const r = new Replayer(opened.events as never, {
      root,
      skipInactive: skip,
      speed,
      showWarning: false,
      mouseTail: false,
      triggerFocus: false,
    });
    player.current = r;
    setTotal(r.getMetaData().totalTime);
    r.on('resize', (d) => setSize(d as { width: number; height: number }));
    r.on('finish', () => setPlaying(false));
    r.play(0);
    setPlaying(true);
    let frame = 0;
    const tick = () => {
      setNow(r.getCurrentTime());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      r.destroy();
      player.current = null;
    };
    // speed and skip are changed on the running player below, without starting again eslint-disable-next-line
    // react-hooks/exhaustive-deps
  }, [opened]);

  useEffect(() => player.current?.setConfig({ speed, skipInactive: skip }), [speed, skip]);

  // The recorded screen, made to fit the room there is.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setRoom(el.clientWidth);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => (ro.disconnect(), window.removeEventListener('resize', measure));
  }, []);
  // As wide as the room, and never so tall that the controls fall off the screen. The window keeps room for
  // the title, the row of pages and the controls.
  const tallest = Math.max(
    200,
    Math.min(640, (typeof window === 'undefined' ? 900 : window.innerHeight) - (parts.length > 1 ? 440 : 390)),
  );
  const scale = size && room ? Math.min(room / size.width, tallest / size.height, 1) : 1;
  useEffect(() => {
    const w = player.current?.wrapper;
    if (w) {
      w.style.transform = `scale(${scale})`;
      w.style.transformOrigin = '0 0';
    }
    if (stage.current)
      stage.current.style.marginLeft = size && room ? `${Math.max(0, (room - size.width * scale) / 2)}px` : '0';
  }, [scale, size, room]);

  const toggle = () => {
    const r = player.current;
    if (!r) return;
    if (playing) r.pause();
    else r.play(now >= total - 50 ? 0 : now);
    setPlaying(!playing);
  };
  // Space plays and pauses, like any video, unless a field or button has the keys.
  const toggleNow = useRef(toggle);
  toggleNow.current = toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key !== ' ' ||
        e.repeat ||
        (e.target as HTMLElement).closest('input, textarea, select, button, [contenteditable]')
      )
        return;
      e.preventDefault();
      toggleNow.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const seek = (ms: number) => {
    const r = player.current;
    if (!r) return;
    if (playing) r.play(ms);
    else r.pause(ms);
    setNow(ms);
  };

  return (
    <div className="space-y-4">
      {parts.length > 1 && (
        <ol className="flex flex-wrap gap-2" aria-label="Pages in this visit">
          {parts.map((p, i) => (
            <li key={p.part}>
              <button
                type="button"
                onClick={() => setAt(i)}
                aria-current={i === at || undefined}
                className={`press rounded-xl px-3 py-2 text-left text-[15px] ${i === at ? 'bg-ink text-surface' : 'bg-hover text-ink-2 hover:text-ink'}`}
              >
                <span className="tnum mr-1.5 opacity-70">{i + 1}</span>
                {p.path}
              </button>
            </li>
          ))}
        </ol>
      )}
      <div
        ref={box}
        onClick={toggle}
        className="relative cursor-pointer overflow-hidden rounded-2xl bg-hover"
        style={{ height: size ? Math.round(size.height * scale) : 360 }}
      >
        <div ref={stage} className="rt-replay" />
        {(!opened || error || 'wrongKey' in opened || opened.events.length < 2) && (
          <div className="absolute inset-0 grid place-items-center px-6 text-center text-[16px] text-ink-2">
            {error ? (
              error
            ) : !opened ? (
              <span className="inline-flex items-center gap-2">
                <Spinner /> Opening with your key…
              </span>
            ) : 'wrongKey' in opened ? (
              'This page was locked with another key. Add that key on this browser to watch it.'
            ) : (
              'The start of this page didn’t arrive, so it can’t be shown.'
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? 'Pause' : 'Play'}
          className="press grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-surface"
        >
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        <span className="tnum w-[92px] shrink-0 text-[15px] text-muted">
          {clock(now)} / {clock(total)}
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(total, 1)}
          value={Math.min(now, total)}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Where in the recording"
          className="rt-range min-w-[140px] flex-1"
          style={{ ['--at' as string]: `${total ? (Math.min(now, total) / total) * 100 : 0}%` }}
        />
        <Seg role="radiogroup" aria-label="Speed">
          {[1, 2, 4].map((x) => (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={speed === x}
              aria-selected={speed === x}
              onClick={() => setSpeed(x)}
              className="tnum"
            >
              {x}×
            </button>
          ))}
        </Seg>
        <button
          type="button"
          role="switch"
          aria-checked={skip}
          onClick={() => setSkip(!skip)}
          className="chip-switch press !h-9 !text-[15px]"
        >
          <span className="chip-switch-mark" aria-hidden>
            <Icon name={skip ? 'check' : 'plus'} size={12} strokeWidth={2.5} />
          </span>
          Skip quiet parts
        </button>
      </div>

      {opened && !('wrongKey' in opened) && opened.missing > 0 && (
        <p className="text-[15px] text-muted">
          {opened.missing === 1 ? 'One piece' : `${opened.missing} pieces`} of this page didn’t open, so the replay
          skips there.
        </p>
      )}
    </div>
  );
}
