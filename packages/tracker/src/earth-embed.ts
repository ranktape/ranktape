import { mountCard, mountGlobe, type EarthData, type Mounted } from './earth/card';

/**
 * RankTape Earth for a customer's website. One tag, anywhere on any page:
 *
 *   <div data-rt-earth></div>
 *   <script defer src="https://YOUR-RANKTAPE/js/earth.js" data-key="pk_…"></script>
 *
 * What shows there is what the owner chose in the dashboard, a globe or a card, and they can change it
 * without touching the page. A tag can also decide for itself: data-style="globe" or "card",
 * data-theme="light" or "dark", and data-size="240" for how wide a globe may grow. The script can sit
 * anywhere, and only one is needed. The RankTape tracker loads it by itself when the Earth is switched on, so
 * on those sites the div alone is enough. Numbers come from RankTape's live data and can't be changed by the
 * site. No cookies.
 */
(function () {
  const d = document;
  const w = window as Window & { __rtEarth?: boolean };
  const script = d.currentScript as HTMLScriptElement | null;
  const key = script && script.getAttribute('data-key');
  if (!script || !key || !/^pk_[a-z0-9]+$/.test(key)) return;
  // Pasted twice (a globe here, a card there): the first script finds every tag.
  if (w.__rtEarth) return;
  w.__rtEarth = true;
  const origin = new URL(script.src).origin;
  const opts = {
    data: `${origin}/w/${key}/earth.json`,
    assets: `${origin}/assets/earth/v1/`,
    flags: `${origin}/assets/flags/v1/`,
    theme: script.getAttribute('data-theme'),
  };
  const own = script.getAttribute('data-style');

  /** Asks what the owner chose. Tries again on a dropped connection. */
  const ask = (url: string, then: (x: EarthData) => void, left = 3): void => {
    fetch(url, { credentials: 'omit' })
      .then((r) => r.json() as Promise<EarthData>)
      .then(then)
      .catch(() => {
        if (left) setTimeout(() => ask(url, then, left - 1), 3000);
      });
  };

  let floating = false;
  /** One small planet in the corner of the page, at most. */
  const float = () => {
    if (floating) return;
    floating = true;
    const host = d.createElement('div');
    host.setAttribute('data-rt-earth-float', '');
    d.body.appendChild(host);
    mountGlobe(host, { ...opts, data: `${opts.data}?p=${encodeURIComponent(location.pathname)}`, float: true });
  };

  /** One tag on the page: the globe or the card, right where it is. */
  const place = (el: HTMLElement) => {
    el.setAttribute('data-rt-on', '');
    const asked = el.getAttribute('data-style') || own;
    const theme = el.getAttribute('data-theme') || opts.theme;
    const size = Number(el.getAttribute('data-size')) || undefined;
    let current: Mounted | null = null;
    let style = '';
    // The owner can change their mind in the dashboard without touching the page.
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
    // Asked first, so a globe never flashes up as a card.
    else ask(opts.data, (x) => show(x.style === 'card' ? 'card' : 'globe'));
  };

  /** Every tag on the page. Pages can add one at any time (apps that change pages without reloading). */
  const scan = () => d.querySelectorAll<HTMLElement>('[data-rt-earth]:not([data-rt-on])').forEach(place);

  const start = () => {
    scan();
    if (!d.querySelector('[data-rt-earth]')) {
      // No tag on this page. An old script that asks for a globe gets one in the corner, and so does an owner
      // who chose "float it in a corner". Otherwise it shows only where they put the tag.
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
