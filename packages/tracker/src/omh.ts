import type { ClickHit, Engagement, Signal, SignalKind, TrackPayload } from '@ranktape/shared';
import { CONTINUED, FOUND_EVENTS, formKind, leavingFor, type FormLook } from '@ranktape/shared/src/found';
import {
  cleanTraits,
  cleanUserId,
  emailKey,
  looksLikeEmail,
  rolesOfTraits,
  userKey,
} from '@ranktape/shared/src/identity';
import { hideTyped } from '@ranktape/shared/src/typed';
import { DRIVEN, HAND, onHand, RULER, signs } from './posing';

type Props = Record<string, string | number | boolean>;
interface EventOptions {
  props?: Props;
  revenue?: { amount: number; currency: string };
}
type OmhFn = ((name: string, opts?: EventOptions) => void) & {
  q?: unknown[][];
  visitorId?: () => string | null;
  identify?: (id: string, traits?: Props) => void;
  ref?: () => string;
  reset?: () => void;
  track?: (name: string, opts?: EventOptions) => void;
};

(function () {
  const w = window as unknown as Window & { omh?: OmhFn; ranktape?: OmhFn };
  const d = document;
  const loc = location;
  const script =
    (d.currentScript as HTMLScriptElement | null) ||
    d.querySelector<HTMLScriptElement>(
      'script[src*="/tape.js"],script[src*="/js/omh.js"],script[src*="/js/omh-"][integrity],script[data-api][data-site]',
    );
  if (!script) return;

  const own = /[#&]omh-(view|lens)=([\w.-]{20,200})/.exec(loc.hash);
  if (own && (own[1] === 'view' || parseInt(own[2]!.split('.')[2]!, 36) * 1e3 > Date.now())) {
    const tag = d.createElement('script');
    tag.src = new URL(script.src).href
      .replace(/\/(tape|js\/omh(-[0-9a-f]+)?)\.js.*$/, `/js/${own[1]}.js`)
      .replace(/\/s\.js.*$/, `/${own[1]![0]}.js`);
    tag.setAttribute('data-api', script.getAttribute('data-api') || new URL(script.src).origin + '/api/event');
    tag.setAttribute('data-token', own[2]!);
    d.head.appendChild(tag);
    return;
  }

  const stopped = (): boolean => {
    try {
      return localStorage.getItem('omh_ignore') === 'true';
    } catch {
      return false;
    }
  };
  if (stopped()) return;
  let sign = signs();

  const site = script.getAttribute('data-site') || loc.hostname.replace(/^www\./, '');
  const api = script.getAttribute('data-api') || new URL(script.src).origin + '/api/event';
  const behaviorOn = script.getAttribute('data-behavior') !== 'false';

  let vid: string | null = null;
  if (
    script.getAttribute('data-attribution') === 'true' &&
    !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  ) {
    try {
      vid = localStorage.getItem('omh_vid');
      if (!vid) {
        vid = rid(20);
        localStorage.setItem('omh_vid', vid);
      }
    } catch {
      vid = null;
    }
  }

  function rid(n: number): string {
    const a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    let s = '';
    for (let i = 0; i < n; i++) s += a[bytes[i]! % a.length];
    return s;
  }

  const DAY = 864e5;
  let shown = !(d as Document & { prerendering?: boolean }).prerendering;
  const held: Array<Omit<TrackPayload, 's'>> = [];
  const mine = 'omh_q' + rid(6);
  const load = rid(10);
  let numbered = 0;
  let waiting: TrackPayload[] = [];
  const later: TrackPayload[] = [];
  let closing = false;
  function keep(): void {
    try {
      if (waiting.length) localStorage.setItem(mine, JSON.stringify(waiting.slice(-100)));
      else localStorage.removeItem(mine);
    } catch {}
  }
  function settle(b: TrackPayload): void {
    waiting = waiting.filter((x) => x !== b);
    keep();
  }
  function beacon(json: string): boolean {
    return !!navigator.sendBeacon && navigator.sendBeacon(api, json);
  }
  function post(b: TrackPayload, n: number): void {
    const json = JSON.stringify(n ? { ...b, rt: n } : b);
    if (!waiting.includes(b)) {
      waiting.push(b);
      keep();
    }
    fetch(api, { method: 'POST', body: json, keepalive: json.length < 6e4, headers: { 'Content-Type': 'text/plain' } })
      .then((r) => {
        if (!r.ok && r.status !== 400 && r.status !== 413) throw 0;
        settle(b);
        const next = later.shift();
        if (next) post(next, 1);
      })
      .catch(() => {
        if (Date.now() - (b.at || 0) > DAY) settle(b);
        else if (n < 12 && !closing) setTimeout(() => post(b, n + 1), Math.min(3e4, 1e3 * 2 ** n));
        else later.push(b);
      });
  }

  function send(p: Omit<TrackPayload, 's'>): void {
    if (stopped()) return;
    p.u = hideTyped(p.u);
    if (p.r) p.r = hideTyped(p.r);
    if (!shown) {
      if (p.t !== 'ping' && held.length < 30) held.push(p);
      return;
    }
    if (sign === DRIVEN && p.t !== 'pageview') return;
    const body: TrackPayload = { s: site, ...p } as TrackPayload;
    if (vid) body.vid = vid;
    if (sign) body.h = sign;
    if (p.t === 'ping') {
      const json = JSON.stringify(body);
      if (!beacon(json))
        fetch(api, { method: 'POST', body: json, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(
          () => {},
        );
      return;
    }
    body.i = rid(12);
    body.at = Date.now();
    body.ld = load;
    body.lq = ++numbered;
    if (closing) {
      if (!beacon(JSON.stringify(body))) {
        waiting.push(body);
        keep();
      }
      return;
    }
    post(body, 0);
    if (p.t === 'pageview') opened = body;
  }
  let opened: TrackPayload | null = null;
  let hand = false;
  if (sign !== DRIVEN)
    onHand((is) => {
      hand = is;
      if (!sign && is) return;
      sign |= is ? HAND : RULER;
      if (opened) post({ ...opened, h: sign }, 0);
    });

  function resend(): void {
    try {
      for (let j = localStorage.length - 1; j >= 0; j--) {
        const k = localStorage.key(j);
        if (!k || k.indexOf('omh_q') || k === mine) continue;
        const list = JSON.parse(localStorage.getItem(k) || '[]') as TrackPayload[];
        localStorage.removeItem(k);
        for (const b of list) if (b && b.i && Date.now() - (b.at || 0) < DAY) later.push(b);
      }
      waiting.push(...later);
      keep();
    } catch {}
  }

  let pid = '';
  let lastPath: string | null = null;
  let lastUrl = '';
  let visibleSince = d.visibilityState === 'visible' ? Date.now() : 0;
  let activeMs = 0;
  const IDLE_MS = 2 * 60_000;
  const AWAY_MS = 30 * 60_000;
  let lastActive = Date.now();
  const lookedUntil = (now: number) => Math.max(0, Math.min(now, lastActive + IDLE_MS) - visibleSince);
  let maxScroll = 0;
  let wasHidden = false;
  const c = { rc: 0, dc: 0, hz: 0, ta: 0, cp: 0, er: 0, ex: 0 };
  let signals: Signal[] = [];
  const vitals: { lcp?: number; cls: number; inp?: number } = { cls: 0 };

  function resetPage(): void {
    activeMs = 0;
    wasHidden = false;
    visibleSince = d.visibilityState === 'visible' ? Date.now() : 0;
    maxScroll = 0;
    c.rc = c.dc = c.hz = c.ta = c.cp = c.er = c.ex = 0;
    signals = [];
    clicksThisPage = 0;
    measureScroll();
  }

  function addSignal(k: SignalKind, s: string, l?: string, v?: number): void {
    if (signals.length < 30) signals.push({ k, s, l, v });
  }

  function flush(x: 0 | 1 | 2 = 0): void {
    if (!pid) return;
    sendClicks();
    if (visibleSince) {
      const now = Date.now();
      activeMs += lookedUntil(now);
      visibleSince = d.visibilityState === 'visible' ? now : 0;
    }
    const e: Engagement = {
      ms: Math.min(activeMs, 30 * 60 * 1000),
      sc: maxScroll,
      ...c,
      lcp: vitals.lcp,
      cls: Math.round(vitals.cls * 1000) / 1000,
      inp: vitals.inp,
      sig: signals.length ? signals : undefined,
    };
    const hasData = e.ms > 0 || signals.length > 0 || c.ta > 0;
    if (x) e.x = x;
    if (hand) e.hn = 1;
    if (hasData || x === 2) send({ t: 'engagement', u: lastUrl, pid, e });
    activeMs = 0;
    c.rc = c.dc = c.hz = c.ta = c.cp = c.er = 0;
    signals = [];
  }

  function buildPrint(): string | undefined {
    const files: string[] = [];
    d.querySelectorAll('script[src],link[rel=stylesheet][href]').forEach((el) => {
      const url = (el as HTMLScriptElement).src || (el as HTMLLinkElement).href;
      try {
        const u = new URL(url);
        if (u.host === loc.host) files.push(u.pathname + u.search);
      } catch {}
    });
    if (!files.length) return undefined;
    let h = 5381;
    for (const ch of files.sort().join('|')) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
    return (h >>> 0).toString(36);
  }

  function pointedAt(): string | undefined {
    try {
      const name = (performance.getEntriesByType('navigation')[0] as PerformanceEntry | undefined)?.name || '';
      const m = /:~:(?:[^#]*&)?text=([^&#]+)/.exec(name);
      if (!m) return undefined;
      const words = m[1]!
        .split(',')
        .filter((part) => !/^-|-$/.test(part))
        .map((part) => decodeURIComponent(part))
        .join(' ... ');
      return words.slice(0, 120) || undefined;
    } catch {
      return undefined;
    }
  }

  function reopened(): 1 | undefined {
    try {
      const type = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
      return type === 'reload' || type === 'back_forward' || (d as Document & { wasDiscarded?: boolean }).wasDiscarded
        ? 1
        : undefined;
    } catch {
      return undefined;
    }
  }

  function hidden(): 1 | undefined {
    try {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      return !d.referrer && nav?.serverTiming?.some((s) => s.name === 'rt-sent') ? 1 : undefined;
    } catch {
      return undefined;
    }
  }

  function answered(): number | undefined {
    try {
      const st = (
        performance.getEntriesByType('navigation')[0] as
          | (PerformanceNavigationTiming & { responseStatus?: number })
          | undefined
      )?.responseStatus;
      return st && st >= 400 ? st : undefined;
    } catch {
      return undefined;
    }
  }

  function posthogId(): string | undefined {
    const read = (raw: string | null, cookie?: boolean): string | undefined => {
      try {
        const o = raw ? (JSON.parse(cookie ? decodeURIComponent(raw) : raw) as Record<string, unknown>) : null;
        const id = o && (o.$device_id || o.distinct_id);
        return typeof id === 'string' && /^[A-Za-z0-9_.:@+-]{1,80}$/.test(id) ? id : undefined;
      } catch {
        return undefined;
      }
    };
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const id = k && /^ph_.+_posthog$/.test(k) ? read(localStorage.getItem(k)) : undefined;
        if (id) return id;
      }
      for (const c of d.cookie.split('; ')) {
        const eq = c.indexOf('=');
        const id = eq > 0 && /^ph_.+_posthog$/.test(c.slice(0, eq)) ? read(c.slice(eq + 1), true) : undefined;
        if (id) return id;
      }
    } catch {}
    return undefined;
  }

  function pageview(again = false): void {
    const path = loc.pathname + loc.search;
    if (path === lastPath && !again) return;
    const first = lastPath === null;
    if (!first) formWent();
    if (!first) flush();
    const ref = lastUrl || d.referrer;
    lastPath = path;
    lastUrl = loc.href;
    pid = rid(12);
    resetPage();
    send({
      t: 'pageview',
      u: loc.href,
      r: ref || undefined,
      w: screen.width,
      pid,
      ti: d.title.slice(0, 120) || undefined,
      ia: 'TelegramWebview' in w || 'TelegramWebviewProxy' in w ? 'telegram' : undefined,
      lg: (navigator.language || '').slice(0, 2).toLowerCase() || undefined,
      fp: buildPrint(),
      tx: first ? pointedAt() : undefined,
      nt: first ? reopened() : undefined,
      hl: first ? hidden() : undefined,
      st: first ? answered() : undefined,
      ph: posthogId(),
    });
    if (/[?&]omh_c=/.test(loc.search)) {
      try {
        const u = new URL(loc.href);
        u.searchParams.delete('omh_c');
        history.replaceState(history.state, '', u.toString());
        lastPath = loc.pathname + loc.search;
        lastUrl = loc.href;
      } catch {}
    }
  }

  const markActive = () => {
    const now = Date.now();
    const back = pid !== '' && now - lastActive > AWAY_MS && d.visibilityState === 'visible';
    if (visibleSince && now - lastActive > IDLE_MS) {
      activeMs += lookedUntil(now);
      visibleSince = now;
    }
    lastActive = now;
    if (back) pageview(true);
  };
  for (const ev of ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove'])
    w.addEventListener(ev, markActive, { passive: true, capture: true });
  setInterval(() => {
    if (pid && d.visibilityState === 'visible' && Date.now() - lastActive < 5 * 60_000)
      send({ t: 'ping', u: loc.href, pid });
  }, 30_000);

  const queued = [...new Set([w.omh, w.ranktape])].flatMap((f) => (f && f.q) || []);
  const omh: OmhFn = function (name: string, opts?: EventOptions) {
    if (!name) return;
    const p: Omit<TrackPayload, 's'> = { t: 'event', n: String(name).slice(0, 120), u: loc.href, pid };
    if (opts && opts.props) p.p = opts.props;
    if (opts && opts.revenue && isFinite(opts.revenue.amount)) {
      p.rv = { a: Number(opts.revenue.amount), c: String(opts.revenue.currency || 'USD').toUpperCase() };
    }
    send(p);
  };
  omh.track = (name: string, opts?: EventOptions) => omh(name, opts);
  omh.visitorId = () => vid;
  omh.identify = (id: string, traits?: Props) => {
    const uid = cleanUserId(id);
    if (uid) void identify(uid, cleanTraits(traits));
  };
  type Sealer = { src: string; key: string };
  type SealFn = (key: string, uk: string, plain: string) => Promise<string>;
  let haveSealer: (k: Sealer | null) => void = () => {};
  const sealer = new Promise<Sealer | null>((done) => (haveSealer = done));
  let sealing: Promise<SealFn | null> | null = null;
  function sealScript(src: string): Promise<SealFn | null> {
    const ready = () => (w as unknown as { __omhSeal?: SealFn }).__omhSeal ?? null;
    return (sealing ??= new Promise((done) => {
      if (ready()) return done(ready());
      const tag = d.createElement('script');
      tag.src = src;
      tag.async = true;
      tag.onload = () => done(ready());
      tag.onerror = () => done(null);
      d.head.appendChild(tag);
    }));
  }
  async function identify(uid: string, traits: Record<string, string>): Promise<void> {
    if (!w.crypto || !crypto.subtle) return send({ t: 'identify', u: loc.href, pid, uid, p: traits });
    const uk = await userKey(uid);
    const who = {
      t: 'identify' as const,
      u: loc.href,
      pid,
      uk,
      ro: rolesOfTraits(traits),
      ...(looksLikeEmail(traits.email) ? { eh: await emailKey(traits.email) } : {}),
    };
    send(who);
    const k = await sealer;
    if (!k) return;
    const memo = 'omh_id' + (await userKey(k.key + '|' + uid + '|' + JSON.stringify(traits))).slice(0, 16);
    try {
      if (sessionStorage.getItem('omh_id') === memo) return;
    } catch {}
    const seal = await sealScript(k.src);
    if (!seal) return;
    send({ ...who, bx: await seal(k.key, uk, JSON.stringify({ id: uid, traits })) });
    try {
      sessionStorage.setItem('omh_id', memo);
    } catch {}
  }
  omh.ref = () => (vid ? 'v_' + vid : 'p_' + pid);
  omh.reset = () => {
    if (!vid) return;
    vid = rid(20);
    try {
      localStorage.setItem('omh_vid', vid);
    } catch {}
  };
  w.omh = w.ranktape = omh;

  const push = history.pushState;
  history.pushState = function (this: History, ...args: Parameters<History['pushState']>) {
    push.apply(this, args);
    pageview();
  };
  w.addEventListener('popstate', () => pageview());

  d.addEventListener('visibilitychange', () => {
    if (d.visibilityState === 'hidden') {
      wasHidden = true;
      flush(1);
    } else {
      markActive();
      if (pid) send({ t: 'ping', u: loc.href, pid });
      visibleSince = Date.now();
      if (wasHidden) {
        c.ta++;
        wasHidden = false;
      }
    }
  });
  let hiddenAt = 0;
  w.addEventListener('pagehide', () => {
    hiddenAt = Date.now();
    if (sentForm) {
      try {
        sessionStorage.setItem('omh_f', JSON.stringify(sentForm));
      } catch {}
    }
    closing = true;
    for (const b of waiting) beacon(JSON.stringify({ ...b, rt: Math.max(1, b.rt || 0) }));
    flush(2);
  });
  w.addEventListener('pageshow', (ev) => {
    if (!(ev as PageTransitionEvent).persisted) return;
    closing = false;
    if (Date.now() - hiddenAt > 30 * 60_000) {
      lastPath = null;
      pageview();
    } else if (pid) {
      send({ t: 'ping', u: loc.href, pid });
    }
  });

  const UNSTABLE = /^(css|sc|jsx|svelte|emotion|chakra|mui|tw)-|^_|__[a-z0-9]{5,}$|[:[\]/@!.]|\d{3,}/i;

  function selector(el: Element | null): string {
    const parts: string[] = [];
    let node: Element | null = el;
    for (let i = 0; node && node.nodeType === 1 && i < 5 && node !== d.documentElement && node !== d.body; i++) {
      const tag = node.tagName.toLowerCase();
      const named = node.getAttribute('data-testid') || node.getAttribute('data-omh-id');
      if (named && named.length < 40) {
        parts.unshift(`${tag}[${node.getAttribute('data-testid') ? 'data-testid' : 'data-omh-id'}="${named}"]`);
        break;
      }
      if (node.id && node.id.length < 40 && !UNSTABLE.test(node.id)) {
        parts.unshift(tag + '#' + node.id);
        break;
      }
      let part = tag;
      const cls = (typeof node.className === 'string' ? node.className : '')
        .split(/\s+/)
        .filter((x) => x && x.length < 25 && !UNSTABLE.test(x))
        .slice(0, 2);
      if (cls.length) part += '.' + cls.join('.');
      const parent: Element | null = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ').slice(0, 200);
  }

  const marked = (name: string) => `[data-ranktape-${name}],[data-omh-${name}]`;

  function label(el: Element): string {
    if (el.closest(marked('mask'))) return '';
    const alt = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title');
    const named =
      alt || (el.closest(CTA) || /^(summary|label)$/i.test(el.tagName) ? (el as HTMLElement).innerText : '') || '';
    return named
      .replace(/\s+/g, ' ')
      .replace(/\S+@\S+\.\S+/g, '[email]')
      .replace(/\d{5,}/g, '#')
      .trim()
      .slice(0, 50);
  }

  const INTERACTIVE =
    'a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[onclick],[tabindex],' +
    marked('cta');
  const CTA = 'a[href],button,[role=button],input[type=submit],input[type=button],' + marked('cta');

  d.addEventListener(
    'click',
    (ev) => {
      const t = ev.target as Element | null;
      if (!t || !t.closest) return;
      const tagged = t.closest(marked('event'));
      if (tagged) {
        const props: Props = {};
        for (const a of Array.from(tagged.attributes)) {
          const prop = /^data-(?:ranktape|omh)-prop-(.+)/.exec(a.name);
          if (prop) props[prop[1]!] = a.value;
        }
        omh(tagged.getAttribute('data-ranktape-event') || tagged.getAttribute('data-omh-event') || 'Click', { props });
      }
      const link = t.closest('a[href]') as HTMLAnchorElement | null;
      if (link) {
        tagPaymentLink(link);
        leaving(link.href);
      }
      if (link && link.host && link.host !== loc.host && /^https?:/.test(link.protocol)) {
        omh('Outbound Link: Click', { props: { url: link.href.split('?')[0]!.slice(0, 200) } });
      }
      const me = ev as MouseEvent;
      const sameTab = !link?.target || link.target === '_self';
      const otherPage = link && link.href.split('#')[0] !== loc.href.split('#')[0];
      if (
        link &&
        sameTab &&
        otherPage &&
        !link.hasAttribute('download') &&
        !me.metaKey &&
        !me.ctrlKey &&
        !me.shiftKey &&
        me.button === 0
      ) {
        flush();
      }
    },
    true,
  );

  const tagLinks = script.getAttribute('data-payment-links') !== 'false';
  function withRef(href: string): string {
    if (!tagLinks || !pid) return href;
    try {
      const u = new URL(href);
      const at =
        u.hostname === 'buy.stripe.com'
          ? 'client_reference_id'
          : u.hostname === 'buy.polar.sh'
            ? 'reference_id'
            : /^(test\.)?checkout\.dodopayments\.com$/.test(u.hostname) && /^\/buy\//.test(u.pathname)
              ? 'metadata_ranktape_ref'
              : '';
      if (at && !u.searchParams.has(at)) u.searchParams.set(at, omh.ref!());
      else if (/\.lemonsqueezy\.com$/.test(u.hostname) && /\/(checkout\/)?buy\//.test(u.pathname))
        u.searchParams.set('checkout[custom][omh_ref]', omh.ref!());
      else return href;
      return u.toString();
    } catch {
      return href;
    }
  }
  function tagPaymentLink(a: HTMLAnchorElement): void {
    const to = withRef(a.href);
    if (to !== a.href) a.href = to;
  }
  d.addEventListener(
    'pointerdown',
    (ev) => {
      const t = ev.target as Element | null;
      const a = t && t.closest ? (t.closest('a[href]') as HTMLAnchorElement | null) : null;
      if (a) tagPaymentLink(a);
    },
    { passive: true, capture: true },
  );

  let left = '';
  let leftAt = 0;
  function leaving(to: unknown): void {
    if (!pid) return;
    let url: string;
    try {
      url = new URL(String(to), loc.href).href;
    } catch {
      return;
    }
    if (new URL(url).origin !== loc.origin) formWent();
    const l = leavingFor(url);
    if (!l || (url === left && Date.now() - leftAt < 3000)) return;
    left = url;
    leftAt = Date.now();
    if (l.kind === 'pay') {
      if (tagLinks)
        send({
          t: 'event',
          n: FOUND_EVENTS.checkout,
          u: loc.href,
          pid,
          p: l.id ? { with: l.who } : { with: l.who, how: 'link' },
          ck: l.id,
        });
    } else if (behaviorOn) omh(CONTINUED + l.who);
  }
  const navigation = (w as Window & { navigation?: EventTarget }).navigation;
  if (navigation && navigation.addEventListener)
    navigation.addEventListener('navigate', (ev) =>
      leaving((ev as Event & { destination?: { url?: string } }).destination?.url),
    );
  const openTab = w.open;
  if (openTab)
    w.open = function (...a: Parameters<Window['open']>) {
      if (a[0]) {
        a[0] = withRef(String(a[0]));
        leaving(a[0]);
      }
      return openTab.apply(w, a);
    };

  type SentForm = { k: Exclude<keyof typeof FOUND_EVENTS, 'checkout'>; p: string; at: number };
  let sentForm: SentForm | null = null;
  function formLook(f: HTMLFormElement, by?: Element | null): FormLook {
    const has = (q: string) => f.querySelectorAll(q).length;
    const button = by || f.querySelector('[type=submit],button:not([type=button])');
    return {
      passwords: has('input[type=password]'),
      fresh: has('[autocomplete=new-password]') > 0,
      email: has('input[type=email],input[autocomplete=email],input[name*=email i]') > 0,
      message: has('textarea,input[type=tel]') > 0,
      other:
        has('[autocomplete^=cc-],[autocomplete=one-time-code],input[type=search]') > 0 || f.matches('[role=search]'),
      button: button
        ? (
            (button as HTMLElement).innerText ||
            button.getAttribute('value') ||
            button.getAttribute('aria-label') ||
            ''
          ).slice(0, 80)
        : '',
      where: loc.pathname + ' ' + (f.getAttribute('action') || '') + ' ' + (f.getAttribute('id') || ''),
    };
  }
  const shownForm = (f: HTMLFormElement) => f.isConnected && f.getClientRects().length > 0;
  function formWent(s = sentForm): void {
    sentForm = null;
    if (s) send({ t: 'event', n: FOUND_EVENTS[s.k], u: loc.origin + s.p, pid });
  }
  if (behaviorOn)
    d.addEventListener(
      'submit',
      (ev) => {
        const f = ev.target as HTMLFormElement | null;
        if (!f || !f.querySelectorAll || f.closest(marked('ignore'))) return;
        const k = formKind(formLook(f, (ev as SubmitEvent).submitter));
        if (!k) return;
        const mine: SentForm = (sentForm = { k, p: loc.pathname, at: Date.now() });
        const look = (tries: number) => {
          setTimeout(() => {
            if (sentForm !== mine) return;
            if (!shownForm(f) || f.querySelector('input[type=email]:placeholder-shown')) formWent();
            else if (tries) look(tries - 1);
            else sentForm = null;
          }, 700);
        };
        look(14);
      },
      true,
    );
  function formFromLastPage(): void {
    try {
      const s = JSON.parse(sessionStorage.getItem('omh_f') || 'null') as SentForm | null;
      sessionStorage.removeItem('omh_f');
      if (!s || !FOUND_EVENTS[s.k] || Date.now() - s.at > 6e4) return;
      if (s.p === loc.pathname && Array.from(d.forms).some((f) => shownForm(f) && formKind(formLook(f)) === s.k))
        return;
      formWent(s);
    } catch {}
  }

  if ((w as Window & { Shopify?: unknown }).Shopify && tagLinks) {
    const noteCart = () => {
      if (!pid) return;
      fetch('/cart.js')
        .then((r) => r.json())
        .then((cart: { item_count?: number; attributes?: Record<string, string> }) => {
          const ref = omh.ref!();
          if (cart.item_count && cart.attributes?.omh_ref !== ref) {
            return fetch('/cart/update.js', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ attributes: { omh_ref: ref } }),
              keepalive: true,
            });
          }
          return undefined;
        })
        .catch(() => {});
    };
    if (/(^|; )cart=/.test(d.cookie) || /^\/cart\b/.test(loc.pathname)) setTimeout(noteCart, 500);
    d.addEventListener(
      'click',
      (ev) => {
        const t = ev.target as Element | null;
        if (
          t &&
          t.closest &&
          t.closest('form[action*="/cart/add"],[name=add],[name=checkout],a[href*="/checkout"],a[href="/cart"]')
        )
          setTimeout(noteCart, 800);
      },
      { passive: true, capture: true },
    );
  }

  let clickQueue: ClickHit[] = [];
  let clicksThisPage = 0;
  let clickTimer: ReturnType<typeof setTimeout> | 0 = 0;

  function sendClicks(): void {
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = 0;
    if (!clickQueue.length || !pid) return;
    send({ t: 'clicks', u: lastUrl || loc.href, pid, c: clickQueue });
    clickQueue = [];
  }

  function noteClick(ev: MouseEvent, t: Element, k?: 'r' | 'd'): void {
    if (clicksThisPage >= 200 || t.closest(marked('ignore'))) return;
    clicksThisPage++;
    const el = (t.closest(CTA) || t) as Element;
    const r = el.getBoundingClientRect();
    const root = d.documentElement;
    const per = (v: number, of: number) => (of > 0 ? Math.max(0, Math.min(1000, Math.round((v / of) * 1000))) : 0);
    const hit: ClickHit = {
      s: selector(el),
      ex: per(ev.clientX - r.left, r.width),
      ey: per(ev.clientY - r.top, r.height),
      px: per(ev.clientX + w.scrollX, root.scrollWidth),
      py: per(ev.clientY + w.scrollY, root.scrollHeight),
    };
    const name = label(el);
    if (name) hit.l = name;
    if (k) hit.k = k;
    if (el.matches(CTA)) hit.i = 1;
    clickQueue.push(hit);
    if (clickQueue.length >= 12) sendClicks();
    else if (!clickTimer) clickTimer = setTimeout(sendClicks, 400);
  }

  function measureScroll(): void {
    const h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0);
    const seen = (w.scrollY || d.documentElement.scrollTop) + w.innerHeight;
    const pct = h > 0 ? Math.min(100, Math.round((seen / h) * 100)) : 100;
    if (pct > maxScroll) maxScroll = pct;
  }

  if (behaviorOn) {
    let ticking = false;
    w.addEventListener(
      'scroll',
      () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
          measureScroll();
          ticking = false;
        });
      },
      { passive: true },
    );

    let burst: Array<{ t: number; x: number; y: number }> = [];
    let rageCounted = false;
    let answered = 0;
    let burstWatch: ReturnType<typeof setTimeout> | undefined;
    const rmo = 'MutationObserver' in w ? new MutationObserver(() => (answered = Date.now())) : null;
    let mutated = 0;
    const mo = 'MutationObserver' in w ? new MutationObserver(() => (mutated = Date.now())) : null;
    let hoverEl: Element | null = null;
    let hoverStart = 0;
    let hoverClicked = false;
    let hoverTabs = 0;
    let hoverTop = 0;
    let scrolled = 0;
    w.addEventListener('scroll', () => (scrolled = Date.now()), { passive: true, capture: true });
    const decides = (el: Element): boolean => {
      if (el.matches(marked('cta') + ',input')) return true;
      if (el.matches('[aria-expanded],[aria-haspopup],[aria-pressed],[role=tab]')) return false;
      const text = (el.textContent || '').trim();
      if (!el.matches('a')) return !!text;
      const r = el.getBoundingClientRect();
      if (r.width * r.height > (w.innerWidth * w.innerHeight) / 4) return false;
      return (
        /btn|button|cta/i.test(String(el.getAttribute('class'))) ||
        /buy|get |start|try|sign.?up|subscri|pric|plan|checkout|cart|order|book|join|download|upgrade|regist|demo|pay|trial/i.test(
          text + ' ' + el.getAttribute('href'),
        )
      );
    };

    d.addEventListener(
      'click',
      (ev) => {
        const t = ev.target as Element | null;
        if (!t || !t.closest) return;
        const now = Date.now();
        if (hoverEl && hoverEl.contains(t)) hoverClicked = true;

        burst = burst.filter(
          (b) => now - b.t < 800 && Math.abs(b.x - ev.clientX) < 30 && Math.abs(b.y - ev.clientY) < 30,
        );
        burst.push({ t: now, x: ev.clientX, y: ev.clientY });
        noteClick(ev as MouseEvent, t);
        if (burst.length === 1 && rmo) {
          rmo.observe(d.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
          clearTimeout(burstWatch);
          burstWatch = setTimeout(() => rmo.disconnect(), 1000);
        }
        const calm =
          answered >= burst[0]!.t ||
          !!t.closest('textarea,select,[contenteditable],input:not([type=submit]):not([type=button])') ||
          (!t.closest(INTERACTIVE) && !!w.getSelection && String(w.getSelection()).trim() !== '');
        if (burst.length >= 3 && !rageCounted && !calm) {
          rageCounted = true;
          c.rc++;
          addSignal('rage', selector(t), label(t));
          noteClick(ev as MouseEvent, t, 'r');
        }
        if (burst.length === 1) rageCounted = false;

        const interactive = t.closest(INTERACTIVE);
        const looksClickable =
          !interactive && (/^(img|svg|path)$/i.test(t.tagName) || getComputedStyle(t).cursor === 'pointer');
        if (looksClickable && mo) {
          const at = now;
          const href = loc.href;
          mo.observe(d.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
          setTimeout(() => {
            mo.disconnect();
            if (mutated < at && loc.href === href && d.visibilityState === 'visible') {
              c.dc++;
              addSignal('dead', selector(t), label(t));
              noteClick(ev as MouseEvent, t, 'd');
            }
          }, 1000);
        }
      },
      true,
    );

    d.addEventListener(
      'mouseover',
      (ev) => {
        const t = ev.target as Element | null;
        const cta = t && t.closest ? t.closest(CTA) : null;
        if (cta && cta !== hoverEl) {
          hoverEl = Date.now() - scrolled > 300 && decides(cta) ? cta : null;
          hoverStart = Date.now();
          hoverClicked = false;
          hoverTabs = c.ta;
          hoverTop = cta.getBoundingClientRect().top;
        }
      },
      { passive: true },
    );
    d.addEventListener(
      'mouseout',
      (ev) => {
        if (!ev.relatedTarget && ev.clientY <= 0 && !c.ex) {
          c.ex = 1;
          addSignal('exit', 'document');
        }
        if (!hoverEl) return;
        const to = ev.relatedTarget as Node | null;
        if (to && hoverEl.contains(to)) return;
        const dur = Date.now() - hoverStart;
        if (
          dur >= 1500 &&
          dur < 15000 &&
          !hoverClicked &&
          c.ta === hoverTabs &&
          scrolled < hoverStart &&
          Math.abs(hoverEl.getBoundingClientRect().top - hoverTop) < 20
        ) {
          c.hz++;
          addSignal('hesitate', selector(hoverEl), label(hoverEl), dur);
        }
        hoverEl = null;
      },
      { passive: true },
    );

    d.addEventListener('copy', () => {
      const sel = w.getSelection ? String(w.getSelection()) : '';
      const kind = /[$€£₹¥]\s?\d|\d[\d,.]*\s?(usd|inr|eur|rs\.?|\/mo|per month)/i.test(sel)
        ? 'price'
        : /\S+@\S+\.\S+/.test(sel)
          ? 'email'
          : /^[\d\s,.+-]+$/.test(sel.trim())
            ? 'number'
            : 'text';
      c.cp++;
      const anchor = w.getSelection && w.getSelection()!.anchorNode;
      const el = anchor ? (anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement) : null;
      addSignal('copy', el ? selector(el) : 'document', kind);
    });

    const onError = (msg: string) => {
      c.er++;
      addSignal('error', msg.replace(/https?:\/\/\S+/g, '[url]').slice(0, 140));
    };
    w.addEventListener('error', (ev) => {
      if (ev instanceof ErrorEvent) onError(ev.message || 'Script error');
    });
    w.addEventListener('unhandledrejection', (ev) => {
      const r = (ev as PromiseRejectionEvent).reason;
      onError('Unhandled rejection: ' + (r && r.message ? r.message : String(r)));
    });

    try {
      new PerformanceObserver((l) => {
        const last = l.getEntries().pop();
        if (last) vitals.lcp = Math.round(last.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => {
        for (const e of l.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
          if (!e.hadRecentInput) vitals.cls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) {
          if (!vitals.inp || e.duration > vitals.inp) vitals.inp = Math.round(e.duration);
        }
      }).observe({ type: 'event', buffered: true, durationThreshold: 40 } as PerformanceObserverInit);
    } catch {}
  }

  function extras(): void {
    if (w.top !== w || sign === DRIVEN) return haveSealer(null);
    const src = new URL(script!.src);
    const url = /\/s\.js$/.test(src.pathname)
      ? src.href.replace(/\/s\.js.*$/, '/x')
      : src.origin + '/w/site/' + encodeURIComponent(site) + '/extras.json';
    type Extra = { src: string; key: string };
    type Rec = Extra & { api: string; rate: number; text: string; areas?: unknown };
    const use = (x: { earth?: Extra; live?: Extra; rec?: Rec; id?: Extra }) => {
      const id = x.id;
      haveSealer(id && /^https:\/\/|^http:\/\/localhost/.test(id.src) && /^[\w-]{87}$/.test(id.key) ? id : null);
      record(x.rec);
      for (const k of ['earth', 'live'] as const) {
        const e = x[k];
        if (!e || !/^https:\/\/|^http:\/\/localhost/.test(e.src) || d.querySelector('script[src*="/js/' + k + '.js"]'))
          continue;
        const tag = d.createElement('script');
        tag.defer = true;
        tag.src = e.src;
        tag.setAttribute('data-key', e.key);
        d.head.appendChild(tag);
      }
    };
    try {
      const saved = JSON.parse(sessionStorage.getItem('omh_x') || 'null') as {
        at: number;
        x: { earth?: Extra; live?: Extra; rec?: Rec; id?: Extra };
      } | null;
      if (saved && Date.now() - saved.at < 60_000) return use(saved.x);
    } catch {}
    const ask = (left: number): void => {
      fetch(url, { credentials: 'omit' })
        .then((r) => (r.ok ? r.json() : {}))
        .then((x: { earth?: Extra; live?: Extra; rec?: Rec; id?: Extra }) => {
          try {
            sessionStorage.setItem('omh_x', JSON.stringify({ at: Date.now(), x }));
          } catch {}
          use(x);
        })
        .catch(() => {
          if (left) setTimeout(() => ask(left - 1), 4000);
          else haveSealer(null);
        });
    };
    ask(2);
  }

  function record(r?: { src: string; key: string; api: string; rate: number; text: string; areas?: unknown }): void {
    if (
      !r ||
      !/^https:\/\/|^http:\/\/localhost/.test(r.src) ||
      (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
    )
      return;
    if (d.querySelector('script[src*="/js/rec.js"]')) return;
    let pick: string | null = null;
    try {
      pick = sessionStorage.getItem('omh_rec');
      if (pick !== '1' && pick !== '0') sessionStorage.setItem('omh_rec', (pick = Math.random() < r.rate ? '1' : '0'));
    } catch {
      return;
    }
    if (pick !== '1') return;
    const go = () => {
      const tag = d.createElement('script');
      tag.src = r.src;
      tag.setAttribute('data-key', r.key);
      tag.setAttribute('data-api', r.api);
      tag.setAttribute('data-site', site);
      tag.setAttribute('data-text', r.text === 'hide' ? 'hide' : 'show');
      if (vid) tag.setAttribute('data-vid', vid);
      if (Array.isArray(r.areas)) tag.setAttribute('data-areas', JSON.stringify(r.areas));
      d.head.appendChild(tag);
    };
    const idle = (w as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void })
      .requestIdleCallback;
    if (idle) idle(go, { timeout: 4000 });
    else setTimeout(go, 1500);
  }

  const start = (): void => {
    shown = true;
    resend();
    pageview();
    formFromLastPage();
    for (const p of held.splice(0)) send({ ...p, pid: p.pid || pid });
    for (const args of queued) omh(...(args as [string, EventOptions?]));
    if (d.readyState === 'complete') setTimeout(extras, 800);
    else w.addEventListener('load', () => setTimeout(extras, 800), { once: true });
  };
  if (!shown) d.addEventListener('prerenderingchange', start, { once: true });
  else start();
})();
