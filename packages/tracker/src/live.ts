/**
 * RankTape live visitors widget: shows real, verified "people on this site right now".
 *
 * <script defer src="https://YOUR-RANKTAPE/js/live.js" data-key="pk_…"></script>
 *
 * Everything (text, colors, position, recent activity) is set in the RankTape dashboard, so you never edit
 * this tag. Numbers come from RankTape's live data and can't be changed by the site. No cookies. Isolated
 * styles (Shadow DOM). Respects reduced motion.
 */
interface Data {
  enabled: boolean;
  show?: boolean;
  online?: number;
  text?: string;
  recent?: Array<{ text: string; ago: number }>;
  hues?: number[];
  position?: string;
  theme?: string;
  accent?: string;
  mobile?: boolean;
  verified?: string;
}

(function () {
  const d = document;
  const w = window;
  const script = d.currentScript as HTMLScriptElement | null;
  const key = script && script.getAttribute('data-key');
  if (!script || !key || !/^pk_[a-z0-9]+$/.test(key)) return;
  const api = new URL(script.src).origin + '/w/' + key + '/live.json';
  try {
    if (sessionStorage.getItem('rt_live_closed')) return;
  } catch {}

  const host = d.createElement('div');
  host.setAttribute('data-rt-live', '');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
:host{all:initial}
.w{position:fixed;z-index:2147483000;max-width:min(360px,calc(100vw - 24px));font:500 13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;color:var(--fg);opacity:0;transform:translateY(10px) scale(.97);transition:opacity .5s ease,transform .5s cubic-bezier(.2,.8,.2,1);pointer-events:none;
--bg:rgba(255,255,255,.94);--fg:#0f172a;--mut:#64748b;--bd:rgba(15,23,42,.09);--sh:0 10px 30px rgba(15,23,42,.14),0 1px 3px rgba(15,23,42,.08)}
.dark{--bg:rgba(15,23,42,.9);--fg:#f1f5f9;--mut:#94a3b8;--bd:rgba(255,255,255,.1);--sh:0 10px 30px rgba(0,0,0,.45)}
@media (prefers-color-scheme:dark){.auto{--bg:rgba(15,23,42,.9);--fg:#f1f5f9;--mut:#94a3b8;--bd:rgba(255,255,255,.1);--sh:0 10px 30px rgba(0,0,0,.45)}}
.w.on{opacity:1;transform:none;pointer-events:auto}
.bottom-left{left:16px;bottom:16px}.bottom-right{right:16px;bottom:16px}.top-left{left:16px;top:16px}.top-right{right:16px;top:16px}
.c{position:relative;display:flex;flex-direction:column;gap:8px;padding:10px 34px 10px 12px;border-radius:22px;background:var(--bg);border:1px solid var(--bd);box-shadow:var(--sh);backdrop-filter:saturate(1.6) blur(16px);-webkit-backdrop-filter:saturate(1.6) blur(16px);cursor:pointer;transition:border-radius .3s ease}
.open .c{border-radius:16px;cursor:default}
.r{display:flex;align-items:center;gap:10px}
.dot{position:relative;flex:none;width:9px;height:9px;border-radius:50%;background:var(--ac)}
.dot:after{content:"";position:absolute;inset:-4px;border-radius:50%;background:var(--ac);animation:p 2.2s ease-out infinite}
@keyframes p{0%{transform:scale(.55);opacity:.55}100%{transform:scale(1.9);opacity:0}}
.av{display:flex;flex:none;padding-left:6px}.av i{width:18px;height:18px;margin-left:-6px;border-radius:50%;border:2px solid var(--bg);box-sizing:border-box}
.t{min-width:0}.m{display:block}.n{font-weight:700;font-variant-numeric:tabular-nums}
.s{display:block;margin-top:2px;font-size:12px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:opacity .35s ease}
.x{position:absolute;top:7px;right:7px;width:22px;height:22px;border:0;border-radius:50%;background:transparent;color:var(--mut);font:16px/1 sans-serif;cursor:pointer}
.x:hover,.x:focus-visible{background:var(--bd);outline:none}
.l{display:none;margin:2px 0 0;padding:0;list-style:none}.open .l{display:block}.open .s{display:none}
.l li{display:flex;gap:8px;padding:6px 0;border-top:1px solid var(--bd);font-size:12.5px}.l li:before{content:"";flex:none;width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--ac)}
.l em{font-style:normal;color:var(--mut);white-space:nowrap}
.v{display:none;align-items:center;gap:5px;font-size:11px;color:var(--mut);text-decoration:none}.open .v{display:flex}.v:hover{text-decoration:underline}
@media (max-width:640px){.w{max-width:calc(100vw - 20px)}.bottom-left,.bottom-right{bottom:10px}.bottom-left,.top-left{left:10px}.bottom-right,.top-right{right:10px}.nomob{display:none}}
@media (prefers-reduced-motion:reduce){.w,.s,.c{transition:none}.dot:after{animation:none}}
</style><div class="w" role="status" aria-live="polite"><div class="c"><div class="r"><span class="dot"></span><span class="av"></span><span class="t"><span class="m"></span><span class="s"></span></span></div><ul class="l"></ul><a class="v" target="_blank" rel="noopener">✓ Verified live by RankTape</a><button class="x" aria-label="Hide">×</button></div></div>`;

  const $ = (sel: string) => root.querySelector(sel) as HTMLElement;
  const box = $('.w');
  const card = $('.c');
  const main = $('.m');
  const sub = $('.s');
  const list = $('.l');
  const avatars = $('.av');
  const verified = $('.v') as HTMLAnchorElement;
  let shown = 0;
  let recent: Data['recent'] = [];
  let tick = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reduced = w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function ago(s: number): string {
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }

  /** Show the text with the number in bold, counting from the old number to the new one. */
  function setText(text: string, n: number): void {
    const from = shown;
    shown = n;
    const parts = text.split(n.toLocaleString('en-US'));
    const draw = (v: number) => {
      main.textContent = '';
      if (parts.length < 2) {
        main.textContent = text;
        return;
      }
      const b = d.createElement('span');
      b.className = 'n';
      b.textContent = v.toLocaleString('en-US');
      main.append(parts[0]!, b, parts.slice(1).join(n.toLocaleString('en-US')));
    };
    if (reduced || from === n || !from) return draw(n);
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 700);
      draw(Math.round(from + (n - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function rotate(): void {
    if (!recent || !recent.length) {
      sub.textContent = '';
      sub.style.display = 'none';
      return;
    }
    sub.style.display = '';
    const r = recent[tick++ % recent.length]!;
    sub.style.opacity = '0';
    setTimeout(
      () => {
        sub.textContent = r.text + ' · ' + ago(r.ago);
        sub.style.opacity = '1';
      },
      reduced ? 0 : 300,
    );
  }

  function apply(x: Data): void {
    if (!x.enabled || !x.show || (x.mobile === false && w.innerWidth < 640)) {
      box.classList.remove('on');
      return;
    }
    box.className =
      'w on ' +
      (x.position || 'bottom-left') +
      ' ' +
      (x.theme === 'dark' ? 'dark' : x.theme === 'light' ? '' : 'auto') +
      (box.classList.contains('open') ? ' open' : '');
    box.style.setProperty('--ac', x.accent || '#16a34a');
    setText(x.text || '', x.online || 0);
    avatars.textContent = '';
    for (const h of x.hues || []) {
      const i = d.createElement('i');
      i.style.background = `linear-gradient(135deg,hsl(${h} 75% 62%),hsl(${(h + 40) % 360} 70% 48%))`;
      avatars.append(i);
    }
    recent = x.recent || [];
    list.textContent = '';
    for (const r of recent) {
      const li = d.createElement('li');
      const span = d.createElement('span');
      span.textContent = r.text + ' ';
      const em = d.createElement('em');
      em.textContent = ago(r.ago);
      span.append(em);
      li.append(span);
      list.append(li);
    }
    if (x.verified) verified.href = x.verified;
    if (!sub.textContent) rotate();
  }

  async function load(): Promise<void> {
    clearTimeout(timer);
    try {
      const res = await fetch(api + '?p=' + encodeURIComponent(location.pathname), { credentials: 'omit' });
      if (res.ok) apply(await res.json());
    } catch {}
    if (d.visibilityState === 'visible') timer = setTimeout(load, 20000 + Math.random() * 5000);
  }

  card.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.x, .v')) return;
    box.classList.toggle('open');
  });
  $('.x').addEventListener('click', () => {
    box.classList.remove('on');
    clearTimeout(timer);
    try {
      sessionStorage.setItem('rt_live_closed', '1');
    } catch {}
  });
  d.addEventListener('visibilitychange', () => d.visibilityState === 'visible' && load());
  setInterval(rotate, 6000);

  const start = () => {
    d.body.appendChild(host);
    setTimeout(load, 1200);
  };
  if (d.body) start();
  else d.addEventListener('DOMContentLoaded', start);
})();
