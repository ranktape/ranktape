import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Earth, type EarthPin } from '@ranktape/earth/engine';
import { realSky } from '@ranktape/earth/sky';
import { useData, type Row } from '../api';
import { useApp } from '../context';
import { compact } from '../format';
import { rangeLabel, todayIn } from '../period';
import { statsQuery } from '../router';
import { PERIOD_LABELS } from './controls';
import { gatherPlaces, middleOf, type Place } from './earthPlaces';
import { Face } from './face';
import { Icon } from './icons';
import { EARTH_ASSETS } from './LiveGlobe';
import { Modal, Seg, Spinner } from './ui';

/**
 * A picture of your Earth to post: the planet among the real stars, a face wherever people came from (or
 * everybody who is here right now, ringed like a story), and the numbers, sized for each place people post.
 * Drawn on this device from the same planet as the dashboard, at full sharpness.
 */

interface Size {
  id: string;
  name: string;
  w: number;
  h: number;
}

const SIZES: Size[] = [
  { id: 'post', name: 'Instagram post', w: 1080, h: 1350 },
  { id: 'story', name: 'Story', w: 1080, h: 1920 },
  { id: 'square', name: 'Square', w: 1080, h: 1080 },
  { id: 'x', name: 'X post', w: 1600, h: 900 },
  { id: 'linkedin', name: 'LinkedIn', w: 1200, h: 627 },
];

/** Where everything goes on each size (output pixels). */
interface Plan {
  planet: { cx: number; cy: number; r: number };
  text?: {
    x: number;
    align: CanvasTextAlign;
    domain: [number, number];
    big: [number, number];
    label: [number, number];
    when: [number, number];
  };
  badge: { x: number; y: number; align: CanvasTextAlign; size: number };
}

function plan(s: Size, numbers: boolean): Plan {
  const { w, h } = s;
  if (!numbers)
    return {
      planet: { cx: w / 2, cy: h / 2 - Math.min(w, h) * 0.02, r: Math.min(w, h) * 0.4 },
      badge: { x: w / 2, y: h - Math.min(w, h) * 0.05, align: 'center', size: Math.round(Math.min(w, h) * 0.024) },
    };
  // [y of the line's middle, font px]
  switch (s.id) {
    case 'story':
      return {
        planet: { cx: 540, cy: 1190, r: 470 },
        text: { x: 540, align: 'center', domain: [250, 38], big: [395, 168], label: [500, 42], when: [560, 32] },
        badge: { x: 540, y: 1820, align: 'center', size: 28 },
      };
    case 'square':
      return {
        planet: { cx: 540, cy: 770, r: 365 },
        text: { x: 540, align: 'center', domain: [92, 30], big: [190, 116], label: [268, 32], when: [314, 26] },
        badge: { x: 1030, y: 1036, align: 'right', size: 24 },
      };
    case 'x':
      return {
        planet: { cx: 1135, cy: 450, r: 365 },
        text: { x: 112, align: 'left', domain: [292, 34], big: [408, 136], label: [500, 38], when: [552, 30] },
        badge: { x: 112, y: 826, align: 'left', size: 26 },
      };
    case 'linkedin':
      return {
        planet: { cx: 862, cy: 313, r: 255 },
        text: { x: 80, align: 'left', domain: [180, 26], big: [272, 104], label: [342, 28], when: [382, 22] },
        badge: { x: 80, y: 574, align: 'left', size: 20 },
      };
    default:
      return {
        planet: { cx: 540, cy: 880, r: 405 },
        text: { x: 540, align: 'center', domain: [118, 32], big: [228, 132], label: [318, 36], when: [368, 28] },
        badge: { x: 540, y: 1312, align: 'center', size: 26 },
      };
  }
}

const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Inter, Roboto, sans-serif';

/** A face as a picture (the same drawing as on the dashboard). */
async function faceImage(seed: string): Promise<HTMLImageElement> {
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(<Face seed={seed} size={128} />));
  const svg = host.innerHTML.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  root.unmount();
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  return img;
}

interface Content {
  domain: string;
  total: number;
  countries: number;
  /** the people here this moment, not a stretch of days */
  live: boolean;
  when: string;
  places: Array<Place & { face?: string }>;
}

/** Someone on the site right now (pages/Live.tsx). */
export interface Here {
  id: string;
  lat: number | null;
  lon: number | null;
  country: string;
}

/** Draws one picture. Throws if this device can't draw the planet. */
async function draw(size: Size, numbers: boolean, c: Content): Promise<Blob> {
  const p = plan(size, numbers);
  const k = 2;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${size.w / k}px;height:${size.h / k}px;pointer-events:none;`;
  document.body.appendChild(host);
  const middle = middleOf(c.places) ?? { lat: 20, lon: 10 };
  const earth = new Earth(host, null, {
    theme: 'dark',
    space: true,
    sky: realSky,
    labels: true,
    quality: 'full',
    drag: false,
    zoom: true,
    spin: 0,
    lat: Math.max(-28, Math.min(42, middle.lat * 0.8)),
    lon: middle.lon,
    assets: EARTH_ASSETS,
    pixelRatio: k,
  });
  try {
    if (!earth.ok) throw new Error('no-webgl');
    earth.setFrame(p.planet.cx / k, p.planet.cy / k, p.planet.r / k);
    await earth.sharp(15_000);
    // Faces where people came from, the ones nearest us on top. People here now each have their own, side by
    // side; a stretch of days has one for each place, with how many.
    const crowd = c.places.length;
    const fr = Math.max(
      c.live ? 20 : 26,
      p.planet.r * (!c.live ? 0.092 : crowd > 40 ? 0.062 : crowd > 16 ? 0.082 : 0.105),
    );
    const fs = Math.round(fr * 0.62);
    const near = c.live
      ? [...c.places].slice(0, 90)
      : gatherPlaces(c.places, 14, Math.max(6, ((fr * 2.4) / p.planet.r) * (180 / Math.PI)));
    // The planet's names keep clear of the faces and their numbers (the engine counts in its own CSS pixels).
    const right = (n: number) => (n > 1 ? fr + fs * 0.3 + fs * 0.64 * compact(n).length : fr);
    const pins = near.map(
      (s): EarthPin => ({
        lat: s.lat,
        lon: s.lon,
        el: document.createElement('div'),
        box: [-fr / k, -fr / k, right(s.n) / k, fr / k],
        apart: c.live ? (fr * 2.36) / k : undefined,
      }),
    );
    earth.setPins(new Map(pins.map((pin, i) => [String(i), pin])));
    if (c.live) earth.settlePins();
    const spots = near
      .map((s, i) => {
        const at = earth.project(s.lat, s.lon);
        return { s, at: { x: at.x + (pins[i]!.aside?.x ?? 0), y: at.y + (pins[i]!.aside?.y ?? 0), facing: at.facing } };
      })
      .filter((x) => x.at.facing > 0.16)
      .sort((a, b) => a.at.facing - b.at.facing);
    const globe = earth.picture();
    const out = document.createElement('canvas');
    out.width = size.w;
    out.height = size.h;
    const g = out.getContext('2d')!;
    // deep space, a little lighter behind the planet
    const bg = g.createRadialGradient(
      p.planet.cx,
      p.planet.cy,
      p.planet.r * 0.6,
      p.planet.cx,
      p.planet.cy,
      Math.hypot(size.w, size.h) * 0.75,
    );
    bg.addColorStop(0, '#11244c');
    bg.addColorStop(0.45, '#0c1c3f');
    bg.addColorStop(1, '#07112a');
    g.fillStyle = bg;
    g.fillRect(0, 0, size.w, size.h);
    g.drawImage(globe, 0, 0);

    const faces = await Promise.all(
      spots.map((x) => faceImage((x.s as Content['places'][number]).face ?? `s:${x.s.lat},${x.s.lon}`)),
    );
    spots.forEach(({ s, at }, i) => {
      const x = at.x * k,
        y = at.y * k;
      const a = Math.min(1, (at.facing - 0.16) / 0.25);
      g.globalAlpha = a;
      // just the face, no frame, lifted by a soft shadow
      g.save();
      g.shadowColor = 'rgba(2, 6, 20, 0.6)';
      g.shadowBlur = fr * 0.8;
      g.shadowOffsetY = fr * 0.3;
      g.fillStyle = '#0b1226';
      g.beginPath();
      g.arc(x, y, fr * 0.98, 0, Math.PI * 2);
      g.fill();
      g.restore();
      // here right now: the same ring as on the live Earth
      if (c.live) {
        for (const [wide, colour] of [
          [0.2, '#17c96a'],
          [0.11, '#fff'],
        ] as const) {
          g.fillStyle = colour;
          g.beginPath();
          g.arc(x, y, fr * (1 + wide), 0, Math.PI * 2);
          g.fill();
        }
      }
      g.save();
      g.beginPath();
      g.arc(x, y, fr, 0, Math.PI * 2);
      g.clip();
      g.drawImage(faces[i]!, x - fr, y - fr, fr * 2, fr * 2);
      g.restore();
      if (!c.live && s.n > 1) {
        const t = compact(s.n);
        // how many, as a plain number beside the face: ink with a thin white edge, like the map's own names
        const tx = x + fr + fs * 0.3,
          ty = y + fs * 0.04;
        g.font = `700 ${fs}px ${FONT}`;
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.lineJoin = 'round';
        g.lineWidth = Math.max(2, fs * 0.24);
        g.strokeStyle = 'rgba(255, 255, 255, 0.92)';
        g.strokeText(t, tx, ty);
        g.fillStyle = '#0b0d0c';
        g.fillText(t, tx, ty);
      }
      g.globalAlpha = 1;
    });

    // the numbers
    if (p.text) {
      const t = p.text;
      g.textAlign = t.align;
      g.textBaseline = 'middle';
      g.fillStyle = 'rgba(255, 255, 255, 0.72)';
      g.font = `600 ${t.domain[1]}px ${FONT}`;
      g.fillText(c.domain, t.x, t.domain[0]);
      g.fillStyle = '#fff';
      g.font = `700 ${t.big[1]}px ${FONT}`;
      (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${-t.big[1] * 0.035}px`;
      g.fillText(c.total.toLocaleString('en-US'), t.x, t.big[0]);
      (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px';
      g.fillStyle = 'rgba(255, 255, 255, 0.82)';
      g.font = `500 ${t.label[1]}px ${FONT}`;
      const who = c.live
        ? c.total === 1
          ? 'person here now'
          : c.countries > 1
            ? 'people here now,'
            : 'people here now'
        : c.total === 1
          ? 'visitor'
          : 'visitors';
      g.fillText(c.countries > 1 ? `${who} from ${c.countries} countries` : who, t.x, t.label[0]);
      g.fillStyle = 'rgba(255, 255, 255, 0.5)';
      g.font = `500 ${t.when[1]}px ${FONT}`;
      g.fillText(c.when, t.x, t.when[0]);
    }

    // our badge: the mark and the name, quiet
    {
      const b = p.badge;
      g.font = `600 ${b.size}px ${FONT}`;
      g.textBaseline = 'middle';
      const word = 'RankTape';
      const tw = g.measureText(word).width;
      const m = b.size * 0.9,
        gap = b.size * 0.4;
      const all = m + gap + tw;
      const x0 = b.align === 'center' ? b.x - all / 2 : b.align === 'right' ? b.x - all : b.x;
      g.globalAlpha = 0.78;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(x0 + m / 2, b.y, m / 2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#0c1c3f';
      g.beginPath();
      g.arc(x0 + m / 2 + m * 0.14, b.y - m * 0.14, m * 0.16, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fff';
      g.textAlign = 'left';
      g.fillText(word, x0 + m + gap, b.y + b.size * 0.03);
      g.globalAlpha = 1;
    }
    return await new Promise<Blob>((done, fail) =>
      out.toBlob((blob) => (blob ? done(blob) : fail(new Error('toBlob'))), 'image/png'),
    );
  } finally {
    earth.dispose();
    host.remove();
  }
}

export default function EarthShare({ onClose, now }: { onClose: () => void; now?: Here[] }) {
  const { site, route, base } = useApp();
  const placesData = useData<{ places: Place[] }>(`${base}/places?${statsQuery(route)}`);
  const rows = useData<Row[]>(`${base}/breakdown?${statsQuery(route, { dim: 'country', limit: '250', compare: '1' })}`);
  const places = placesData.data?.places;
  const total = (rows.data ?? []).reduce((n, r) => n + r.visitors, 0);
  // Those that sent somebody now: the list also has the ones that only did in the days before.
  const countries = (rows.data ?? []).filter((r) => r.visitors > 0).length;
  const loaded = Boolean(places && rows.data);
  // Who was here when the picture was asked for: it doesn't redraw itself each time somebody comes or goes.
  const [here] = useState(() => (now?.some((v) => v.lat !== null) ? { people: now, at: new Date() } : null));
  const [live, setLive] = useState(Boolean(here));
  const [size, setSize] = useState<Size>(SIZES.find((x) => x.id === (here ? 'story' : 'post'))!);
  const [numbers, setNumbers] = useState(true);
  const [pic, setPic] = useState<{ key: string; url: string; blob: Blob } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState<'copied' | null>(null);
  const cache = useRef(new Map<string, { url: string; blob: Blob }>());
  const when =
    route.period === 'custom' && route.from
      ? rangeLabel(route.from, route.to ?? todayIn(site.timezone), site.timezone)
      : PERIOD_LABELS[route.period];
  const content = useMemo<Content | null>(() => {
    if (live && here) {
      const at = here.at.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: site.timezone,
      });
      const spots = here.people.flatMap((v) =>
        v.lat !== null && v.lon !== null
          ? [{ lat: v.lat, lon: v.lon, country: v.country, n: 1, paid: 0, face: v.id }]
          : [],
      );
      return {
        domain: site.domain,
        total: here.people.length,
        countries: new Set(here.people.map((v) => v.country).filter(Boolean)).size,
        live: true,
        when: at,
        places: spots,
      };
    }
    return loaded ? { domain: site.domain, total, countries, live: false, when, places: places ?? [] } : null;
  }, [live, here, loaded, site.domain, site.timezone, total, countries, when, places]);
  const key = `${live ? 'live' : 'days'}|${size.id}|${numbers ? 1 : 0}`;

  useEffect(() => {
    if (!content) return;
    let live = true;
    const had = cache.current.get(key);
    if (had) {
      setPic({ key, ...had });
      return;
    }
    setBusy(true);
    setFailed(false);
    draw(size, numbers, content)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        cache.current.set(key, { url, blob });
        if (live) setPic({ key, url, blob });
      })
      .catch(() => live && setFailed(true))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [key, size, numbers, content]);

  useEffect(() => {
    const all = cache.current;
    return () => {
      for (const v of all.values()) URL.revokeObjectURL(v.url);
    };
  }, []);

  const name = `${site.domain}-earth-${size.id}.png`;
  const file = pic && pic.key === key ? new File([pic.blob], name, { type: 'image/png' }) : null;
  const canShare = Boolean(file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] }));
  const download = () => {
    if (!pic) return;
    const a = document.createElement('a');
    a.href = pic.url;
    a.download = name;
    a.click();
  };
  const copy = async () => {
    if (!pic) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pic.blob })]);
      setDone('copied');
      setTimeout(() => setDone(null), 1800);
    } catch {
      download();
    }
  };
  const share = async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: `${site.domain} on RankTape` });
    } catch {}
  };

  return (
    <Modal open onClose={onClose} title="Share your Earth" width={880}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_260px] sm:gap-5">
        <div className="earth-space relative grid min-h-[32vh] place-items-center overflow-hidden rounded-[16px] p-2.5 sm:min-h-[460px] sm:p-4">
          {pic && (
            <img
              src={pic.url}
              alt={`Your Earth, ${size.name}`}
              // A page whose security header refuses blob: pictures still shows it: the same picture, as
              // data.
              onError={(e) => {
                const img = e.currentTarget;
                if (img.src.startsWith('data:')) return;
                const r = new FileReader();
                r.onload = () => typeof r.result === 'string' && (img.src = r.result);
                r.readAsDataURL(pic.blob);
              }}
              className={`max-h-[31vh] w-auto sm:max-h-[56vh] max-w-full rounded-[10px] shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8)] transition-opacity duration-300 ${busy ? 'opacity-40' : ''}`}
            />
          )}
          {(busy || !content) && (
            <span className="absolute inset-0 grid place-items-center text-white/80">
              <Spinner size={22} />
            </span>
          )}
          {failed && !busy && <span className="text-[16px] text-white/80">This device can't draw the Earth.</span>}
        </div>
        <div className="flex min-w-0 flex-col">
          {here && (
            <Seg className="mb-2 w-full sm:mb-3" role="tablist">
              <button type="button" role="tab" aria-selected={live} onClick={() => setLive(true)} className="flex-1">
                Right now
              </button>
              <button type="button" role="tab" aria-selected={!live} onClick={() => setLive(false)} className="flex-1">
                {when}
              </button>
            </Seg>
          )}
          <div
            role="radiogroup"
            aria-label="Size"
            className="scroll-thin -mx-1 flex gap-1 overflow-x-auto px-1 sm:mx-0 sm:block sm:space-y-1 sm:overflow-visible sm:px-0"
          >
            {SIZES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={s.id === size.id}
                onClick={() => setSize(s)}
                className={`press flex shrink-0 items-center gap-2 rounded-[12px] px-3 py-2 text-left sm:w-full sm:gap-3 sm:py-2.5 ${s.id === size.id ? 'bg-hover' : 'hover:bg-hover'}`}
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center">
                  <span
                    className={`block rounded-[3px] ${s.id === size.id ? 'bg-ink' : 'bg-[var(--axis)]'}`}
                    style={{
                      width: s.w >= s.h ? 26 : Math.round((26 * s.w) / s.h),
                      height: s.h >= s.w ? 26 : Math.round((26 * s.h) / s.w),
                    }}
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-nowrap text-[16px] font-medium">{s.name}</span>
                  <span className="tnum hidden text-[15px] text-muted sm:block">
                    {s.w} × {s.h}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={numbers}
            onClick={() => setNumbers(!numbers)}
            className="press mt-1 flex items-center justify-between rounded-[12px] px-3 py-2.5 sm:mt-3 text-left text-[16px] hover:bg-hover"
          >
            Show numbers
            <span
              className={`relative h-6 w-10 rounded-full transition-colors ${numbers ? 'bg-ink' : 'bg-[var(--axis)]'}`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-transform ${numbers ? 'translate-x-[18px]' : 'translate-x-0.5'}`}
              />
            </span>
          </button>
          <div className="mt-auto flex gap-2 pt-2 sm:flex-col sm:pt-5 [&>*]:flex-1 sm:[&>*]:flex-none">
            {canShare ? (
              <button
                type="button"
                onClick={share}
                disabled={!pic || busy}
                className="btn-ink inline-flex h-12 items-center justify-center gap-2 rounded-[12px] text-[17px] font-semibold disabled:opacity-50"
              >
                <Icon name="share" size={17} /> Share
              </button>
            ) : (
              <button
                type="button"
                onClick={download}
                disabled={!pic || busy}
                className="btn-ink inline-flex h-12 items-center justify-center gap-2 rounded-[12px] text-[17px] font-semibold disabled:opacity-50"
              >
                <Icon name="download" size={17} /> Download
              </button>
            )}
            <button
              type="button"
              onClick={canShare ? download : copy}
              disabled={!pic || busy}
              className="press inline-flex h-11 items-center justify-center gap-2 rounded-[12px] text-[16px] font-medium hover:bg-hover disabled:opacity-50"
            >
              {canShare ? (
                <>
                  <Icon name="download" size={16} /> Save
                </>
              ) : done === 'copied' ? (
                <>
                  <Icon name="check" size={16} /> Copied
                </>
              ) : (
                <>
                  <Icon name="copy" size={16} /> Copy
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
