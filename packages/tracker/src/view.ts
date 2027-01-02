/**
 * RankTape page view: draws visitors' clicks on the real page, for the site's owner only.
 *
 * Loaded by rt.js when the address has #rt-view=<token> (the dashboard opens the page that way). It only
 * draws, in its own sealed layer. It reads nothing from the page except where elements are, and it stops the
 * page's own buttons from firing so that looking around changes nothing. All names are drawn as plain text,
 * so nothing that comes in here can run as code.
 */
export {};

interface El {
  s: string;
  l: string;
  i: number;
  clicks: number;
  people: number;
  rage: number;
  dead: number;
  ex: number;
  ey: number;
  px: number;
  py: number;
}
interface Pt {
  s: string;
  ex: number;
  ey: number;
  px: number;
  py: number;
  k: string;
}
interface LiveClick extends Pt {
  l?: string;
  country?: string;
  device?: string;
  at?: number;
}
interface Data {
  elements: El[];
  points: Pt[];
  reached: number[];
  total?: number;
}
type Mode = 'dots' | 'heat' | 'off';

(function () {
  const d = document;
  const w = window;
  const script = d.currentScript as HTMLScriptElement | null;
  if (!script) return;
  const token = script.getAttribute('data-token') || '';
  const api = script.getAttribute('data-api') || '';
  const isCopy = script.getAttribute('data-copy') === '1';
  // A copy lives under our address, so it's told which page of the site it is.
  const pagePath = script.getAttribute('data-path') || location.pathname;
  const pageHost = script.getAttribute('data-host') || location.host;
  const framed = w.parent !== w;
  const dataUrl = /\/api\/event$/.test(api)
    ? api.replace(/\/api\/event$/, '/api/view/') + token
    : api.replace(/\/e$/, '/d') + '?t=' + token;

  let data: Data = { elements: [], points: [], reached: [] };
  let mode: Mode = 'dots';
  let lines = true;
  let period = '30d';
  let device = w.innerWidth < 700 ? 'mobile' : '';
  let country = '';
  let focused = '';
  const ripples: Array<{ el: HTMLElement; s: string; ex: number; ey: number; px: number; py: number; at: number }> = [];

  // a sealed layer the page's own styles can't touch
  const host = d.createElement('div');
  host.setAttribute('data-rt-view', '');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;contain:strict';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
:host{all:initial}*{box-sizing:border-box;font:500 11px/1 ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif}
canvas{position:absolute;inset:0;width:100%;height:100%}
.dot{position:absolute;display:grid;place-items:center;border-radius:50%;background:#0a0a0a;color:#fff;font-weight:600;font-variant-numeric:tabular-nums;box-shadow:0 0 0 2px #fff,0 6px 18px rgba(0,0,0,.35);transform:translate(-50%,-50%);transition:box-shadow .2s;will-change:left,top}
.dot.r{background:#ef4444}.dot.d{background:#f59e0b;color:#111}
.dot.on{box-shadow:0 0 0 2px #fff,0 0 0 7px rgba(10,10,10,.28),0 6px 18px rgba(0,0,0,.35)}
.tip{position:absolute;max-width:240px;padding:7px 9px;border-radius:9px;background:#0a0a0a;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.4);transform:translate(-50%,calc(-100% - 16px));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3;display:none}
.tip b{font-weight:700}.tip i{font-style:normal;color:#a3a3a3}
.line{position:absolute;left:0;right:0;height:0;border-top:1.5px dashed rgba(10,10,10,.55);box-shadow:0 1px 0 rgba(255,255,255,.65)}
.line span{position:absolute;right:10px;top:-11px;padding:5px 8px;border-radius:99px;background:#0a0a0a;color:#fff;font-weight:600;box-shadow:0 0 0 1.5px #fff}
.ring{position:absolute;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 2px #0a0a0a,inset 0 0 0 2px #0a0a0a;transform:translate(-50%,-50%) scale(.2);opacity:1;transition:transform 1.1s cubic-bezier(.16,1,.3,1),opacity 1.1s ease-out;width:58px;height:58px}
.ring.r{border-color:#fecaca;box-shadow:0 0 0 2px #ef4444,inset 0 0 0 2px #ef4444}.ring.d{border-color:#fde68a;box-shadow:0 0 0 2px #f59e0b,inset 0 0 0 2px #f59e0b}
.spot{position:absolute;border-radius:12px;box-shadow:0 0 0 9999px rgba(0,0,0,.45),0 0 0 2px #fff,0 0 0 4px #0a0a0a;transition:all .35s cubic-bezier(.2,.8,.2,1)}
.pill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:99px;background:#0a0a0a;color:#fff;box-shadow:0 0 0 1.5px rgba(255,255,255,.3),0 12px 34px rgba(0,0,0,.45);pointer-events:auto;font-size:12.5px;white-space:nowrap}
.pill button{all:unset;cursor:pointer;color:#a3a3a3;font:500 12.5px ui-sans-serif,-apple-system,sans-serif}.pill button:hover{color:#fff}
.pill b{font-weight:700}
.empty{position:fixed;left:50%;top:18px;transform:translateX(-50%);padding:9px 14px;border-radius:99px;background:#0a0a0a;color:#fff;font-size:12.5px}
@media (prefers-reduced-motion:reduce){.ring{transition:opacity .3s}.spot{transition:none}}
</style><canvas></canvas><div class="lines"></div><div class="spots"></div><div class="dots"></div><div class="rings"></div><div class="tip"></div>`;
  const $ = (q: string) => root.querySelector(q) as HTMLElement;
  const canvas = $('canvas') as unknown as HTMLCanvasElement;
  const dotsBox = $('.dots');
  const linesBox = $('.lines');
  const ringsBox = $('.rings');
  const spotsBox = $('.spots');
  const tip = $('.tip');

  // finding things on the page
  const cache = new Map<string, Element | null>();
  function find(sel: string): Element | null {
    if (!sel) return null;
    if (cache.has(sel)) return cache.get(sel)!;
    let el: Element | null = null;
    try {
      el = d.querySelector(sel);
    } catch {}
    cache.set(sel, el);
    return el;
  }
  const rects = new Map<Element, DOMRect>();
  const rectOf = (el: Element): DOMRect => {
    let r = rects.get(el);
    if (!r) rects.set(el, (r = el.getBoundingClientRect()));
    return r;
  };
  const docW = () => Math.max(d.documentElement.scrollWidth, 1);
  const docH = () => Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0, 1);

  /** Where a click belongs right now, in window coordinates. Follows the element if the page moved. */
  function place(p: {
    s: string;
    ex: number;
    ey: number;
    px: number;
    py: number;
  }): { x: number; y: number; el: Element | null } | null {
    const el = find(p.s);
    if (el) {
      const r = rectOf(el);
      if (r.width || r.height) return { x: r.left + (r.width * p.ex) / 1000, y: r.top + (r.height * p.ey) / 1000, el };
    }
    return { x: (docW() * p.px) / 1000 - w.scrollX, y: (docH() * p.py) / 1000 - w.scrollY, el: null };
  }

  // drawing
  const sprite = d.createElement('canvas');
  const spriteR = 44;
  sprite.width = sprite.height = spriteR * 2;
  {
    const g = sprite.getContext('2d')!;
    const grad = g.createRadialGradient(spriteR, spriteR, 0, spriteR, spriteR, spriteR);
    grad.addColorStop(0, 'rgba(239,50,30,1)');
    grad.addColorStop(0.45, 'rgba(249,115,22,.55)');
    grad.addColorStop(1, 'rgba(250,180,40,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, spriteR * 2, spriteR * 2);
  }

  function drawHeat(): void {
    const dpr = Math.min(w.devicePixelRatio || 1, 2);
    const W = w.innerWidth;
    const H = w.innerHeight;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width = W * dpr;
      canvas.height = H * dpr;
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (mode !== 'heat') return;
    // A few clicks must show as clearly as thousands, so each one weighs less the more there are. Overlaps
    // add up to hot.
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = Math.min(0.75, Math.max(0.1, 2.2 / Math.sqrt(data.points.length || 1)));
    for (const p of data.points) {
      const at = place(p);
      if (!at || at.x < -spriteR || at.y < -spriteR || at.x > W + spriteR || at.y > H + spriteR) continue;
      g.drawImage(sprite, at.x - spriteR, at.y - spriteR);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  /** Angry and dead clicks are also clicks, so the click count already includes them. */
  const countOf = (e: El) => e.clicks || e.rage + e.dead;

  let dots: Array<{ node: HTMLElement; e: El; x: number; y: number; r: number; on: boolean }> = [];
  function buildDots(): void {
    dotsBox.textContent = '';
    dots = [];
    if (mode !== 'dots') return;
    const shown = data.elements.slice(0, 40);
    const max = Math.max(...shown.map(countOf), 1);
    for (const e of shown) {
      const n = countOf(e);
      const size = 22 + Math.round(Math.sqrt(n / max) * 22);
      const node = d.createElement('div');
      node.className =
        'dot' + (e.rage > e.clicks * 0.08 && e.rage >= e.dead ? ' r' : e.dead > e.clicks * 0.08 ? ' d' : '');
      node.style.cssText = `width:${size}px;height:${size}px;font-size:${size > 34 ? 12 : 10.5}px`;
      node.textContent = n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
      dotsBox.append(node);
      dots.push({ node, e, x: 0, y: 0, r: size / 2, on: false });
    }
  }

  function positionDots(): void {
    const H = w.innerHeight;
    for (const dot of dots) {
      const { node, e } = dot;
      const at = place(e);
      dot.on = Boolean(at && at.y >= -40 && at.y <= H + 40);
      if (!at || !dot.on) {
        node.style.display = 'none';
        continue;
      }
      dot.x = at.x;
      dot.y = at.y;
      node.style.display = '';
      node.style.left = at.x + 'px';
      node.style.top = at.y + 'px';
      node.classList.toggle('on', focused === e.s);
    }
  }

  /** Dashed lines: how far down people get. */
  function drawLines(): void {
    linesBox.textContent = '';
    if (!lines || !data.reached.length) return;
    const reached = data.reached;
    const H = docH();
    for (const mark of [75, 50, 25]) {
      let tenth = -1;
      for (let i = 0; i < reached.length - 1; i++) {
        if (reached[i]! >= mark && reached[i + 1]! < mark) {
          const span = reached[i]! - reached[i + 1]!;
          tenth = i + (span ? (reached[i]! - mark) / span : 0);
          break;
        }
      }
      if (tenth < 0) continue;
      const y = (H * tenth) / 10 - w.scrollY;
      if (y < 0 || y > w.innerHeight) continue;
      const line = d.createElement('div');
      line.className = 'line';
      line.style.top = y + 'px';
      const tag = d.createElement('span');
      tag.textContent = `${100 - mark}% gone by here`;
      line.append(tag);
      linesBox.append(line);
    }
  }

  function drawRipples(): void {
    const now = Date.now();
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i]!;
      if (now - r.at > 1300) {
        r.el.remove();
        ripples.splice(i, 1);
        continue;
      }
      const at = place(r);
      if (at) {
        r.el.style.left = at.x + 'px';
        r.el.style.top = at.y + 'px';
      }
    }
  }

  let spot: { s: string } | null = null;
  function drawSpot(): void {
    spotsBox.textContent = '';
    if (!spot) return;
    const el = find(spot.s);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const box = d.createElement('div');
    box.className = 'spot';
    box.style.cssText = `left:${r.left - 6}px;top:${r.top - 6}px;width:${r.width + 12}px;height:${r.height + 12}px`;
    spotsBox.append(box);
  }

  let queued = false;
  function redraw(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      rects.clear();
      positionDots();
      drawHeat();
      drawLines();
      drawRipples();
      drawSpot();
    });
  }

  function setData(next: Data): void {
    data = next;
    cache.clear();
    buildDots();
    redraw();
    say({ t: 'h', h: docH(), found: data.elements.filter((e) => find(e.s)).length, of: data.elements.length });
    tellNames();
    if (!framed) pillText();
  }

  /** What each clicked thing says on the page, so the dashboard can name it the way the owner would. */
  function nameOf(el: Element): string {
    if (el.closest('[data-ranktape-mask],[data-rt-mask]')) return '';
    const given = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title');
    const text = (given || (el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
    // A whole section isn't a name.
    if (!text || text.length > 90) return '';
    return text
      .replace(/\S+@\S+\.\S+/g, '[email]')
      .replace(/\d{5,}/g, '#')
      .slice(0, 60);
  }
  function tellNames(): void {
    const names: Record<string, string> = {};
    for (const e of data.elements) {
      if (e.l) continue;
      const el = find(e.s);
      const name = el ? nameOf(el) : '';
      if (name) names[e.s] = name;
    }
    say({ t: 'names', names });
  }

  function ripple(c: LiveClick): void {
    if (c.s && !data.elements.some((e) => e.s === c.s)) cache.delete(c.s);
    const el = d.createElement('div');
    el.className = 'ring' + (c.k === 'r' ? ' r' : c.k === 'd' ? ' d' : '');
    ringsBox.append(el);
    const r = { el, s: c.s, ex: c.ex, ey: c.ey, px: c.px, py: c.py, at: Date.now() };
    ripples.push(r);
    drawRipples();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        el.style.transform = 'translate(-50%,-50%) scale(1.3)';
        el.style.opacity = '0';
      }),
    );
    setTimeout(redraw, 1350);
    // Count it on the element's dot right away.
    const hit = dots.find((x) => x.e.s === c.s);
    if (hit) {
      if (c.k === 'r') hit.e.rage++;
      else if (c.k === 'd') hit.e.dead++;
      else hit.e.clicks++;
      const n = countOf(hit.e);
      hit.node.textContent = n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
    } else if (c.s && find(c.s)) {
      data.elements.push({
        s: c.s,
        l: c.l || '',
        i: 0,
        clicks: c.k === 'r' || c.k === 'd' ? 0 : 1,
        people: 1,
        rage: c.k === 'r' ? 1 : 0,
        dead: c.k === 'd' ? 1 : 0,
        ex: c.ex,
        ey: c.ey,
        px: c.px,
        py: c.py,
      });
      buildDots();
      redraw();
    }
  }

  // hover: what is this?
  function showTip(e: El, x: number, y: number): void {
    tip.textContent = '';
    const b = d.createElement('b');
    const el = find(e.s);
    b.textContent = e.l || (el && nameOf(el)) || 'This spot';
    const i = d.createElement('i');
    const parts = [`${e.clicks} clicks`];
    if (e.rage) parts.push(`${e.rage} angry`);
    if (e.dead) parts.push(`${e.dead} nothing happened`);
    i.textContent = '  ' + parts.join(' · ');
    tip.append(b, i);
    tip.style.display = 'block';
    tip.style.left = Math.max(120, Math.min(w.innerWidth - 120, x)) + 'px';
    tip.style.top = Math.max(50, y) + 'px';
  }

  let lastMove: MouseEvent | null = null;
  function hoverNow(): void {
    const ev = lastMove;
    lastMove = null;
    if (!ev) return;
    const near = dots.find(
      (n) => n.on && Math.abs(ev.clientX - n.x) <= n.r + 6 && Math.abs(ev.clientY - n.y) <= n.r + 6,
    );
    if (near) {
      showTip(near.e, near.x, near.y - near.r);
      if (focused !== near.e.s) {
        focused = near.e.s;
        say({ t: 'hover', s: near.e.s });
      }
    } else if (tip.style.display !== 'none') {
      tip.style.display = 'none';
      focused = '';
      say({ t: 'hover', s: '' });
    }
  }
  d.addEventListener(
    'mousemove',
    (ev) => {
      if (!lastMove) requestAnimationFrame(hoverNow);
      lastMove = ev;
    },
    { passive: true },
  );

  // looking around changes nothing
  const sameSite = (a: HTMLAnchorElement) => {
    try {
      return new URL(a.href).host === pageHost;
    } catch {
      return false;
    }
  };
  /** Your own click here isn't a visitor's: it shows you it landed, and the page stays as it is. */
  let told = false;
  function ownClick(ev: MouseEvent): void {
    const el = d.createElement('div');
    el.className = 'ring';
    el.style.left = ev.clientX + 'px';
    el.style.top = ev.clientY + 'px';
    ringsBox.append(el);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        el.style.transform = 'translate(-50%,-50%) scale(1.3)';
        el.style.opacity = '0';
      }),
    );
    setTimeout(() => el.remove(), 1200);
    if (told) return;
    told = true;
    const note = d.createElement('div');
    note.className = 'empty';
    note.textContent = "Your own clicks aren't counted. Visitors' clicks appear here.";
    root.append(note);
    setTimeout(() => note.remove(), 3500);
  }
  function stop(ev: Event): void {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
  d.addEventListener(
    'click',
    (ev) => {
      stop(ev);
      const t = ev.target as Element | null;
      const a = t && t.closest ? (t.closest('a[href]') as HTMLAnchorElement | null) : null;
      if (!a || !sameSite(a)) ownClick(ev as MouseEvent);
      if (!a || !sameSite(a) || isCopy) {
        if (a && isCopy && sameSite(a)) say({ t: 'go', path: new URL(a.href).pathname });
        return;
      }
      const next = new URL(a.href);
      if (next.pathname === location.pathname) return;
      next.hash = 'rt-view=' + token;
      location.href = next.toString();
    },
    true,
  );
  d.addEventListener('submit', stop, true);

  // talking to the dashboard
  function say(m: Record<string, unknown>): void {
    if (framed) w.parent.postMessage({ rt: 'view', ...m }, '*');
  }

  w.addEventListener('message', (ev) => {
    if (ev.source !== w.parent || !framed) return;
    const m = ev.data as {
      rt?: string;
      t?: string;
      data?: Data;
      mode?: Mode;
      lines?: boolean;
      click?: LiveClick;
      s?: string;
      scroll?: boolean;
    };
    if (!m || m.rt !== 'view') return;
    if (m.t === 'data' && m.data) setData(m.data);
    else if (m.t === 'mode') {
      mode = m.mode || 'dots';
      if (m.lines !== undefined) lines = m.lines;
      buildDots();
      redraw();
    } else if (m.t === 'live' && m.click) ripple(m.click);
    else if (m.t === 'focus') {
      focused = m.s || '';
      spot = m.s ? { s: m.s } : null;
      const el = m.s ? find(m.s) : null;
      if (el && m.scroll) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      redraw();
    }
  });

  // on its own in a tab: fetch for itself
  let pill: HTMLElement | null = null;
  function pillText(): void {
    if (!pill) return;
    const n = data.elements.reduce((a, e) => a + countOf(e), 0);
    const b = pill.querySelector('b');
    if (b) b.textContent = n.toLocaleString('en-US') + ' clicks';
  }

  async function fetchData(since = 0): Promise<void> {
    const q = new URLSearchParams({ path: pagePath, period });
    if (device) q.set('device', device);
    if (country) q.set('country', country);
    if (since) q.set('since', String(since));
    try {
      const res = await fetch(dataUrl + (dataUrl.includes('?') ? '&' : '?') + q, { credentials: 'omit' });
      if (!res.ok) return;
      const json = (await res.json()) as Partial<Data> & { live?: LiveClick[] };
      if (!since) setData({ elements: json.elements ?? [], points: json.points ?? [], reached: json.reached ?? [] });
      for (const c of json.live ?? []) ripple(c);
    } catch {}
  }

  function standalone(): void {
    pill = d.createElement('div');
    pill.className = 'pill';
    const name = d.createElement('span');
    name.textContent = 'RankTape';
    const count = d.createElement('b');
    const heat = d.createElement('button');
    heat.textContent = 'Heat';
    heat.onclick = () => {
      mode = mode === 'dots' ? 'heat' : 'dots';
      heat.textContent = mode === 'dots' ? 'Heat' : 'Dots';
      buildDots();
      redraw();
    };
    const close = d.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => {
      history.replaceState(null, '', location.pathname + location.search);
      location.reload();
    };
    pill.append(name, count, heat, close);
    root.append(pill);
    void fetchData();
    let last = Date.now();
    setInterval(() => {
      const since = last;
      last = Date.now();
      void fetchData(since);
    }, 4000);
  }

  // a copy runs in a sealed box, where a site's own script can fail
  /**
   * Many sites hide sections until their script fades them in. If that script can't run here, the page looks
   * blank where it isn't. Anything still invisible and part of the page's flow gets shown. Stacked things
   * (menus, slides) stay as they are.
   */
  function showStuck(): void {
    if (!isCopy || !d.body) return;
    const all = d.body.querySelectorAll('*');
    for (let i = 0; i < all.length && i < 6000; i++) {
      const el = all[i] as HTMLElement;
      const cs = getComputedStyle(el);
      if (
        cs.opacity !== '0' ||
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.position === 'absolute' ||
        cs.position === 'fixed'
      )
        continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      el.style.setProperty('opacity', '1', 'important');
      el.style.setProperty('transform', 'none', 'important');
      el.style.setProperty('transition', 'none', 'important');
    }
    cache.clear();
    redraw();
  }

  // start
  const start = () => {
    d.documentElement.appendChild(host);
    // The "people online" badge would sit on top of the owner's view.
    const quiet = d.createElement('style');
    quiet.textContent = '[data-rt-live]{display:none!important}';
    d.head.appendChild(quiet);
    w.addEventListener('scroll', redraw, { passive: true, capture: true });
    w.addEventListener('resize', () => {
      cache.clear();
      redraw();
    });
    if ('ResizeObserver' in w && d.body) new ResizeObserver(redraw).observe(d.body);
    if (framed)
      say({ t: 'ready', path: pagePath, title: d.title, width: w.innerWidth, h: docH(), copy: isCopy, host: pageHost });
    else standalone();
  };
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', start);
  else start();
  // Images load late and move things: draw again once the page has settled.
  w.addEventListener('load', () => {
    cache.clear();
    redraw();
    say({ t: 'h', h: docH() });
    tellNames();
    setTimeout(showStuck, 1200);
    setTimeout(showStuck, 4000);
  });
})();
