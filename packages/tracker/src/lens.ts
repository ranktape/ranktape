/**
 * The Owner Lens: the owner's own live page, with what visitors did on it drawn on top.
 *
 * Loaded by rt.js only when the address has a lens link that hasn't ended (#rt-lens=<token>, made by "Open
 * on your site" in Watch). Normal visitors never download this file. It takes the token out of the address
 * bar at once, so a copied address carries nothing. The page keeps working; same-site links carry the lens to
 * the next page while it lasts. Everything that comes in is drawn as plain text, never as code.
 *
 * What it shows, for this page and the chosen dates: how far people read (the green edge on the right), where
 * they click (the dots), where people leave (the marks on the edge), which Google searches and AI answers
 * brought people here, and the sales that started here.
 */
import {
  LENS_PERIODS,
  clickWords,
  count,
  lensDataUrl,
  lensEnd,
  leaveMarks,
  leftWords,
  money,
  people,
  reachAt,
  reachWords,
  readLensHash,
  thingName,
  type LensPeriod,
} from './lens-shape';

interface Clicked {
  s: string;
  l: string;
  clicks: number;
  rage: number;
  dead: number;
  ex: number;
  ey: number;
  px: number;
  py: number;
}
interface Data {
  path: string;
  device: 'desktop' | 'mobile';
  currency: string;
  views: number;
  exits: number;
  reached: number[];
  left: number[];
  clicks: Clicked[];
  came: Array<{ kind: 'search' | 'ai'; name: string; people: number }>;
  searches: {
    from: string;
    to: string;
    rows: Array<{ query: string; clicks: number; impressions: number }>;
    aiClicks: number;
  } | null;
  sales: { people: number; buyers: number; revenue: number };
}

(function () {
  const d = document;
  const w = window;
  const script = d.currentScript as HTMLScriptElement | null;
  if (!script || w.top !== w) return;
  const token = script.getAttribute('data-token') || '';
  const url = lensDataUrl(script.getAttribute('data-api') || '', token);
  const end = lensEnd(token);
  if (!url || end <= Date.now()) return;
  let period: LensPeriod = readLensHash(location.hash)?.period ?? '30d';
  // The address bar no longer holds the token: copying it shares the page, not the lens. The page's own #
  // stays.
  try {
    const rest = location.hash
      .slice(1)
      .split('&')
      .filter((x) => x && !/^rt-(lens|p)=/.test(x))
      .join('&');
    history.replaceState(history.state, '', location.pathname + location.search + (rest ? '#' + rest : ''));
  } catch {}
  // The visit isn't counted while the lens is on (rt.js stopped), so the page's own calls to rt() just do
  // nothing.
  const own = w as unknown as { rt?: unknown };
  if (!own.rt) {
    const nothing = () => undefined;
    own.rt = Object.assign(nothing, {
      track: nothing,
      identify: nothing,
      reset: nothing,
      ref: () => '',
      visitorId: () => null,
    });
  }
  const device = w.innerWidth < 700 ? 'mobile' : 'desktop';
  const narrow = () => w.innerWidth < 640;
  const reduced = !!w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // a sealed layer the page's own styles can't reach, and which can't move the page
  const host = d.createElement('div');
  host.setAttribute('data-rt-lens', '');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;contain:strict';
  const root = host.attachShadow({ mode: 'closed' });
  const css = `
:host{all:initial}
*{box-sizing:border-box;margin:0;padding:0}
.lens{--ink:#0b0d0c;--ink2:#2f3331;--muted:#565b58;--sheet:#fff;--line:rgba(10,20,14,.07);--green:18,160,92;--track:rgba(10,20,14,.06);
  --shadow:0 0 0 1px rgba(10,20,14,.05),0 2px 6px rgba(10,20,14,.05),0 24px 56px -16px rgba(10,20,14,.24);--ease:cubic-bezier(.22,.8,.24,1);
  position:fixed;inset:0;font:500 16px/1.4 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);
  -webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;letter-spacing:-.005em}
@media (prefers-color-scheme:dark){.lens{--ink:#f3f3f3;--ink2:#cfcfcf;--muted:#ababab;--sheet:#202020;--line:rgba(255,255,255,.08);--green:62,229,143;--track:rgba(255,255,255,.1);
  --shadow:0 0 0 1px rgba(255,255,255,.06),0 24px 56px -16px rgba(0,0,0,.7)}}
.rail{position:fixed;top:10px;bottom:10px;right:4px;width:8px;border-radius:4px;background:var(--track);overflow:hidden}
.fill{position:absolute;inset:0;border-radius:4px;clip-path:inset(0 0 100% 0);transition:clip-path 900ms var(--ease)}
.on .fill{clip-path:inset(0 0 0 0)}
.mark{position:fixed;right:4px;height:3px;border-radius:2px;background:var(--ink);opacity:.75;transform:translateY(-50%)}
.tag{position:fixed;right:44px;display:flex;align-items:center;gap:8px;padding:6px 11px;border-radius:99px;background:var(--sheet);color:var(--ink);font-size:15px;box-shadow:var(--shadow);transform:translateY(-50%);white-space:nowrap;transition:opacity 200ms var(--ease)}
.tag i{width:8px;height:8px;border-radius:50%;background:rgb(var(--green));flex:none}
.tag.leave i{background:var(--ink)}
.dot{position:fixed;display:grid;place-items:center;border-radius:50%;background:var(--ink);color:var(--sheet);font-size:15px;font-weight:600;
  box-shadow:0 0 0 2px var(--sheet),0 6px 16px -4px rgba(0,0,0,.35);transform:translate(-50%,-50%);pointer-events:auto;cursor:default;opacity:0;transition:opacity 200ms var(--ease)}
.on .dot{opacity:1}
.dot.r{box-shadow:0 0 0 2px var(--sheet),0 0 0 4px #d4352b,0 6px 16px -4px rgba(0,0,0,.35)}
.dot.d{box-shadow:0 0 0 2px var(--sheet),0 0 0 4px #b86e00,0 6px 16px -4px rgba(0,0,0,.35)}
.tip{position:fixed;max-width:min(320px,calc(100vw - 24px));padding:8px 12px;border-radius:12px;background:var(--sheet);color:var(--ink);font-size:15px;box-shadow:var(--shadow);transform:translate(-50%,calc(-100% - 14px));display:none;line-height:1.35}
.tip b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tip span{color:var(--muted)}
.card{position:fixed;left:16px;bottom:76px;width:340px;max-height:calc(100vh - 110px);overflow:auto;padding:18px 18px 16px;border-radius:16px;background:var(--sheet);box-shadow:var(--shadow);pointer-events:auto;
  opacity:0;transform:translateY(8px);transition:opacity 320ms var(--ease),transform 320ms var(--ease);scrollbar-width:thin}
.on .card{opacity:1;transform:none}
.card[hidden]{display:none}
.head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;color:var(--muted);font-size:15px}
.head b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink);font-weight:600}
.big{margin-top:12px;font-size:16px;color:var(--ink2)}.big b{display:block;font-size:30px;line-height:1.1;font-weight:600;color:var(--ink);letter-spacing:-.02em}
h4{margin:18px 0 6px;font-size:15px;font-weight:500;color:var(--muted)}
ul{list-style:none}
li{display:flex;align-items:baseline;gap:10px;padding:6px 0;border-top:1px solid var(--line);font-size:16px}
li span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
li b{font-weight:600}li em{font-style:normal;color:var(--muted);font-size:15px}
.none{margin-top:12px;color:var(--muted)}
.pill{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;padding:5px;border-radius:99px;background:var(--sheet);color:var(--ink);box-shadow:var(--shadow);pointer-events:auto;white-space:nowrap;font-size:15px}
.name{display:flex;align-items:center;gap:8px;padding:0 10px 0 9px;font-weight:600}.name i{width:8px;height:8px;border-radius:50%;background:rgb(var(--green))}
.say{padding:0 10px;color:var(--muted);max-width:min(420px,calc(100vw - 120px));overflow:hidden;text-overflow:ellipsis}
button,select{font:inherit;color:inherit;background:none;border:0;border-radius:99px;height:36px;padding:0 13px;cursor:pointer}
label{position:relative;display:flex;align-items:center}
select{appearance:none;-webkit-appearance:none;padding-right:30px}
label svg{position:absolute;right:11px;pointer-events:none;color:var(--muted)}
button:hover,select:hover{background:var(--track)}
button:focus-visible,select:focus-visible{outline:2px solid rgb(var(--green));outline-offset:1px}
.close{background:var(--ink);color:var(--sheet)}.close:hover{background:var(--ink2)}
@media (max-width:640px){.card{left:8px;right:8px;width:auto;bottom:68px;max-height:55vh}.tag{font-size:15px}}
@media (prefers-reduced-motion:reduce){.fill,.dot,.card,.tag{transition:none}}
`;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const tag = d.createElement('style');
    tag.textContent = css;
    root.append(tag);
  }

  function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const n = d.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  const lens = make('div', 'lens');
  const rail = make('div', 'rail');
  const fill = make('i', 'fill');
  rail.append(fill);
  const marksBox = make('div');
  const dotsBox = make('div');
  const reachTag = make('div', 'tag');
  const leaveTag = make('div', 'tag leave');
  const tip = make('div', 'tip');
  const card = make('section', 'card');
  card.setAttribute('aria-label', 'What visitors did on this page');
  const pill = make('div', 'pill');
  lens.append(rail, marksBox, dotsBox, reachTag, leaveTag, card, tip, pill);
  root.append(lens);

  // finding things on the page
  const found = new Map<string, Element | null>();
  function find(sel: string): Element | null {
    if (!sel) return null;
    const had = found.get(sel);
    if (had && had.isConnected) return had;
    if (had === null && found.has(sel)) return null;
    let el: Element | null = null;
    try {
      el = d.querySelector(sel);
    } catch {}
    found.set(sel, el);
    return el;
  }
  const docH = () => Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0, 1);
  const docW = () => Math.max(d.documentElement.scrollWidth, 1);
  /**
   * Where a click belongs right now, in window coordinates: on its element if it's still there, else where it
   * was.
   */
  function place(e: Clicked): { x: number; y: number } {
    const el = find(e.s);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) return { x: r.left + (r.width * e.ex) / 1000, y: r.top + (r.height * e.ey) / 1000 };
    }
    return { x: (docW() * e.px) / 1000 - w.scrollX, y: (docH() * e.py) / 1000 - w.scrollY };
  }

  // drawing
  let data: Data | null = null;
  let dots: Array<{ node: HTMLElement; e: Clicked; r: number }> = [];
  let marks: Array<{ node: HTMLElement; t: number }> = [];
  let mostLeft = -1;

  /**
   * Where on the screen a tenth of the page where people left is: the middle of that tenth, the very bottom
   * for 100%.
   */
  const leaveY = (t: number) => docH() * (t >= 10 ? 1 : (t + 0.5) / 10) - w.scrollY;

  /** The green edge: at each height of the page, as strong as the share of people who got that far. */
  function drawRail(): void {
    if (!data || !data.reached.length || !data.views) {
      rail.style.display = 'none';
      return;
    }
    rail.style.display = '';
    const H = docH();
    // The edge runs from 10px below the top of the window to 10px above its bottom (.rail).
    const top = 10;
    const tall = Math.max(1, w.innerHeight - 20);
    const stops = data.reached.map((pct, i) => {
      const y = ((H * i) / (data!.reached.length - 1) - w.scrollY - top) / tall;
      return `rgba(var(--green),${(0.12 + 0.88 * (pct / 100)).toFixed(3)}) ${(y * 100).toFixed(2)}%`;
    });
    fill.style.background = `linear-gradient(to bottom,${stops.join(',')})`;
  }

  function buildMarks(): void {
    marksBox.textContent = '';
    marks = [];
    mostLeft = -1;
    if (!data || !data.exits) return;
    const m = leaveMarks(data.left);
    mostLeft = m.most;
    for (const x of m.marks) {
      const node = make('i', 'mark');
      node.style.width = `${Math.round(12 + 20 * x.share)}px`;
      marksBox.append(node);
      marks.push({ node, t: x.t });
    }
  }

  function placeMarks(): void {
    const vh = w.innerHeight;
    for (const m of marks) {
      const y = leaveY(m.t);
      m.node.style.display = y < 12 || y > vh - 12 ? 'none' : '';
      m.node.style.top = `${y}px`;
    }
  }

  /**
   * Two short sentences beside the edge: how many get as far as this, and, near it, where most who leave
   * stop.
   */
  function drawTags(): void {
    if (!data || !data.views || !data.reached.length) {
      reachTag.style.display = leaveTag.style.display = 'none';
      return;
    }
    const vh = w.innerHeight;
    const at = Math.round(vh * 0.62);
    const pct = reachAt(data.reached, (w.scrollY + at) / docH());
    reachTag.textContent = '';
    reachTag.append(make('i'), reachWords(pct, data.views));
    reachTag.style.display = '';
    reachTag.style.top = `${at}px`;
    const n = mostLeft >= 0 ? (data.left[mostLeft] ?? 0) : 0;
    const y = leaveY(mostLeft);
    if (n > 0 && y > 40 && y < vh - 90) {
      leaveTag.textContent = '';
      leaveTag.append(make('i'), `Most who leave stop here · ${count(n)}`);
      leaveTag.style.display = '';
      leaveTag.style.top = `${y}px`;
      // Two sentences on one line can't be read: the one about this spot wins.
      reachTag.style.opacity = Math.abs(y - at) < 44 ? '0' : '1';
    } else {
      leaveTag.style.display = 'none';
      reachTag.style.opacity = '1';
    }
  }

  function buildDots(): void {
    dotsBox.textContent = '';
    dots = [];
    if (!data) return;
    const shown = data.clicks.slice(0, 24);
    const max = Math.max(1, ...shown.map((e) => e.clicks));
    for (const e of shown) {
      const size = 30 + Math.round(Math.sqrt(e.clicks / max) * 16);
      const node = make(
        'div',
        'dot' + (e.rage > e.clicks * 0.1 && e.rage >= e.dead ? ' r' : e.dead > e.clicks * 0.1 ? ' d' : ''),
        count(e.clicks),
      );
      node.style.width = node.style.height = `${size}px`;
      node.setAttribute('role', 'img');
      node.setAttribute('aria-label', `${thingName(e.l, e.s)}: ${clickWords(e)}`);
      node.addEventListener('pointerenter', () => showTip(e, node));
      node.addEventListener('pointerleave', () => (tip.style.display = 'none'));
      node.addEventListener('click', () => showTip(e, node));
      dotsBox.append(node);
      dots.push({ node, e, r: size / 2 });
    }
  }

  /**
   * Where a count sits: just off its element's top-right corner, like a badge, so the words it counts stay
   * readable. Where it was clicked when the element is gone.
   */
  function badge(e: Clicked, r: number): { x: number; y: number } {
    const el = find(e.s);
    if (el) {
      const b = el.getBoundingClientRect();
      if (b.width || b.height) return { x: Math.min(w.innerWidth - r - 4, b.right + r * 0.25), y: b.top - r * 0.25 };
    }
    return place(e);
  }

  function placeDots(): void {
    const vh = w.innerHeight;
    // Most clicked first, so the biggest count keeps its place and a smaller one beside it steps aside, never
    // on top.
    const taken: Array<{ x: number; y: number; r: number }> = [];
    for (const dot of dots) {
      let at = badge(dot.e, dot.r);
      for (let tries = 0; tries < 6; tries++) {
        const hit = taken.find((o) => Math.hypot(o.x - at.x, o.y - at.y) < o.r + dot.r + 3);
        if (!hit) break;
        at = { x: hit.x - (hit.r + dot.r + 4), y: at.y };
      }
      const on = at.y >= -dot.r && at.y <= vh + dot.r;
      dot.node.style.display = on ? '' : 'none';
      if (!on) continue;
      taken.push({ ...at, r: dot.r });
      dot.node.style.left = `${at.x}px`;
      dot.node.style.top = `${at.y}px`;
    }
  }

  function showTip(e: Clicked, node: HTMLElement): void {
    tip.textContent = '';
    tip.append(make('b', '', thingName(e.l, e.s)), make('span', '', clickWords(e)));
    const r = node.getBoundingClientRect();
    tip.style.display = 'block';
    tip.style.left = `${Math.max(170, Math.min(w.innerWidth - 170, r.left + r.width / 2))}px`;
    tip.style.top = `${Math.max(70, r.top)}px`;
  }

  /** The card: what happened on this page, where people came from, and the money that started here. Few words. */
  function buildCard(): void {
    card.textContent = '';
    if (!data) {
      card.append(make('p', 'none', 'Loading…'));
      return;
    }
    const head = make('div', 'head');
    const screen = data.device === 'mobile' ? 'Phones' : 'Computers';
    head.append(
      make('b', '', data.path === '/' ? 'Home page' : data.path),
      make('span', '', `${screen} · ${LENS_PERIODS.find(([k]) => k === period)?.[1] ?? ''}`),
    );
    card.append(head);
    if (!data.views && !data.came.length && !data.sales.buyers) {
      card.append(make('p', 'none', 'No visits to this page in these dates.'));
      return;
    }
    if (data.views) {
      const words = leftWords(data.views, data.exits);
      const big = make('p', 'big');
      big.append(make('b', '', words.big), words.rest);
      card.append(big);
    }
    const list = (title: string, rows: Array<[string, string, string]>) => {
      if (!rows.length) return;
      card.append(make('h4', '', title));
      const ul = make('ul');
      for (const [label, n, unit] of rows) {
        const li = make('li');
        li.append(make('span', '', label), make('b', '', n), make('em', '', unit));
        ul.append(li);
      }
      card.append(ul);
    };
    const engines = data.came.filter((c) => c.kind === 'search');
    const engineRow = (c: { name: string; people: number }): [string, string, string] => [
      c.name || 'Other',
      count(c.people),
      c.people === 1 ? 'person' : 'people',
    ];
    if (data.searches) {
      // Google says what people typed; other search engines don't share it, so they are a list of their own.
      list(
        'Google searches that brought people',
        data.searches.rows
          .filter((x) => x.clicks > 0)
          .slice(0, 5)
          .map((r) => [`“${r.query}”`, count(r.clicks), r.clicks === 1 ? 'click' : 'clicks']),
      );
      list(
        'Other search engines',
        engines
          .filter((x) => x.name !== 'Google')
          .slice(0, 4)
          .map(engineRow),
      );
    } else {
      list('Search engines that sent people', engines.slice(0, 6).map(engineRow));
    }
    const aiRows: Array<[string, string, string]> = data.came
      .filter((c) => c.kind === 'ai')
      .map((c) => [c.name || 'Another AI', count(c.people), c.people === 1 ? 'person' : 'people']);
    if (data.searches?.aiClicks)
      aiRows.push([
        "Google's AI answers",
        count(data.searches.aiClicks),
        data.searches.aiClicks === 1 ? 'click' : 'clicks',
      ]);
    list('AI answers that sent people', aiRows.slice(0, 6));
    if (data.sales.buyers > 0 || data.sales.revenue > 0) {
      card.append(make('h4', '', 'Sales that started here'));
      const ul = make('ul');
      const li = make('li');
      li.append(
        make('span', '', `${people(data.sales.buyers)} bought`),
        make('b', '', money(data.sales.revenue, data.currency)),
      );
      ul.append(li);
      card.append(ul);
    }
  }

  // the pill: what this is, the dates, and the way out
  const name = make('span', 'name');
  name.append(make('i'), 'Lens');
  const choose = make('select');
  choose.setAttribute('aria-label', 'Dates');
  const dates = make('label');
  const chevron = d.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevron.setAttribute('width', '12');
  chevron.setAttribute('height', '12');
  chevron.setAttribute('viewBox', '0 0 12 12');
  chevron.setAttribute('aria-hidden', 'true');
  const stroke = d.createElementNS('http://www.w3.org/2000/svg', 'path');
  stroke.setAttribute('d', 'M3 4.5 6 7.5 9 4.5');
  stroke.setAttribute('fill', 'none');
  stroke.setAttribute('stroke', 'currentColor');
  stroke.setAttribute('stroke-width', '1.6');
  stroke.setAttribute('stroke-linecap', 'round');
  stroke.setAttribute('stroke-linejoin', 'round');
  chevron.append(stroke);
  dates.append(choose, chevron);
  for (const [k, label] of LENS_PERIODS) {
    const o = make('option', '', label);
    o.value = k;
    choose.append(o);
  }
  choose.value = period;
  const say = make('span', 'say');
  const more = make('button', '', 'Hide');
  more.type = 'button';
  const close = make('button', 'close', 'Close');
  close.type = 'button';
  pill.append(name, dates, say, more, close);
  card.hidden = narrow();
  const moreWords = () => (more.textContent = card.hidden ? 'Details' : 'Hide');
  moreWords();
  more.addEventListener('click', () => {
    card.hidden = !card.hidden;
    moreWords();
  });
  choose.addEventListener('change', () => {
    period = (choose.value as LensPeriod) || '30d';
    void load();
  });

  let queued = false;
  function redraw(): void {
    if (queued || closed) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      drawRail();
      placeMarks();
      drawTags();
      placeDots();
    });
  }

  // reading
  let shown = false;
  let closed = false;
  let asking = 0;
  const status = (text: string) => {
    say.textContent = text;
    say.style.display = text ? '' : 'none';
  };
  status('');

  async function load(tries = 0): Promise<void> {
    const mine = ++asking;
    const q = new URLSearchParams({ path: location.pathname, period, device });
    if (shown) status('Loading…');
    let res: Response | null = null;
    try {
      res = await fetch(`${url}${url.includes('?') ? '&' : '?'}${q}`, {
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      res = null;
    }
    if (mine !== asking || closed) return;
    if (res && res.ok) {
      const next = (await res.json().catch(() => null)) as Data | null;
      if (mine !== asking || closed || !next || !Array.isArray(next.clicks)) return;
      data = next;
      found.clear();
      status('');
      if (!shown) start();
      buildMarks();
      buildDots();
      buildCard();
      redraw();
      return;
    }
    const ended = !!res && (res.status === 401 || res.status === 403);
    if (!shown) {
      if (!ended && tries < 3) setTimeout(() => void load(tries + 1), 1000 * 2 ** tries);
      else if (ended)
        console.info('RankTape lens: this link has ended. Open it again from Watch in your RankTape dashboard.');
      return;
    }
    if (ended) status('This lens has ended. Open it again from RankTape.');
    else if (tries < 3) {
      status("Can't reach RankTape. Trying again…");
      setTimeout(() => void load(tries + 1), 1000 * 2 ** tries);
    } else status("Can't reach RankTape right now.");
  }

  function start(): void {
    shown = true;
    d.documentElement.appendChild(host);
    w.addEventListener('scroll', redraw, { passive: true, capture: true });
    w.addEventListener('resize', onResize, { passive: true });
    if ('ResizeObserver' in w && d.body) new ResizeObserver(redraw).observe(d.body);
    // The edge fills from the top down, the way people read: the one moving thing, once.
    requestAnimationFrame(() => requestAnimationFrame(() => lens.classList.add('on')));
    if (reduced) lens.classList.add('on');
  }
  function onResize(): void {
    found.clear();
    redraw();
  }

  // moving around the site keeps the lens, while it lasts
  d.addEventListener(
    'click',
    (ev) => {
      if (closed || Date.now() >= end) return;
      const me = ev as MouseEvent;
      const t = ev.target as Element | null;
      const a = t && t.closest ? (t.closest('a[href]') as HTMLAnchorElement | null) : null;
      if (!a || me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey || a.hasAttribute('download'))
        return;
      if (a.target && a.target !== '_self') return;
      let next: URL;
      try {
        next = new URL(a.href);
      } catch {
        return;
      }
      if (next.host !== location.host || next.pathname === location.pathname) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      location.assign(`${next.pathname}${next.search}#rt-lens=${token}&rt-p=${period}`);
    },
    true,
  );
  // A site that changes pages without loading (most apps made with AI): the lens follows to the new page.
  let lastPath = location.pathname;
  const moved = () => {
    if (closed || location.pathname === lastPath) return;
    lastPath = location.pathname;
    data = null;
    buildMarks();
    buildDots();
    buildCard();
    redraw();
    void load();
  };
  const push = history.pushState;
  history.pushState = function (this: History, ...args: Parameters<History['pushState']>) {
    push.apply(this, args);
    moved();
  };
  w.addEventListener('popstate', moved);
  const settle = setInterval(() => {
    // Lazy pictures and late sections move things, and apps draw parts late: look for them again.
    if (!shown || closed) return;
    found.clear();
    redraw();
  }, 1500);

  close.addEventListener('click', () => {
    closed = true;
    clearInterval(settle);
    host.remove();
  });

  void load();
})();
