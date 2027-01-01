// The first hours of a release: visits since it went live as a line that climbs, over the grey range the same hours
// usually bring, and three lights that come on: people here now, an AI that read the site, the first sale. It stays
// beside the chat when the owner asks for that, and looks again by itself while it can be seen (release_now, a tool only
// this card has). It never says the release did it: that is judged after 7, 14 and 28 days.

const WORD = { high: 'More than usual', usual: 'About as usual', low: 'Less than usual', new: 'Too new to compare' };
const LOOK_EVERY = 30000;
const TELL_EVERY = 60000;
/** The chat won't let the card look by itself: a button does it instead. */
let refused = false;
let timer = 0;
let toldAt = Date.now();
/** What the AI was last told, so it only hears of a change. */
let known = null;

function ago(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return num(m) + ' min';
  const h = Math.floor(m / 60);
  return num(h) + ' h' + (h < 12 && m % 60 ? ' ' + num(m % 60) + ' min' : '');
}

function picture(line, live) {
  const pts = line.filter((p) => Array.isArray(p) && real(p[0]) && real(p[1]));
  if (pts.length < 2) return null;
  const end = pts[pts.length - 1];
  const span = Math.max(1, end[0]);
  const top = Math.max(1, ...pts.map((p) => Math.max(p[1], real(p[3]) ? p[3] : 0))) * 1.08;
  const x = (v) => ((v / span) * 100).toFixed(2);
  const y = (v) => (100 - (v / top) * 96 - 2).toFixed(2);
  const inBand = pts.filter((p) => real(p[2]) && real(p[3]));
  const kids = [];
  if (inBand.length > 1) {
    const over = inBand.map((p) => x(p[0]) + ' ' + y(p[3])).join(' L');
    const under = inBand.slice().reverse().map((p) => x(p[0]) + ' ' + y(p[2])).join(' L');
    kids.push(s('path', { class: 'usual', d: 'M' + over + ' L' + under + ' Z' }));
  }
  kids.push(s('path', { class: 'line', d: 'M' + pts.map((p) => x(p[0]) + ' ' + y(p[1])).join(' L') }));
  return h('div', { class: 'chart first', role: 'img', 'aria-label': num(end[1]) + ' visits since it went live' + (real(end[2]) ? ', where ' + num(end[2]) + ' to ' + num(end[3]) + ' is usual' : '') }, [
    s('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, kids),
    h('span', { class: live ? 'beat' : 'beat still', style: 'left:100%;top:' + y(end[1]) + '%' }),
  ]);
}

const light = (lit, text) => h('li', { class: lit ? 'lit' : '' }, [h('i', { 'aria-hidden': 'true' }), h('span', { text: text })]);

function lights(b) {
  const ai = b.ai && typeof b.ai === 'object' ? b.ai : {};
  const by = Array.isArray(ai.by) ? ai.by.map(str).filter(Boolean) : [];
  const sales = b.sales && typeof b.sales === 'object' ? b.sales : {};
  const sold = real(sales.count) ? sales.count : 0;
  return h('ul', { class: 'lights' }, [
    light(b.online > 0, b.online > 0 ? num(b.online) + ' here now' : 'Nobody here now'),
    light(by.length > 0, by.length ? 'Read by ' + by.slice(0, 2).join(' and ') + (by.length > 2 ? ' and more' : '') : 'No AI has read it'),
    light(sold > 0, sold ? (sold === 1 ? '1 sale' : num(sold) + ' sales') + ', ' + money(sales.revenue, sales.currency) : 'No sale yet'),
  ]);
}

/** What matters of it, to see whether anything changed since the AI last heard. */
const gist = (b) => [str(b.word), Boolean(b.ai && b.ai.reads), Boolean(b.sales && b.sales.count)].join('|');

function look() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const b = st.result && st.result.body;
    if (!b || !b.live || refused) return;
    if (document.visibilityState !== 'hidden' && !(await again('release_now', siteArgs()))) {
      refused = true;
      return render();
    }
    look();
  }, LOOK_EVERY);
}

start(
  (st) => {
    const r = st.result;
    if (!r) return mount(h('header', null, [h('h2', { text: 'First hours' })]), h('div', { class: 'skeleton short' }));
    if (r.error) return mount(h('h2', { text: 'First hours' }), h('p', { class: 'note', text: r.error }));
    const b = r.body || {};
    if (!b.release) return mount(h('h2', { text: 'First hours' }), h('p', { class: 'note', text: 'Nothing went live yet. Tell your AI when it does, and this card follows it.' }));
    const small = st.ctx.displayMode === 'pip';
    const line = r.extra && Array.isArray(r.extra.line) ? r.extra.line : [];
    const why = 'On my website' + (siteName() ? ' ' + siteName() : '') + ', visits since the last release are ' + (WORD[str(b.word)] || '').toLowerCase() + '. Look at where they came from and which pages they opened, and tell me why.';
    mount(
      h('header', null, [h('h2', { class: 'clip', text: str(b.release.what) || 'A new version' }), h('span', { class: 'quiet', text: b.live ? 'Live ' + ago(b.minutes) : 'Its first 2 days' })]),
      h('p', { class: 'verdict', text: WORD[str(b.word)] || num(b.visits) + ' visits' }),
      h('p', { class: 'said', text: str(b.says) }),
      picture(line, Boolean(b.live)),
      lights(b),
      h('footer', null, [
        !small && canShow('pip') ? on(h('button', { type: 'button', class: 'solid', text: 'Keep it beside the chat' }), 'click', () => showAs('pip')) : null,
        b.word === 'high' || b.word === 'low' ? on(h('button', { type: 'button', class: 'chip', text: 'Ask why' }), 'click', () => say(why).catch((e) => console.warn('[ranktape card] message', e))) : null,
        refused && st.caps.serverTools ? on(h('button', { type: 'button', class: 'chip', disabled: st.busy, text: 'Look again' }), 'click', () => call('watch_release', siteArgs())) : null,
      ]),
      r.note ? h('p', { class: 'note', text: r.note }) : null,
    );
    if (known === null) {
      known = gist(b);
      if (st.caps.serverTools) look();
    } else if (gist(b) !== known && Date.now() - toldAt >= TELL_EVERY) {
      known = gist(b);
      toldAt = Date.now();
      tell('On the RankTape card for the release "' + str(b.release.what).slice(0, 120) + '"' + (siteName() ? ' on ' + siteName() : '') + ', something changed: ' + str(b.says) + ' AI has ' + (b.ai && b.ai.reads ? '' : 'not ') + 'read the site since, and there ' + (b.sales && b.sales.count === 1 ? 'was 1 sale' : 'were ' + num((b.sales && b.sales.count) || 0) + ' sales') + '.');
    }
  },
  ['inline', 'pip'],
);
