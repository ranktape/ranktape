// Pulse: people and money for the days asked, against the days before, with the line of each day.
// The answer of get_overview; the line comes in _meta, which only the card gets.

const PERIODS = [
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['90d', '90 days'],
];
const SPAN = { today: 'Today', yesterday: 'Yesterday', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '12m': 'Last 12 months', month: 'This month', lastmonth: 'Last month' };
let picked = -1;

function change(now, before) {
  if (!real(now) || !real(before) || before <= 0) return null;
  const x = (now - before) / before;
  return h('span', { class: 'delta ' + (x > 0.005 ? 'up' : x < -0.005 ? 'down' : 'flat'), text: pct(x) });
}

/** What the small arrows are measured against: the same number of days just before. */
function before(b) {
  const n = Math.round((Date.parse(str(b.to)) - Date.parse(str(b.from))) / 86400000);
  if (!real(n) || n < 1 || !b.previous) return '';
  return n === 1 ? 'Against the day before' : 'Against the ' + num(n) + ' days before';
}

function bucketWords(b) {
  const k = str(b);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(k)) return k.slice(11);
  return day(k);
}

function chart(line, cur) {
  const W = 320;
  const H = 96;
  const pts = line.filter((p) => Array.isArray(p) && real(p[1]) && real(p[2]));
  if (pts.length < 2) return null;
  const top = Math.max(1, ...pts.map((p) => p[1]));
  const most = Math.max(...pts.map((p) => p[2]), 0);
  const x = (i) => (i / (pts.length - 1)) * W;
  const y = (v) => H - 6 - (v / top) * (H - 14);
  const path = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join(' ');
  const bars = s('g', { class: 'bars' });
  const bw = Math.max(1.5, (W / pts.length) * 0.5);
  if (most > 0) {
    pts.forEach((p, i) => {
      if (p[2] <= 0) return;
      const bh = Math.max(2, (p[2] / most) * H * 0.34);
      bars.appendChild(s('rect', { x: Math.max(0, Math.min(W - bw, x(i) - bw / 2)).toFixed(1), y: (H - bh).toFixed(1), width: bw.toFixed(1), height: bh.toFixed(1), rx: 1 }));
    });
  }
  const rule = s('line', { class: 'rule', x1: 0, x2: 0, y1: 0, y2: H, visibility: 'hidden' });
  const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, [
    s('path', { class: 'area', d: path + ' L' + W + ' ' + H + ' L0 ' + H + ' Z' }),
    bars,
    s('path', { class: 'line', d: path }),
    rule,
  ]);
  const readout = h('p', { class: 'readout', 'aria-live': 'polite' });
  const show = (i) => {
    picked = i;
    const p = pts[i];
    rule.setAttribute('x1', x(i).toFixed(1));
    rule.setAttribute('x2', x(i).toFixed(1));
    rule.setAttribute('visibility', 'visible');
    const words = bucketWords(p[0]) + ' · ' + num(p[1]) + (p[1] === 1 ? ' person' : ' people') + ' · ' + money(p[2], cur);
    readout.textContent = words;
    tell('On the RankTape Pulse card' + (siteName() ? ' for ' + siteName() : '') + ', the owner is looking at ' + words + '.');
  };
  const pick = (clientX, box) => Math.max(0, Math.min(pts.length - 1, Math.round(((clientX - box.left) / Math.max(1, box.width)) * (pts.length - 1))));
  const wrap = h('div', { class: 'chart', tabindex: 0, role: 'img', 'aria-label': 'People and sales for each ' + (str(pts[0][0]).length > 10 ? 'hour' : 'day') + '. Use the arrow keys to read each one.' }, [svg]);
  on(wrap, 'pointermove', (e) => show(pick(e.clientX, wrap.getBoundingClientRect())));
  on(wrap, 'pointerdown', (e) => show(pick(e.clientX, wrap.getBoundingClientRect())));
  on(wrap, 'keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    show(Math.max(0, Math.min(pts.length - 1, (picked < 0 ? pts.length - 1 : picked) + (e.key === 'ArrowLeft' ? -1 : 1))));
  });
  if (picked >= 0 && picked < pts.length) setTimeout(() => show(picked), 0);
  return h('div', null, [wrap, readout]);
}

start((st) => {
  const r = st.result;
  const head = h('h2', { text: 'Pulse' });
  if (!r) return mount(head, h('div', { class: 'skeleton' }));
  if (r.error) return mount(head, h('p', { class: 'note', text: r.error }));
  const b = r.body || {};
  const cur = b.current || {};
  const prev = b.previous || {};
  const span = SPAN[str(b.period)] || (str(b.from) ? day(str(b.from)) + ' – ' + day(str(b.to)) : 'These days');
  const nobody = !(cur.visitors > 0) && !b.first_visit_at;
  const nums = h('div', { class: 'nums' }, [
    h('div', null, [h('p', { class: 'label', text: 'People' }), h('p', { class: 'big' }, [h('span', { text: num(cur.visitors) }), change(cur.visitors, prev.visitors)])]),
    h('div', null, [h('p', { class: 'label', text: 'Sales' }), h('p', { class: 'big money' }, [h('span', { text: money(cur.revenue, b.currency) }), change(cur.revenue, prev.revenue)])]),
  ]);
  const line = Array.isArray(r.extra.line) ? r.extra.line : [];
  const pick = st.caps.serverTools
    ? h(
        'div',
        { class: 'chips', role: 'group', 'aria-label': 'Days' },
        PERIODS.map(([key, words]) =>
          on(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(b.period === key), disabled: st.busy, text: words }), 'click', () => {
            if (b.period === key) return;
            picked = -1;
            call('get_overview', { ...siteArgs(), period: key, ...(st.input.filters ? { filters: st.input.filters } : {}) });
          }),
        ),
      )
    : null;
  mount(
    h('header', null, [head, h('span', { class: 'quiet', text: [span, siteName()].filter(Boolean).join(' · ') })]),
    nobody ? h('p', { class: 'note', text: 'No visits counted yet. Once the script is on the site, people show here the same minute.' }) : nums,
    nobody ? null : chart(line, b.currency),
    h('footer', null, [h('span', { class: 'quiet', text: before(b) }), pick]),
    r.note ? h('p', { class: 'note', text: r.note }) : null,
  );
  document.body.classList.toggle('busy', st.busy);
});
