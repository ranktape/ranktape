import { record } from '@rrweb/record';
import { areaFor } from '@ranktape/shared/src/areas';
import { boxLabel, lockBox, pack } from '@ranktape/shared/src/seal';

type Ev = { type: number; timestamp: number };

(function () {
  const w = window as unknown as Window & { __omhRec?: boolean };
  const me = document.currentScript as HTMLScriptElement | null;
  if (!me || w.__omhRec) return;
  const key = me.getAttribute('data-key') || '';
  const api = me.getAttribute('data-api') || '';
  const site = me.getAttribute('data-site') || '';
  const vid = me.getAttribute('data-vid') || '';
  if (!/^[\w-]{87}$/.test(key) || !/^https?:\/\//.test(api) || !site) return;
  w.__omhRec = true;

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
  let at = here();
  let n = 0;
  let sent = 0;
  let over = false;
  let line: Promise<void> = Promise.resolve();
  let early: Array<() => Promise<Response>> = [];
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

  function flush(): void {
    if (over || !events.length) return;
    try {
      if (localStorage.getItem('omh_ignore') === 'true') return end();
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
        const send = () =>
          fetch(url, {
            method: 'POST',
            body: box as unknown as BodyInit,
            keepalive: box.length < 60_000,
            credentials: 'omit',
            headers: { 'Content-Type': 'text/plain' },
          });
        const r = await send();
        if (r.status === 409) early.push(send);
        else if (!r.ok) end();
        else for (const again of early.splice(0)) await again();
      })
      .catch(() => {});
  }

  function pause(): void {
    if (!on) return;
    halt();
    const cut = Date.now() - 1000;
    events = events.filter((e) => e.timestamp < cut);
    if (n === 0 && !events.some((e) => e.type === FULL_SNAPSHOT)) events = [];
    flush();
  }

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
            if (e.type === META) (e as Ev & { data: { href: string } }).data.href = at;
            events.push(e);
            if (e.type === FULL_SNAPSHOT) setTimeout(flush, 0);
            else if (events.length >= 400) flush();
          },
          maskAllInputs: true,
          maskTextSelector:
            me!.getAttribute('data-text') === 'hide'
              ? '*'
              : '[data-ranktape-mask],[data-omh-mask],[contenteditable]:not([contenteditable="false"])',
          blockSelector: '[data-ranktape-block],[data-omh-block]',
          slimDOMOptions: 'all',
          recordCanvas: false,
          collectFonts: false,
          inlineImages: false,
          recordCrossOriginIframes: false,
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
