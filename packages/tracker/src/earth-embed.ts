import { mountCard, mountGlobe, type EarthData, type Mounted } from './earth/card';

(function () {
  const d = document;
  const w = window as Window & { __omhEarth?: boolean };
  const script = d.currentScript as HTMLScriptElement | null;
  const key = script && script.getAttribute('data-key');
  if (!script || !key || !/^pk_[a-z0-9]+$/.test(key)) return;
  if (w.__omhEarth) return;
  w.__omhEarth = true;
  const origin = new URL(script.src).origin;
  const opts = {
    data: `${origin}/w/${key}/earth.json`,
    assets: `${origin}/assets/earth/v1/`,
    flags: `${origin}/assets/flags/v1/`,
    theme: script.getAttribute('data-theme'),
  };
  const own = script.getAttribute('data-style');

  const ask = (url: string, then: (x: EarthData) => void, left = 3): void => {
    fetch(url, { credentials: 'omit' })
      .then((r) => r.json() as Promise<EarthData>)
      .then(then)
      .catch(() => {
        if (left) setTimeout(() => ask(url, then, left - 1), 3000);
      });
  };

  let floating = false;
  const float = () => {
    if (floating) return;
    floating = true;
    const host = d.createElement('div');
    host.setAttribute('data-omh-earth-float', '');
    d.body.appendChild(host);
    mountGlobe(host, { ...opts, data: `${opts.data}?p=${encodeURIComponent(location.pathname)}`, float: true });
  };

  const place = (el: HTMLElement) => {
    el.setAttribute('data-omh-on', '');
    const asked = el.getAttribute('data-style') || own;
    const theme = el.getAttribute('data-theme') || opts.theme;
    const size = Number(el.getAttribute('data-size')) || undefined;
    let current: Mounted | null = null;
    let style = '';
    const onData = (x: EarthData) => {
      if (!asked && x.enabled && x.style) show(x.style);
    };
    const show = (next: string) => {
      if (next === style) return;
      style = next;
      current?.dispose();
      current =
        next === 'globe' ? mountGlobe(el, { ...opts, theme, size, onData }) : mountCard(el, { ...opts, theme, onData });
    };
    if (asked) show(asked === 'card' ? 'card' : 'globe');
    else ask(opts.data, (x) => show(x.style === 'card' ? 'card' : 'globe'));
  };

  const scan = () => d.querySelectorAll<HTMLElement>('[data-omh-earth]:not([data-omh-on])').forEach(place);

  const start = () => {
    scan();
    if (!d.querySelector('[data-omh-earth]')) {
      if (own === 'globe') setTimeout(float, 1200);
      else if (!own)
        ask(
          `${opts.data}?p=${encodeURIComponent(location.pathname)}`,
          (x) => x.enabled && x.spot === 'corner' && float(),
        );
    }
    let waiting = 0;
    new MutationObserver(() => {
      if (waiting) return;
      waiting = window.setTimeout(() => {
        waiting = 0;
        scan();
      }, 400);
    }).observe(d.body, { childList: true, subtree: true });
  };
  if (d.body) start();
  else d.addEventListener('DOMContentLoaded', start);
})();
