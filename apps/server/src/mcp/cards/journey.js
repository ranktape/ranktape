// Journey: Day 1 to Year 1, each milestone filled only on the day the data first showed it. The answer of get_journey.

const ENDS = { day: 7, week: 30, month: 90, quarter: 365, year: 730 };
let open = null;

function stageFill(stage, d) {
  const end = ENDS[stage.id] || stage.fromDay + 1;
  if (d >= end) return 1;
  if (d < stage.fromDay) return 0;
  return Math.max(0.04, (d - stage.fromDay) / (end - stage.fromDay));
}

function words(m, next) {
  if (m.at !== null && real(m.at)) return str(m.label) + ' · ' + day(m.at);
  return (next && next.id === m.id ? 'Next: ' : 'Not yet: ') + str(m.label);
}

start((st) => {
  const r = st.result;
  const head = h('h2', { text: 'Your journey' });
  if (!r) return mount(h('header', null, [head]), h('div', { class: 'skeleton short' }));
  if (r.error) return mount(head, h('p', { class: 'note', text: r.error }));
  const j = r.body || {};
  const stages = Array.isArray(j.stages) ? j.stages.filter((x) => x && typeof x === 'object') : [];
  const ms = Array.isArray(j.milestones) ? j.milestones.filter((x) => x && typeof x === 'object') : [];
  const next = j.next && typeof j.next === 'object' ? j.next : null;
  const d = real(j.day) ? j.day : 0;
  const reached = ms.filter((m) => real(m.at)).length;
  const detail = h('p', { class: 'readout', 'aria-live': 'polite' });
  const marks = [];
  const look = (m) => {
    open = str(m.id);
    for (const [b, id] of marks) b.setAttribute('aria-pressed', String(id === open));
    detail.textContent = words(m, next) + (real(m.at) ? '' : '. ' + str(m.how));
    tell(
      'On the RankTape Journey card' + (siteName() ? ' for ' + siteName() : '') + ', the owner is looking at the milestone "' + str(m.label) + '": ' +
        (real(m.at) ? 'reached on ' + day(m.at) : 'not reached yet' + (next && next.id === m.id ? ' (the next one)' : '') + '. One step that gets there: ' + str(m.how)) + '.',
    );
  };
  const track = h(
    'div',
    { class: 'track' },
    stages.map((sg, i) => {
      const mine = ms.filter((m) => m.stage === sg.id);
      const fill = stageFill(sg, d);
      return h('div', { class: 'stage' }, [
        h('div', { class: 'rail' }, [fill > 0 ? h('div', { class: 'grow', style: 'width:' + (fill * 100).toFixed(1) + '%;--i:' + i }) : null]),
        ...mine.map((m, k) => {
          const b = on(
            h('button', {
              type: 'button',
              class: 'mark ' + (real(m.at) ? 'done' : next && next.id === m.id ? 'next' : 'todo'),
              style: 'left:' + (((k + 1) / (mine.length + 1)) * 100).toFixed(1) + '%',
              'aria-label': words(m, next),
              'aria-pressed': String(open === m.id),
            }),
            'click',
            () => look(m),
          );
          marks.push([b, str(m.id)]);
          return b;
        }),
      ]);
    }),
  );
  const labels = h(
    'div',
    { class: 'stages' },
    stages.map((sg) => h('span', { class: sg.current ? 'now' : '', text: str(sg.label) })),
  );
  let step = null;
  if (next && next.id !== 'year') {
    const ask = h('button', { type: 'button', class: 'solid', text: 'Help me with this' });
    on(ask, 'click', () => {
      ask.disabled = true;
      say('Help me with my next step on RankTape' + (siteName() ? ' for ' + siteName() : '') + ': ' + str(next.label) + '. ' + str(next.how)).catch((e) => {
        console.warn('[ranktape card] message', e);
        ask.replaceWith(h('p', { class: 'quiet', text: 'Ask in the chat: help me with ' + str(next.label).toLowerCase() + '.' }));
      });
    });
    step = h('div', { class: 'next' }, [h('div', null, [h('p', { class: 'strong' }, [h('span', { class: 'quiet', text: 'Next · ' }), str(next.label)]), h('p', { class: 'quiet', text: str(next.how) })]), ask]);
  } else {
    step = h('p', { class: 'quiet', text: next ? str(next.how) : 'Every milestone reached.' });
  }
  mount(
    h('header', null, [head, h('span', { class: 'quiet', text: 'Day ' + num(d + 1) + ' · ' + num(reached) + ' of ' + num(ms.length) })]),
    track,
    labels,
    detail,
    step,
  );
  if (open) {
    const m = ms.find((x) => x.id === open);
    if (m) detail.textContent = words(m, next);
  }
});
