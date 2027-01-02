/**
 * Sealed recordings: a replay of one visit, locked in the visitor's own browser before any of it leaves.
 *
 * rt.js loads this only when the owner turned recordings on, only for the share of visits they chose, and
 * only once the page is idle, so it never slows the first paint. What people type is never recorded: every
 * field shows as ***. Words typed into an editor, and any element marked data-ranktape-mask, show as *** too;
 * one marked data-ranktape-block is a grey box.
 *
 * A page load is one "part". In a part of the app the owner chose not to record
 * (packages/shared/src/areas.ts) it pauses, and coming back starts a new part with a fresh picture.
 */
import { record } from '@rrweb/record';
import { areaFor } from '@ranktape/shared/src/areas';
import { boxLabel, lockBox, pack } from '@ranktape/shared/src/seal';

type Ev = { type: number; timestamp: number };

(function () {
  const w = window as unknown as Window & { __rtRec?: boolean };
  const me = document.currentScript as HTMLScriptElement | null;
  if (!me || w.__rtRec) return;
  const key = me.getAttribute('data-key') || '';
  const api = me.getAttribute('data-api') || '';
  const site = me.getAttribute('data-site') || '';
  const vid = me.getAttribute('data-vid') || '';
  if (!/^[\w-]{87}$/.test(key) || !/^https?:\/\//.test(api) || !site) return;
  w.__rtRec = true;

  // The parts of the app the owner chose not to record (packages/shared/src/areas.ts): paused there.
  let areas: Array<{ where: string; ok: boolean }> = [];
  try {
    const list = JSON.parse(me.getAttribute('data-areas') || '[]') as unknown;
    if (Array.isArray(list))
      areas = list
        .filter((a): a is [string, number] => Array.isArray(a) && typeof a[0] === 'string')
        .map(([where, ok]) => ({ where, ok: ok === 1 }));
  } catch {}
  const allowed = (): boolean => areaFor(areas, location.hostname, location.pathname)?.ok ?? true;
  const here = (): string => (location.origin + location.pathname).slice(0, 800);

  const FULL_SNAPSHOT = 2;
  const META = 4;
  const MAX_BYTES = 5e6;
  const MAX_MS = 30 * 60e3;
  const began = Date.now();
  const newPart = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(
      '',
    );
  let part = newPart();
  let events: Ev[] = [];
  /**
   * the page the waiting events were recorded on: a piece is labelled where it happened, not where it was
   * sent from
   */
  let at = here();
  let n = 0;
  let sent = 0;
  let over = false;
  let line: Promise<void> = Promise.resolve();
  /**
   * Boxes the server didn't take because the visit isn't counted yet. So these wait here and go again, in
   * order, once a later one is taken. Whoever never touches the page is never counted, and they never go.
   */
  let early: Array<() => Promise<Response>> = [];
  /** recording now (rrweb hands back its stop only after the first picture, so this is set before) */
  let on = false;
  let stop: (() => void) | undefined;

  function halt(): void {
    on = false;
    try {
      stop?.();
    } catch {}
    stop = undefined;
  }

  function end(): void {
    over = true;
    events = [];
    early = [];
    halt();
  }

  /** Lock what's waiting and send it. Boxes go one at a time, in order. */
  function flush(): void {
    if (over || !events.length) return;
    // The visitor pressed "Stop counting my visits": the recording ends here, nothing more is sent.
    try {
      if (localStorage.getItem('rt_ignore') === 'true') return end();
    } catch {}
    const batch = events;
    const p = part;
    const u = at;
    const i = n++;
    events = [];
    line = line
      .then(async () => {
        if (over) return;
        const box = await lockBox(key, await pack(batch), boxLabel(site, p, i));
        sent += box.length;
        if (sent > MAX_BYTES) return end();
        const url = `${api}?s=${encodeURIComponent(site)}&part=${p}&n=${i}${vid ? `&vid=${vid}` : ''}&u=${encodeURIComponent(u)}`;
        // text/plain: the browser sends it without asking first (no preflight), the server reads the bytes.
        const send = () =>
          fetch(url, {
            method: 'POST',
            body: box as unknown as BodyInit,
            keepalive: box.length < 60_000,
            credentials: 'omit',
            headers: { 'Content-Type': 'text/plain' },
          });
        const r = await send();
        // 409: the visit isn't known yet. Anything else that isn't OK is a "no".
        if (r.status === 409) early.push(send);
        else if (!r.ok) end();
        else for (const again of early.splice(0)) await again();
      })
      .catch(() => {});
  }

  /** Into a part the owner chose not to record: stop, and send only what happened before. */
  function pause(): void {
    if (!on) return;
    halt();
    // A page that draws itself before its address changes shows for a moment first: that moment is left out
    // too.
    const cut = Date.now() - 1000;
    events = events.filter((e) => e.timestamp < cut);
    // Nothing sent yet and no first picture left: this piece can't be watched, so it isn't sent.
    if (n === 0 && !events.some((e) => e.type === FULL_SNAPSHOT)) events = [];
    flush();
  }

  /** Back where recording is allowed: a new piece, starting with a fresh picture of the page. */
  function resume(): void {
    if (over || on || !allowed() || Date.now() - began > MAX_MS) return;
    if (n > 0 || events.length) {
      flush();
      part = newPart();
      n = 0;
    }
    at = here();
    start();
  }

  function start(): void {
    on = true;
    try {
      stop =
        record<Ev>({
          emit(e) {
            if (over || !on) return;
            if (!allowed()) return pause();
            at = here();
            // The recorder writes down the page's whole address. What stands after "?" can be an email or a
            // password.
            if (e.type === META) (e as Ev & { data: { href: string } }).data.href = at;
            events.push(e);
            // The first picture of the page goes at once, so even a short visit can be watched.
            if (e.type === FULL_SNAPSHOT) setTimeout(flush, 0);
            else if (events.length >= 400) flush();
          },
          maskAllInputs: true,
          // Words typed into an editor (contenteditable) are typing too, so they're hidden like fields.
          maskTextSelector:
            me!.getAttribute('data-text') === 'hide'
              ? '*'
              : '[data-ranktape-mask],[data-rt-mask],[contenteditable]:not([contenteditable="false"])',
          blockSelector: '[data-ranktape-block],[data-rt-block]',
          slimDOMOptions: 'all',
          recordCanvas: false,
          collectFonts: false,
          inlineImages: false,
          recordCrossOriginIframes: false,
          // A fresh picture every 5 minutes: a lost piece only breaks the replay until the next one.
          checkoutEveryNms: 5 * 60e3,
        }) ?? (() => {});
    } catch {
      end();
    }
  }

  const look = () => (allowed() ? resume() : pause());
  const timer = setInterval(() => {
    if (over) return clearInterval(timer);
    look();
    flush();
  }, 5000);
  // Moving between pages of an app: checked often, so a part that isn't recorded stops at once.
  const watch = setInterval(() => (over ? clearInterval(watch) : look()), 700);
  w.addEventListener('popstate', look);
  setTimeout(() => {
    halt();
    flush();
    void line.then(() => (over = true));
  }, MAX_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  w.addEventListener('pagehide', flush);

  if (allowed()) start();
})();
