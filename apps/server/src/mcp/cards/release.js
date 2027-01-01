// Release result: what the latest release did, before against after, and the verdict of the proof engine
// (grow/results.ts) in its one plain sentence. The answer of get_change_results, or of prove.

const VERDICT = { helped: 'Helped', hurt: 'Hurt', no_change: 'No clear change', too_early: 'Too early', too_few: 'Too few visits to tell' };
const GRADE = { right: 'Right', wrong: 'Wrong', "can't_tell": "Can't tell yet" };
let at = 0;
let look = -1;
/** Set by a press: once the card has drawn what was picked, the AI is told about it. */
let speak = false;

function band(cp, soFar) {
  const est = real(cp.estimate) ? cp.estimate : soFar && real(soFar.estimate) ? soFar.estimate : null;
  const wobble = cp.normal && real(cp.normal.band) ? cp.normal.band : real(cp.smallest) ? cp.smallest : soFar && real(soFar.smallest) ? soFar.smallest : null;
  if (est === null || wobble === null) return null;
  const reach = Math.max(Math.abs(est), wobble, 0.05) * 1.35;
  const x = (v) => ((v + reach) / (2 * reach)) * 100;
  return h('div', { class: 'proof' }, [
    h('div', { class: 'strip', role: 'img', 'aria-label': 'Change ' + pct(est) + '. Quiet days move up to ' + pct(wobble).replace('+', '') + ' either way.' }, [
      h('div', { class: 'wobble', style: 'left:' + x(-wobble).toFixed(1) + '%;width:' + (x(wobble) - x(-wobble)).toFixed(1) + '%' }),
      h('div', { class: 'zero', style: 'left:' + x(0).toFixed(1) + '%' }),
      h('div', { class: 'pin ' + (est > wobble ? 'up' : est < -wobble ? 'down' : 'in'), style: 'left:' + x(est).toFixed(1) + '%' }),
    ]),
    h('p', { class: 'quiet' }, [h('span', { class: 'strong', text: pct(est) }), cp.estimate === null && soFar ? ' so far, day ' + num(soFar.day) : '', ' · grey is how much quiet days move']),
  ]);
}

function bars(cp) {
  const b = cp.before && real(cp.before.visits) ? cp.before.visits : null;
  const a = cp.after && real(cp.after.visits) ? cp.after.visits : null;
  if (b === null || a === null) return null;
  const top = Math.max(1, a, b);
  const row = (name, v, cls) => h('div', { class: 'row' }, [h('span', { class: 'quiet', text: name }), h('div', { class: 'bar' }, [h('div', { class: cls, style: 'width:' + Math.max(1, (v / top) * 100).toFixed(1) + '%' })]), h('span', { class: 'n', text: num(v) })]);
  return h('div', { class: 'ba', role: 'group', 'aria-label': 'Visits ' + num(cp.days) + ' days before and after' }, [row('Before', b, 'prev'), row('After', a, 'now')]);
}

start((st) => {
  const r = st.result;
  const head = h('h2', { text: 'Release result' });
  if (!r) return mount(h('header', null, [head]), h('div', { class: 'skeleton' }));
  if (r.error) return mount(head, h('p', { class: 'note', text: r.error }));
  const changes = r.body && Array.isArray(r.body.changes) ? r.body.changes.filter((c) => c && typeof c === 'object') : [];
  const from = (st.ctx.toolInfo && st.ctx.toolInfo.tool && str(st.ctx.toolInfo.tool.name)) || '';
  const tool = from === 'prove' || from === 'get_change_results' ? from : changes.some((c) => 'ai_read' in c) ? 'prove' : 'get_change_results';
  const again = st.caps.serverTools ? on(h('button', { type: 'button', class: 'chip', disabled: st.busy, text: 'Check again' }), 'click', () => call(tool, siteArgs())) : null;
  if (!changes.length) return mount(h('header', null, [head]), h('p', { class: 'note', text: 'No release measured yet. Tell your AI when a change goes live, and its result shows here 7 days later.' }), again);
  if (at >= changes.length) at = 0;
  const c = changes[at];
  const cps = Array.isArray(c.checkpoints) ? c.checkpoints.filter((x) => x && typeof x === 'object') : [];
  if (look < 0 || look >= cps.length) {
    look = 0;
    cps.forEach((x, i) => x.verdict !== 'too_early' && (look = i));
  }
  const cp = cps[look] || {};
  const what = (Array.isArray(c.what) ? c.what.map(str).filter(Boolean) : []).join(' · ') || 'A release';
  const word = VERDICT[str(cp.verdict)] || 'Not judged';
  const soFar = c.so_far && typeof c.so_far === 'object' ? c.so_far : null;
  const told = () =>
    tell(
      'On the RankTape Release card' + (siteName() ? ' for ' + siteName() : '') + ', the owner is looking at the release of ' + day(str(c.day)) + ' ("' + what.slice(0, 160) + '"), ' + num(cp.days) + ' days after: ' + word + '. ' + str(cp.said),
    );
  const nav =
    changes.length > 1
      ? h('span', { class: 'nav' }, [
          on(h('button', { type: 'button', class: 'chip', 'aria-label': 'Newer release', disabled: at === 0, text: '‹' }), 'click', () => ((at -= 1), (look = -1), (speak = true), render())),
          h('span', { class: 'quiet', text: num(at + 1) + ' of ' + num(changes.length) }),
          on(h('button', { type: 'button', class: 'chip', 'aria-label': 'Older release', disabled: at === changes.length - 1, text: '›' }), 'click', () => ((at += 1), (look = -1), (speak = true), render())),
        ])
      : null;
  const tabs = h(
    'div',
    { class: 'chips', role: 'group', 'aria-label': 'Days after' },
    cps.map((x, i) => on(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(i === look), text: num(x.days) + ' days' }), 'click', () => ((look = i), (speak = true), render()))),
  );
  const pred = Array.isArray(c.predictions) && c.predictions[0] && typeof c.predictions[0] === 'object' ? c.predictions[0] : null;
  mount(
    h('header', null, [head, nav]),
    h('p', { class: 'what' }, [h('span', { class: 'strong', text: what }), h('span', { class: 'quiet', text: 'Live since ' + day(str(c.day)) })]),
    h('p', { class: 'verdict ' + str(cp.verdict), text: word }),
    // Too early has its word above; the sentence only adds the day, written the way the rest of the card writes days.
    h('p', { class: 'said', text: cp.verdict === 'too_early' && str(cp.ready_on) ? 'The ' + num(cp.days) + '-day look is ready on ' + day(str(cp.ready_on)) + '.' : str(cp.said) }),
    band(cp, cp.verdict === 'too_early' ? soFar : null),
    bars(cp),
    pred ? h('p', { class: 'pred' }, [h('span', { class: 'strong', text: 'Prediction · ' + (GRADE[str(pred.grade)] || 'Not graded') }), h('span', { class: 'quiet', text: ' ' + str(pred.says) })]) : null,
    h('footer', null, [cps.length > 1 ? tabs : h('span'), again]),
    r.note ? h('p', { class: 'note', text: r.note }) : null,
  );
  if (speak) {
    speak = false;
    told();
  }
});
