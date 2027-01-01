import { Earth, type EarthDot } from './engine';

export interface EarthData {
  enabled: boolean;
  show?: boolean;
  online?: number;
  last30?: number;
  minutes?: number[];
  end?: number;
  countries?: Array<{ code: string; name: string; n: number; at?: [number, number] }>;
  range?: string;
  total?: number;
  bars?: number[];
  bucket?: number;
  barsEnd?: number;
  points?: Array<[number, number, number, number]>;
  style?: 'card' | 'globe';
  spot?: 'tag' | 'corner';
  theme?: 'auto' | 'light' | 'dark';
  accent?: string;
  position?: string;
  mobile?: boolean;
  verified?: string;
  t?: number;
}

export interface MountOptions {
  data: string;
  assets: string;
  flags: string;
  theme?: string | null;
  credentials?: RequestCredentials;
  onData?: (d: EarthData) => void;
}

function dress(root: ShadowRoot, css: string, html: string): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = html;
  } catch {
    root.innerHTML = `<style>${css}</style>${html}`;
  }
}

const pictures = new Map<string, Promise<string | null>>();
function picture(url: string): Promise<string | null> {
  let p = pictures.get(url);
  if (!p) {
    p = fetch(url, { credentials: 'omit' })
      .then((r) => (r.ok ? r.blob() : null))
      .then(
        (b) =>
          b &&
          new Promise<string | null>((done) => {
            const f = new FileReader();
            f.onload = () => done(String(f.result));
            f.onerror = () => done(null);
            f.readAsDataURL(b);
          }),
      )
      .catch(() => null);
    pictures.set(url, p);
  }
  return p;
}

export interface Mounted {
  dispose(): void;
}

const MARK = `<svg viewBox="0 0 32 32" width="15" height="15" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M16 1.5a14.5 14.5 0 1 0 0 29 14.5 14.5 0 0 0 0-29Zm4.5 5.4a4.6 4.6 0 1 1 0 9.2 4.6 4.6 0 0 1 0-9.2Z"/></svg>`;

const BASE = `*{box-sizing:border-box}
.dot{position:relative;flex:none;width:9px;height:9px;border-radius:50%;background:var(--ac,#16a34a)}
.dot:after{content:"";position:absolute;inset:-4px;border-radius:50%;background:var(--ac,#16a34a);animation:omh-p 2.2s ease-out infinite}
.dot.off{background:var(--mut,#8a8f8d)}.dot.off:after{display:none}
@keyframes omh-p{0%{transform:scale(.55);opacity:.5}100%{transform:scale(1.9);opacity:0}}
.sky{opacity:0;transition:opacity .7s ease}.sky.on{opacity:1}
.flat{position:absolute;border-radius:50%;background-size:auto 100%;background-position:center}
@media (prefers-reduced-motion:reduce){.dot:after{animation:none}.sky{transition:none}}`;

const CARD_CSS = `:host{display:block;width:100%;max-width:820px;margin-inline:auto}
${BASE}
.c{--bg:#fff;--ink:#0b0d0c;--mut:#6c7371;--faint:rgba(11,13,12,.1);--soft:rgba(11,13,12,.05);--ring:rgba(11,13,12,.08);position:relative;overflow:hidden;isolation:isolate;display:grid;grid-template-columns:var(--cover,44%) minmax(0,1fr);min-height:var(--h,300px);border-radius:20px;background:var(--bg);color:var(--ink);box-shadow:0 0 0 1px var(--ring);font:500 14px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;-webkit-font-smoothing:antialiased}
.c.dark{--bg:#101214;--ink:#f4f5f5;--mut:#989e9c;--faint:rgba(255,255,255,.14);--soft:rgba(255,255,255,.07);--ring:rgba(255,255,255,.1)}
.sky{position:absolute;inset:0;z-index:0}
.sky canvas{-webkit-mask-image:linear-gradient(90deg,#000 var(--cover,44%),transparent calc(var(--cover,44%) + 58px));mask-image:linear-gradient(90deg,#000 var(--cover,44%),transparent calc(var(--cover,44%) + 58px))}
.d{position:relative;z-index:1;grid-column:2;display:flex;flex-direction:column;min-width:0;padding:22px 24px 16px 10px;pointer-events:none}
.d>*{pointer-events:auto}
.top{display:flex;align-items:center;gap:12px;min-height:52px}
.n{font-size:52px;font-weight:600;line-height:1;letter-spacing:-.035em;font-variant-numeric:tabular-nums}
.on{display:inline-flex;align-items:center;gap:9px;margin-left:auto;color:var(--mut);white-space:nowrap}
.on b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}
.l{min-height:19px;margin-top:6px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.still .d{justify-content:center}.still .top,.still .bars{display:none}.still .l{margin:0;font-size:22px;font-weight:600;letter-spacing:-.02em;color:var(--ink)}
.bars{flex:1 1 64px;min-height:56px;margin-top:14px;display:flex;align-items:flex-end;gap:4px;touch-action:pan-y}
.bars i{flex:1 1 0;min-width:0;height:2px;border-radius:2px;background:var(--ink);opacity:.82;transition:height .5s cubic-bezier(.2,.8,.2,1)}
.bars i.z{background:var(--faint);opacity:1}.bars i:last-child:not(.z){background:var(--ac,#16a34a);opacity:1}
.cs{margin:12px -8px 0;padding:0;list-style:none}.cs:empty{display:none}
.cs button{display:flex;align-items:center;gap:10px;width:100%;height:32px;padding:0 8px;border:0;border-radius:9px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .15s ease}
.cs button:hover,.cs .sel button{background:var(--soft)}
.cs button:disabled{background:none;cursor:default}
.cs button:focus-visible{outline:2px solid var(--ink);outline-offset:-2px}
.cs img{flex:none;width:18px;height:18px;border-radius:50%;object-fit:cover;box-shadow:0 0 0 1px var(--faint)}
.cs span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cs b{font-weight:600;font-variant-numeric:tabular-nums}
.by{position:absolute;left:12px;bottom:12px;z-index:2;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px 0 8px;border-radius:15px;background:var(--bg);color:var(--ink);font-size:14px;font-weight:600;letter-spacing:-.01em;text-decoration:none}
.stack{grid-template-columns:minmax(0,1fr);min-height:0}
.stack .sky{height:var(--top,160px);bottom:auto}
.stack .sky canvas{-webkit-mask-image:linear-gradient(180deg,#000 55%,transparent 100%);mask-image:linear-gradient(180deg,#000 55%,transparent 100%)}
.stack .d{grid-column:1;padding:calc(var(--top,160px) + 6px) 18px 12px}
.stack .by{bottom:auto;top:calc(var(--top,160px) - 36px)}
.stack .bars{flex:none;height:64px}`;

const GLOBE_CSS = `:host{display:block}
${BASE}
.g{--bg:#fff;--ink:#0b0d0c;--mut:#6c7371;position:relative;display:block;width:116px;height:116px;opacity:0;transform:translateY(8px);pointer-events:none;transition:opacity .5s ease,transform .5s cubic-bezier(.2,.8,.2,1);font:600 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased}
.g.dark{--bg:#101214;--ink:#f4f5f5;--mut:#989e9c}
.g.on{opacity:1;transform:none;pointer-events:auto}
.g.float{position:fixed;z-index:2147483000}
.g.inline{width:100%;max-width:var(--size,280px);height:auto;aspect-ratio:1;margin-inline:auto}
.bottom-left{left:12px;bottom:12px}.bottom-right{right:12px;bottom:12px}.top-left{left:12px;top:12px}.top-right{right:12px;top:12px}
.orb{position:absolute;inset:0;display:block;color:inherit;outline:none}
.orb:focus-visible{outline:2px solid currentColor;outline-offset:2px;border-radius:50%}
.sky{position:absolute;inset:0;border-radius:50%}
.pill{position:absolute;left:50%;bottom:3px;display:inline-flex;align-items:center;gap:7px;height:26px;padding:0 8px 0 10px;border:0;border-radius:13px;background:var(--bg);color:inherit;font:inherit;box-shadow:0 0 0 1px rgba(11,13,12,.08),0 4px 12px -4px rgba(11,13,12,.3);transform:translateX(-50%);white-space:nowrap;font-variant-numeric:tabular-nums;cursor:pointer}
.inline .pill{bottom:5%;height:32px;padding:0 10px 0 12px;border-radius:16px;gap:8px}
.pill.none{padding:0 7px}.pill.none .dot,.pill.none .n{display:none}
.x{position:absolute;top:2px;right:2px;display:grid;place-items:center;width:22px;height:22px;padding:0;border:0;border-radius:50%;background:var(--bg);color:var(--mut);box-shadow:0 0 0 1px rgba(11,13,12,.08);font:15px/1 sans-serif;cursor:pointer;opacity:0;transition:opacity .15s ease}
.g:hover .x,.x:focus-visible,.open .x{opacity:1}
.pop{position:absolute;z-index:1;display:none;bottom:calc(100% + 10px);width:min(600px,calc(100vw - 24px));border-radius:20px;box-shadow:0 24px 60px -18px rgba(11,13,12,.38)}
.open .pop{display:block}
.below .pop{bottom:auto;top:calc(100% + 10px)}
@media (hover:none){.x{opacity:0;pointer-events:none}.open .x{opacity:1;pointer-events:auto}}
@media (max-width:640px){.g.float{width:92px;height:92px}}
@media (prefers-reduced-motion:reduce){.g,.x{transition:none}}`;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const SPANS: Record<string, string> = {
  '30m': 'the last 30 minutes',
  '1d': 'the last 24 hours',
  '2d': 'the last 2 days',
  '3d': 'the last 3 days',
  '30d': 'the last 30 days',
  '60d': 'the last 60 days',
};
const spanWords = (d: EarthData | null) => SPANS[d?.range ?? '30m'] ?? SPANS['30m']!;
const barsOf = (d: EarthData | null) => ({
  bars: d?.bars ?? d?.minutes ?? [],
  bucket: d?.bucket ?? 60_000,
  end: d?.barsEnd ?? d?.end ?? 0,
  total: d?.total ?? d?.last30 ?? 0,
});
function when(ms: number, bucket: number): string {
  if (bucket < 3_600_000) return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (bucket < 86_400_000) return new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric' });
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function wantsDark(o: MountOptions, d: EarthData | null): boolean {
  if (o.theme === 'auto') return window.matchMedia('(prefers-color-scheme: dark)').matches;
  return (o.theme === 'light' || o.theme === 'dark' ? o.theme : d?.theme) === 'dark';
}

const QUICK = [1000, 2000, 4000, 8000];

function feed(
  host: HTMLElement,
  o: MountOptions,
  near: () => boolean,
  on: (d: EarthData) => void,
  gone: () => void,
  failed?: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let misses = 0;
  let early = 2;
  const tick = async () => {
    clearTimeout(timer);
    if (stopped) return;
    if (!host.isConnected) return gone();
    let soon: number | undefined;
    if (!document.hidden && near()) {
      let got = false;
      try {
        const res = await fetch(o.data, { credentials: o.credentials ?? 'omit' });
        if (res.ok || res.status === 404) {
          const d = (await res.json()) as EarthData;
          got = true;
          misses = 0;
          if (d.enabled && d.show === false && early > 0) {
            early--;
            soon = 4000;
          }
          if (!stopped) on(d);
        }
      } catch {}
      if (!got) {
        soon = QUICK[misses++];
        if (soon === undefined) failed?.();
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), soon ?? 15_000 + Math.random() * 4000);
  };
  return {
    start: () => void tick(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

function dotsOf(d: EarthData): EarthDot[] {
  return (d.points ?? []).map(([lat, lon, w, live]) => ({ lat, lon, w, live: live === 1 }));
}

function firstView(d: EarthData | null, east: number, north: number) {
  let best: [number, number, number, number] | null = null;
  for (const p of d?.points ?? []) if (!best || p[2] > best[2]) best = p;
  if (best) return { lat: clamp(best[0] * 0.7 - north, -60, 42), lon: best[1] - east };
  return { lat: 20 - north, lon: -new Date().getTimezoneOffset() / 4 - east };
}

function flatMap(sky: HTMLElement, assets: string): HTMLElement {
  const flat = document.createElement('div');
  flat.className = 'flat';
  void picture(`${assets}emap-1024.webp`).then((src) => {
    if (src) flat.style.backgroundImage = `url(${src})`;
  });
  sky.append(flat);
  sky.classList.add('on');
  return flat;
}

export function mountCard(host: HTMLElement, o: MountOptions): Mounted {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  dress(
    root,
    CARD_CSS,
    `<section class="c"><div class="sky"></div><div class="d"><div class="top"><span class="n">&ndash;</span><span class="on"></span></div><div class="l">&nbsp;</div><div class="bars"></div><ul class="cs"></ul></div><a class="by" target="_blank" rel="noopener" title="Live numbers, verified by RankTape">${MARK}RankTape</a></section>`,
  );
  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const card = $('.c');
  const sky = $('.sky');
  const num = $('.n');
  const onl = $('.on');
  const bars = $('.bars');
  const list = $('.cs');
  const by = $<HTMLAnchorElement>('.by');
  const head = $('.l');
  let cols: HTMLElement[] = [];
  const columns = (n: number) => {
    if (cols.length === n) return;
    bars.textContent = '';
    for (let i = 0; i < n; i++) bars.append(document.createElement('i'));
    cols = Array.from(bars.children) as HTMLElement[];
  };
  columns(30);

  let data: EarthData | null = null;
  let earth: Earth | null = null;
  let flat: HTMLElement | null = null;
  let near = false;
  let began = false;
  let shown = 0;
  let places = '';
  let names = '';
  let says = '';
  let frame = { cx: 0, cy: 0, r: 1 };
  let hidden = false;
  let over = false;

  const hide = (on: boolean) => {
    hidden = on;
    host.style.display = on ? 'none' : '';
  };

  const drawBars = () => {
    const m = barsOf(data).bars;
    columns(m.length || 30);
    const max = Math.max(8, ...m);
    const room = bars.clientHeight;
    cols.forEach((c, i) => {
      const v = m[i] ?? 0;
      c.classList.toggle('z', !v);
      c.style.height = `${v ? Math.max(4, Math.round((v / max) * room)) : 2}px`;
    });
  };

  const fit = () => {
    const W = card.clientWidth;
    if (!W) return;
    const stack = W < 520;
    card.classList.toggle('stack', stack);
    if (stack) {
      const top = Math.round(clamp(W * 0.46, 128, 210));
      card.style.setProperty('--top', `${top}px`);
      const r = W * 0.8;
      frame = { cx: W / 2, cy: 24 + r, r };
    } else {
      const cover = Math.round(clamp(W * 0.44, 214, 360));
      card.style.setProperty('--cover', `${cover}px`);
      card.style.setProperty('--h', `${Math.round(clamp(W * 0.42, 300, 350))}px`);
      const H = card.clientHeight;
      const r = clamp(H * 0.8, 190, 340);
      frame = { cx: cover - 14 - r, cy: H * 0.52, r };
    }
    earth?.setFrame(frame.cx, frame.cy, frame.r);
    if (flat)
      Object.assign(flat.style, {
        left: `${frame.cx - frame.r}px`,
        top: `${frame.cy - frame.r}px`,
        width: `${frame.r * 2}px`,
        height: `${frame.r * 2}px`,
      });
    drawBars();
  };

  const offsets = (): [number, number] => (card.classList.contains('stack') ? [0, 25] : [17, 0]);

  const planet = () => {
    if (earth || flat) return;
    const [east, north] = offsets();
    const e = new Earth(sky, null, {
      theme: wantsDark(o, data) ? 'dark' : 'light',
      ...firstView(data, east, north),
      assets: o.assets,
      quality: 'lite',
      space: true,
      drag: true,
      zoom: false,
      spin: 4,
      clockSkew: data?.t ? data.t - Date.now() : 0,
    });
    if (!e.ok) {
      flat = flatMap(sky, o.assets);
    } else {
      earth = e;
      e.onReady = () => sky.classList.add('on');
      if (data) e.setDots(dotsOf(data));
      places = JSON.stringify(data?.points ?? []);
    }
    fit();
  };

  const countTo = (n: number) => {
    const from = shown;
    shown = n;
    const say = (v: number) => (num.textContent = v.toLocaleString());
    if (reduced() || !from || from === n) return say(n);
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 700);
      say(Math.round(from + (n - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const turnTo = (at: [number, number], li: HTMLElement) => {
    list.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel'));
    li.classList.add('sel');
    const [east, north] = offsets();
    const v = firstView({ enabled: true, points: [[at[0], at[1], 1, 0]] }, east, north);
    earth?.flyTo(v.lat, v.lon, 1);
  };

  const apply = (d: EarthData) => {
    o.onData?.(d);
    if (over) return;
    if (!d.enabled || d.show === false) return hide(true);
    hide(false);
    data = d;
    if (d.accent) card.style.setProperty('--ac', d.accent);
    card.classList.toggle('dark', wantsDark(o, d));
    earth?.setTheme(wantsDark(o, d) ? 'dark' : 'light');
    if (d.verified) by.href = d.verified;
    const b0 = barsOf(d);
    const online = d.online ?? 0;
    countTo(b0.total);
    const still = !b0.total && !online;
    card.classList.toggle('still', still);
    says = still ? 'Quiet right now' : `${b0.total === 1 ? 'person' : 'people'} in ${spanWords(d)}`;
    if (!bars.matches(':hover')) head.textContent = says;
    onl.textContent = '';
    if (online) {
      const dot = document.createElement('i');
      dot.className = 'dot';
      const b = document.createElement('b');
      b.textContent = online.toLocaleString();
      const words = document.createElement('span');
      words.append(b, ' here now');
      onl.append(dot, words);
    }
    card.setAttribute('aria-label', `${b0.total} ${says}, ${online} here now`);
    const nextNames = JSON.stringify(d.countries ?? []);
    if (nextNames !== names) {
      names = nextNames;
      list.textContent = '';
      let local: Intl.DisplayNames | null = null;
      try {
        local = new Intl.DisplayNames([navigator.language], { type: 'region' });
      } catch {}
      for (const c of d.countries ?? []) {
        if (!/^[A-Za-z]{2}$/.test(c.code)) continue;
        const li = document.createElement('li');
        const row = document.createElement('button');
        row.type = 'button';
        const img = document.createElement('img');
        img.alt = '';
        img.onerror = () => img.remove();
        void picture(`${o.flags}${c.code.toLowerCase()}.webp`).then((src) => {
          if (src) img.src = src;
          else img.remove();
        });
        const name = document.createElement('span');
        name.textContent = local?.of(c.code) ?? c.name;
        const n = document.createElement('b');
        n.textContent = c.n.toLocaleString();
        row.append(img, name, n);
        const at = c.at;
        if (at) {
          row.addEventListener('click', () => turnTo(at, li));
          row.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && turnTo(at, li));
        } else row.disabled = true;
        li.append(row);
        list.append(li);
      }
    }
    if (earth) {
      const next = JSON.stringify(d.points ?? []);
      if (next !== places) {
        places = next;
        earth.setDots(dotsOf(d));
      }
    }
    fit();
    planet();
  };

  const peek = (e: PointerEvent) => {
    const { bars: m, bucket, end } = barsOf(data);
    if (!m.length || !end) return;
    const r = bars.getBoundingClientRect();
    const i = clamp(Math.floor(((e.clientX - r.left) / r.width) * m.length), 0, m.length - 1);
    const n = m[i] ?? 0;
    head.textContent = `${when(end - (m.length - 1 - i) * bucket, bucket)} · ${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;
  };
  bars.addEventListener('pointermove', peek);
  bars.addEventListener('pointerdown', peek);
  bars.addEventListener('pointerleave', () => (head.textContent = says));
  list.addEventListener('pointerleave', () => list.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel')));

  card.classList.toggle('dark', wantsDark(o, null));
  const scheme = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => {
    card.classList.toggle('dark', wantsDark(o, data));
    earth?.setTheme(wantsDark(o, data) ? 'dark' : 'light');
  };
  scheme.addEventListener('change', onScheme);

  const dispose = () => {
    over = true;
    live.stop();
    io.disconnect();
    ro.disconnect();
    scheme.removeEventListener('change', onScheme);
    earth?.dispose();
    earth = null;
    host.style.display = '';
    root.innerHTML = '';
  };
  const live = feed(
    host,
    o,
    () => near || hidden,
    apply,
    () => dispose(),
    () => !data && hide(true),
  );
  const ro = new ResizeObserver(fit);
  ro.observe(card);
  const io = new IntersectionObserver(
    ([e]) => {
      near = Boolean(e?.isIntersecting);
      if (near && !began) {
        began = true;
        live.start();
      }
    },
    { rootMargin: '300px' },
  );
  io.observe(host);
  fit();
  return { dispose };
}

export function mountGlobe(host: HTMLElement, o: MountOptions & { float?: boolean; size?: number }): Mounted {
  const CLOSED = 'omh_earth_closed';
  try {
    if (o.float && sessionStorage.getItem(CLOSED)) return { dispose() {} };
  } catch {}
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const where = (d: EarthData | null) => (o.float ? `float ${d?.position || 'bottom-right'}` : 'inline');
  dress(
    root,
    GLOBE_CSS,
    `<div class="g ${where(null)}"><div class="pop"></div><div class="orb" role="button" tabindex="0" aria-expanded="false"><span class="sky"></span><button class="pill none" type="button" tabindex="-1"><i class="dot off"></i><span class="n"></span>${MARK}</button></div>${o.float ? '<button class="x" type="button" aria-label="Hide">&times;</button>' : ''}</div>`,
  );
  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const g = $('.g');
  const sky = $('.sky');
  const num = $('.n');
  const dot = $('.dot');
  const orb = $('.orb');
  const pop = $('.pop');
  const pill = $('.pill');
  if (o.size) g.style.setProperty('--size', `${clamp(o.size, 80, 640)}px`);
  let earth: Earth | null = null;
  let flat = false;
  let inner: Mounted | null = null;
  let places = '';
  let data: EarthData | null = null;

  const place = () => {
    const size = g.clientWidth;
    earth?.setFrame(size / 2, size / 2, size * (o.float ? 0.42 : 0.45));
  };

  const setOpen = (open: boolean) => {
    g.classList.toggle('open', open);
    orb.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const r = g.getBoundingClientRect();
    g.classList.toggle('below', r.top < 400);
    const w = Math.min(600, window.innerWidth - 24);
    pop.style.left = `${clamp(r.left + r.width / 2 - w / 2, 12, window.innerWidth - w - 12) - r.left}px`;
    if (!inner) {
      const el = document.createElement('div');
      pop.append(el);
      inner = mountCard(el, { ...o, onData: undefined });
    }
  };
  const toggle = () => setOpen(!g.classList.contains('open'));
  const outside = (e: Event) => {
    if (g.classList.contains('open') && !e.composedPath().includes(g)) setOpen(false);
  };
  document.addEventListener('pointerdown', outside);
  pill.addEventListener('click', toggle);
  orb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
    if (e.key === 'Escape') setOpen(false);
  });

  const planet = () => {
    if (earth || flat) return;
    const e = new Earth(sky, null, {
      theme: wantsDark(o, data) ? 'dark' : 'light',
      ...firstView(data, 0, 0),
      assets: o.assets,
      quality: 'lite',
      space: true,
      drag: true,
      zoom: false,
      spin: 7,
      clockSkew: data?.t ? data.t - Date.now() : 0,
    });
    if (!e.ok) {
      flat = true;
      flatMap(sky, o.assets).style.inset = '10px';
      sky.addEventListener('click', toggle);
      return;
    }
    earth = e;
    e.onTap = toggle;
    place();
    e.onReady = () => sky.classList.add('on');
  };

  const apply = (d: EarthData) => {
    o.onData?.(d);
    const small = d.mobile === false && window.innerWidth < 640;
    if (!d.enabled || d.show === false || small) {
      g.classList.remove('on');
      return;
    }
    data = d;
    g.className = `g on ${where(d)}${wantsDark(o, d) ? ' dark' : ''}${g.classList.contains('open') ? ' open' : ''}${g.classList.contains('below') ? ' below' : ''}`;
    if (d.accent) g.style.setProperty('--ac', d.accent);
    const online = d.online ?? 0;
    const total = barsOf(d).total;
    const room = !o.float;
    num.textContent = online
      ? `${online.toLocaleString()}${room ? ' here now' : ''}`
      : total
        ? `${total.toLocaleString()}${room ? (total === 1 ? ' person' : ' people') : ''}`
        : '';
    pill.classList.toggle('none', !online && !total);
    dot.classList.toggle('off', !online);
    orb.setAttribute(
      'aria-label',
      `${online} people on this site now, ${total} in ${spanWords(d)}. Drag to turn the planet. Press for live visitors.`,
    );
    planet();
    earth?.setTheme(wantsDark(o, d) ? 'dark' : 'light');
    const next = JSON.stringify(d.points ?? []);
    if (earth && next !== places) {
      places = next;
      earth.setDots(dotsOf(d));
    }
  };

  const ro = new ResizeObserver(place);
  ro.observe(g);
  const live = feed(
    host,
    o,
    () => true,
    apply,
    () => dispose(),
  );
  const dispose = () => {
    live.stop();
    ro.disconnect();
    document.removeEventListener('pointerdown', outside);
    inner?.dispose();
    earth?.dispose();
    earth = null;
    root.innerHTML = '';
  };
  $('.x')?.addEventListener('click', () => {
    try {
      sessionStorage.setItem(CLOSED, '1');
    } catch {}
    dispose();
  });
  live.start();
  return { dispose };
}
