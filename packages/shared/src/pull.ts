/**
 * Pull the tape to say yes.
 *
 * Some answers matter more than others: letting an AI into your account, keeping your place in a line. A
 * button says yes to a stray click. This takes a hand that means it, and gives something back: the tape comes
 * out of the left edge with the answer printed on it, and lies there.
 *
 * One piece for three places (the dashboard, the approval page the server writes itself, the website), so it
 * feels the same everywhere. `pullTape` uses nothing from outside itself, because the server prints its
 * source into a page that loads no files. Nobody has to drag: Enter and Space pull it, a screen reader's
 * press does, and after a tap that didn't pull, a plain button to press appears under it. Where the answer is
 * a light one (joining a list), `tap` lets a press anywhere on it do the pulling.
 */

/**
 * What the piece is made of. `say` is what to do ("Pull to allow"), `word` is what the tape says once it is
 * out.
 */
export function pullHtml(o: { say: string; word: string; press?: string; id?: string }): string {
  const e = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<div class="pull"${o.id ? ` id="${e(o.id)}"` : ''}><div class="pull-track"><span class="pull-say" aria-hidden="true">${e(o.say)}</span><div class="pull-tape"><span class="pull-word" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>${e(o.word)}</span><button type="button" class="pull-hand" aria-label="${e(o.say.replace(/^pull to /i, '').replace(/^./, (c) => c.toUpperCase()))}"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 12h15M13 6l6 6-6 6"/></svg></button></div></div><button type="button" class="pull-press" hidden>${e(o.press ?? 'Or just press here')}</button></div>`;
}

export interface Pull {
  /** pull it from outside: someone pressed Enter in the field above it */
  go: () => void;
  /** the answer didn't go through: the tape goes back in, ready to be pulled again */
  back: () => void;
  stop: () => void;
}

/** Bring one to life. `pulled` runs once, when the tape is all the way out. */
export function pullTape(root: HTMLElement, pulled: () => void, o: { tap?: boolean } = {}): Pull {
  const track = root.querySelector<HTMLElement>('.pull-track')!;
  const hand = root.querySelector<HTMLElement>('.pull-hand')!;
  const press = root.querySelector<HTMLElement>('.pull-press');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let x = 0;
  let far = 0;
  let from: number | null = null;
  let speed = 0;
  let last = { x: 0, t: 0 };
  let letGo = -1000;
  let moved = false;
  let done = false;
  let frame = 0;

  const paint = () => track.style.setProperty('--pull-out', `${x.toFixed(1)}px`);
  const measure = () => {
    far = Math.max(1, track.clientWidth - hand.offsetWidth);
  };
  /** To `to` on a spring that never overshoots, starting at the speed the hand let go with. */
  const glide = (to: number, then?: () => void) => {
    cancelAnimationFrame(frame);
    if (calm) {
      x = to;
      paint();
      then?.();
      return;
    }
    const w = 20;
    const a = x - to;
    const b = speed * 1000 + w * a;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.max(0, (now - t0) / 1000);
      const left = (a + b * t) * Math.exp(-w * t);
      x = Math.min(far, Math.max(0, to + left));
      if ((Math.abs(left) < 0.5 && t > 0.05) || t > 1.2) {
        x = to;
        paint();
        then?.();
        return;
      }
      paint();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const finish = () => {
    if (done) return;
    done = true;
    root.dataset.done = '';
    if (press) press.hidden = true;
    navigator.vibrate?.(12);
    pulled();
  };
  const all = () => {
    if (done) return;
    measure();
    glide(far, finish);
  };

  const down = (e: PointerEvent) => {
    if (done || e.button > 0) return;
    cancelAnimationFrame(frame);
    measure();
    from = e.clientX - x;
    last = { x: e.clientX, t: e.timeStamp };
    speed = 0;
    moved = false;
    hand.setPointerCapture(e.pointerId);
    root.dataset.pulling = '';
  };
  const move = (e: PointerEvent) => {
    if (from === null || done) return;
    const dt = e.timeStamp - last.t;
    if (dt > 0) speed = speed * 0.4 + ((e.clientX - last.x) / dt) * 0.6;
    last = { x: e.clientX, t: e.timeStamp };
    x = Math.min(far, Math.max(0, e.clientX - from));
    if (x > 6) moved = true;
    paint();
    // All the way out: it catches there, no need to let go.
    if (x >= far - 1) {
      from = null;
      delete root.dataset.pulling;
      x = far;
      paint();
      finish();
    }
  };
  const up = (e: PointerEvent) => {
    if (from === null) return;
    from = null;
    letGo = e.timeStamp;
    delete root.dataset.pulling;
    if (done) return;
    // Where the hand was heading, not only where it let go: a quick flick is a yes too.
    if (e.type === 'pointerup' && x + speed * 140 > far * 0.72) {
      all();
      return;
    }
    if (!moved && o.tap && e.type === 'pointerup') {
      all();
      return;
    }
    if (!moved) {
      // A tap: show which way it goes, and offer a button to anyone who can't pull.
      if (press) press.hidden = false;
      speed = 0.9;
      root.dataset.hint = '';
    }
    glide(0);
  };
  // Enter, Space and a screen reader's press arrive as a click no pointer made.
  const click = (e: MouseEvent) => {
    if (e.detail === 0) all();
  };

  /** A press on the slot beside the tape. Not the click a browser adds when a pull is let go over the slot. */
  const beside = (e: MouseEvent) => {
    if (!hand.contains(e.target as Node) && e.timeStamp - letGo > 80) all();
  };

  if (o.tap) track.addEventListener('click', beside);
  hand.addEventListener('pointerdown', down);
  hand.addEventListener('pointermove', move);
  hand.addEventListener('pointerup', up);
  hand.addEventListener('pointercancel', up);
  hand.addEventListener('click', click);
  press?.addEventListener('click', all);
  return {
    go: all,
    back: () => {
      done = false;
      speed = 0;
      delete root.dataset.done;
      measure();
      glide(0);
    },
    stop: () => {
      cancelAnimationFrame(frame);
      track.removeEventListener('click', beside);
      hand.removeEventListener('pointerdown', down);
      hand.removeEventListener('pointermove', move);
      hand.removeEventListener('pointerup', up);
      hand.removeEventListener('pointercancel', up);
      hand.removeEventListener('click', click);
      press?.removeEventListener('click', all);
    },
  };
}

/**
 * How it looks: satin black tape with a folded corner that shows its green back. Whoever uses it can set
 * --pull-track (the slot it lies in), --pull-tape, --pull-on and --pull-fold.
 */
export const PULL_CSS = `
.pull-track{--pull-hand:60px;position:relative;height:60px;overflow:hidden;border-radius:16px;background:var(--pull-track,#f3f3f1);-webkit-user-select:none;user-select:none}
.pull-say{position:absolute;inset:0 16px 0 var(--pull-hand);display:grid;place-items:center;font-size:17px;font-weight:500;color:var(--pull-say,#565b58)}
.pull-tape{position:absolute;inset:0;border-radius:16px;background:var(--pull-tape,#0b0d0c);color:var(--pull-on,#fff);transform:translate3d(calc(var(--pull-out,0px) - 100% + var(--pull-hand)),0,0);will-change:transform}
.pull-tape::after{content:"";position:absolute;top:0;right:0;width:15px;height:15px;background:linear-gradient(45deg,var(--pull-fold,#12c96a) 50%,var(--pull-track,#f3f3f1) 50%);transition:width .16s,height .16s;pointer-events:none}
.pull[data-pulling] .pull-tape::after{width:20px;height:20px}
.pull-word{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:8px;font-size:17px;font-weight:600}
.pull svg{fill:none;stroke:currentColor;stroke-width:2.25;stroke-linecap:round;stroke-linejoin:round}
.pull-word svg{width:20px;height:20px;stroke-width:2.75;stroke-dasharray:24;stroke-dashoffset:24}
.pull[data-done] .pull-word svg{stroke-dashoffset:0;transition:stroke-dashoffset .28s cubic-bezier(.22,.8,.24,1)}
.pull-hand{position:absolute;top:0;right:0;display:grid;place-items:center;width:var(--pull-hand);height:100%;margin:0;padding:0;border:0;border-radius:16px;background:none;color:inherit;cursor:grab;touch-action:pan-y;-webkit-tap-highlight-color:transparent}
.pull[data-pulling] .pull-hand{cursor:grabbing}
.pull-hand svg{transition:opacity .16s;animation:pull-hint 2.8s cubic-bezier(.45,0,.55,1) infinite}
.pull[data-pulling] .pull-hand svg,.pull[data-hint] .pull-hand svg{animation:none}
.pull[data-done] .pull-hand{cursor:default}
.pull[data-done] .pull-hand svg{opacity:0;animation:none}
.pull-hand:focus{outline:none}
.pull-track:has(.pull-hand:focus-visible){box-shadow:0 0 0 2px var(--pull-ground,#fff),0 0 0 4px var(--pull-tape,#0b0d0c)}
.pull-press{display:block;margin:8px auto 0;padding:8px 12px;border:0;background:none;color:var(--pull-say,#565b58);font:inherit;font-size:16px;text-decoration:underline;text-underline-offset:4px;cursor:pointer}
.pull-press[hidden]{display:none}
@keyframes pull-hint{0%,64%,100%{transform:none}78%{transform:translateX(5px)}}
@media (prefers-reduced-motion:reduce){.pull-hand svg{animation:none}.pull[data-done] .pull-word svg,.pull-tape::after{transition:none}}
`.trim();
