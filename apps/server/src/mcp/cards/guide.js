// How to do something in RankTape, on its own real screens: one step at a time, a picture of the screen, and a ring round
// what to press. The picture leans in on the ring, as somebody pointing at your screen would, and a press shows it whole.
// The answer of show_me_how; each next picture is asked for when its step is near (guide_picture, for this card only).

const SHAPE = 560 / 900;
const pics = {};
const asked = {};
let step = 0;
let whole = false;
let of = '';

/** "Press **Stripe**." as nodes: the words on the button stand out, and nothing is ever markup. */
const words = (say) => str(say).split('**').map((w, i) => (i % 2 ? h('b', { text: w }) : w));

async function fetchPic(guide, i) {
  const key = guide + i;
  if (pics[key] || asked[key] || !st.caps.serverTools) return;
  asked[key] = true;
  try {
    const r = answerOf(await ask('tools/call', { name: 'guide_picture', arguments: { guide, step: i + 1 } }));
    if (r && r.body && /^[A-Za-z0-9+/=]+$/.test(str(r.body.img))) pics[key] = r.body.img;
  } catch (e) {
    // Asked again when the step is opened again.
    asked[key] = false;
    console.warn('[ranktape card] picture', e);
  }
  render();
}

/** How far to lean in: until the words on the picture are readable at this width, and never past the ring. */
function lean(box, wide) {
  const z = Math.min(2.4, Math.max(1, 640 / wide), 900 / Math.max(box[2] * 1.15, 1), 900 / Math.max(box[3] * 1.15, 1));
  const move = (from, size) => Math.min(0, Math.max(1 - z, 0.5 - ((from + size / 2) / 1000) * z)) * 100;
  return { z: Math.max(1, z), x: move(box[0], box[2]), y: move(box[1], box[3]) };
}

function screen(img, box, says) {
  const wide = Math.min(720, root.clientWidth || 640);
  const l = whole ? { z: 1, x: 0, y: 0 } : lean(box, wide);
  const pad = 7;
  const inner = h('div', { class: 'lens', style: 'transform:translate(' + l.x.toFixed(2) + '%,' + l.y.toFixed(2) + '%) scale(' + l.z.toFixed(3) + ')' }, [
    h('img', { src: 'data:image/webp;base64,' + img, alt: 'The RankTape screen: ' + str(says).replace(/\*\*/g, ''), draggable: 'false' }),
    h('span', { class: 'ringed', style: 'left:' + (box[0] - pad) / 10 + '%;top:' + (box[1] - pad / SHAPE) / 10 + '%;width:' + (box[2] + pad * 2) / 10 + '%;height:' + (box[3] + (pad * 2) / SHAPE) / 10 + '%' }),
  ]);
  return on(h('button', { type: 'button', class: 'shot', 'aria-label': whole ? 'Look closer' : 'See the whole screen' }, [inner]), 'click', () => {
    whole = !whole;
    render();
  });
}

const open = (url) => ask('ui/open-link', { url }).catch((e) => console.warn('[ranktape card] open', e));

start((s0) => {
  const r = s0.result;
  if (!r) return mount(h('header', null, [h('h2', { text: 'How to' })]), h('div', { class: 'skeleton' }));
  if (r.error) return mount(h('h2', { text: 'How to' }), h('p', { class: 'note', text: r.error }));
  const b = r.body || {};
  const x = r.extra || {};
  const says = Array.isArray(x.says) ? x.says.map(str) : Array.isArray(b.steps) ? b.steps.map((q) => str(q && q.do)) : [];
  if (!says.length) {
    // Nothing asked, or nothing fits: the parts of the app, to ask about.
    const parts = b.guides && typeof b.guides === 'object' ? Object.keys(b.guides) : [];
    return mount(h('h2', { text: 'What do you want to do?' }), h('div', { class: 'chips' }, parts.map((p) => on(h('button', { type: 'button', class: 'chip', text: p }), 'click', () => say('What can you show me in RankTape about: ' + p + '?')))));
  }
  const guide = str(b.guide);
  if (of !== guide) {
    of = guide;
    step = 0;
    whole = false;
    if (real(x.first) && x.first >= 0 && /^[A-Za-z0-9+/=]+$/.test(str(x.img))) pics[guide + x.first] = x.img;
  }
  const boxes = Array.isArray(x.boxes) ? x.boxes : [];
  const last = says.length - 1;
  const box = Array.isArray(boxes[step]) && boxes[step].length === 4 && boxes[step].every(real) ? boxes[step] : null;
  if (box) fetchPic(guide, step);
  if (Array.isArray(boxes[step + 1])) fetchPic(guide, step + 1);
  const go = (to) => () => {
    step = Math.max(0, Math.min(last, to));
    whole = false;
    render();
    tell('On the RankTape guide "' + str(b.how_to) + '" the owner is at step ' + (step + 1) + ' of ' + says.length + ': ' + says[step].replace(/\*\*/g, '"'));
  };
  const img = pics[guide + step];
  mount(
    h('header', null, [h('h2', { text: str(b.how_to) }), says.length > 1 ? h('span', { class: 'quiet', text: step + 1 + ' of ' + says.length }) : null]),
    h('p', { class: 'doit', 'aria-live': 'polite' }, words(says[step])),
    box ? (img ? screen(img, box, says[step]) : h('div', { class: 'shot skeleton' })) : null,
    step === last && str(x.then) ? h('p', { class: 'quiet' }, words(x.then)) : null,
    str(b.who_may) ? h('p', { class: 'quiet', text: b.who_may }) : null,
    h('footer', null, [
      h('div', { class: 'chips' }, [
        says.length > 1 ? on(h('button', { type: 'button', class: 'chip', disabled: step === 0, text: 'Back' }), 'click', go(step - 1)) : null,
        says.length > 1 ? on(h('button', { type: 'button', class: 'chip', 'aria-pressed': step < last ? 'true' : undefined, disabled: step === last, text: 'Next' }), 'click', go(step + 1)) : null,
      ]),
      st.caps.openLinks && /^https?:\/\//.test(str(b.show_on_my_screen)) ? on(h('button', { type: 'button', class: 'solid', text: 'Show me on my screen' }), 'click', () => open(b.show_on_my_screen)) : null,
    ]),
  );
});
