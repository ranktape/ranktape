import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PULL_CSS, pullHtml, pullTape, type Pull } from './pull';

/**
 * Just enough of a page to pull a tape on: a track 360 wide with a hand of 60, and time that we move
 * ourselves.
 */
type On = (e: Record<string, unknown>) => void;
class Part {
  dataset: Record<string, string> = {};
  hidden = true;
  clientWidth = 360;
  offsetWidth = 60;
  vars = new Map<string, string>();
  on = new Map<string, On>();
  style = { setProperty: (k: string, v: string) => void this.vars.set(k, v) };
  parts: Record<string, Part> = {};
  querySelector = (q: string) => this.parts[q] ?? null;
  addEventListener = (k: string, f: On) => void this.on.set(k, f);
  removeEventListener = (k: string) => void this.on.delete(k);
  setPointerCapture = () => {};
  contains = (x: unknown) => x === this;
}
let clock = 0;
let frames: Array<(t: number) => void> = [];
const run = (ms: number) => {
  for (const end = clock + ms; clock < end; ) {
    clock += 16;
    const now = frames;
    frames = [];
    for (const f of now) f(clock);
  }
};
const G = globalThis as unknown as Record<string, unknown>;
const kept: Record<string, unknown> = {};
let calm = false;
beforeAll(() => {
  for (const k of ['matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame']) kept[k] = G[k];
  kept.now = performance.now;
  G.matchMedia = () => ({ matches: calm });
  G.requestAnimationFrame = (f: (t: number) => void) => frames.push(f);
  G.cancelAnimationFrame = () => void (frames = []);
  performance.now = () => clock;
});
afterAll(() => {
  for (const k of ['matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame']) G[k] = kept[k];
  performance.now = kept.now as () => number;
});

function laid(make: typeof pullTape = pullTape, o?: { tap?: boolean }) {
  const root = new Part();
  const track = new Part();
  const hand = new Part();
  const press = new Part();
  root.parts = { '.pull-track': track, '.pull-hand': hand, '.pull-press': press };
  let times = 0;
  const pull: Pull = make(root as unknown as HTMLElement, () => times++, o);
  const at = () => Number.parseFloat(track.vars.get('--pull-out') ?? '0');
  const fire = (type: string, x: number, more: Record<string, unknown> = {}) =>
    hand.on.get(type)!({ type, clientX: x, timeStamp: clock, button: 0, pointerId: 1, detail: 1, ...more });
  /** Press the hand and drag it to `to` in `ms`, then let go. */
  const drag = (to: number, ms: number, letGo = true) => {
    fire('pointerdown', 30);
    const steps = Math.max(1, Math.round(ms / 16));
    for (let i = 1; i <= steps; i++) {
      clock += 16;
      fire('pointermove', 30 + (to * i) / steps);
    }
    if (letGo) fire('pointerup', 30 + to);
  };
  return { root, track, hand, press, pull, at, fire, drag, times: () => times };
}

describe('pull the tape to say yes', () => {
  test('all the way out is a yes, once, even before letting go', () => {
    const t = laid();
    t.drag(320, 400, false);
    expect(t.times()).toBe(1);
    expect(t.at()).toBe(300);
    expect('done' in t.root.dataset).toBe(true);
    t.fire('pointermove', 400);
    t.fire('pointerup', 400);
    run(1000);
    expect(t.times()).toBe(1);
  });

  test('let go too early: it goes back in and nothing was said', () => {
    const t = laid();
    t.drag(120, 900);
    run(1500);
    expect(t.times()).toBe(0);
    expect(t.at()).toBe(0);
    // It was pulled, so no hint is needed.
    expect(t.press.hidden).toBe(true);
  });

  test('a quick flick carries it to the end', () => {
    const t = laid();
    t.drag(140, 64);
    run(1500);
    expect(t.times()).toBe(1);
    expect(t.at()).toBe(300);
  });

  test('a tap never says yes: it shows the way and offers a button', () => {
    const t = laid();
    t.fire('pointerdown', 30);
    t.fire('pointerup', 30);
    let most = 0;
    for (let i = 0; i < 60; i++) {
      run(16);
      most = Math.max(most, t.at());
    }
    expect(t.times()).toBe(0);
    expect(most).toBeGreaterThan(8);
    expect(t.at()).toBe(0);
    expect(t.press.hidden).toBe(false);
    t.press.on.get('click')!({});
    run(1500);
    expect(t.times()).toBe(1);
  });

  test('a finger that turned into a scroll is not a yes', () => {
    const t = laid();
    t.fire('pointerdown', 30);
    clock += 16;
    t.fire('pointermove', 260);
    t.fire('pointercancel', 260);
    run(1500);
    expect(t.times()).toBe(0);
    expect(t.at()).toBe(0);
  });

  test('Enter, Space and a screen reader pull it; the click after a drag does not', () => {
    const t = laid();
    t.fire('click', 30, { detail: 1 });
    run(1500);
    expect(t.times()).toBe(0);
    t.fire('click', 0, { detail: 0 });
    run(1500);
    expect(t.times()).toBe(1);
  });

  test('for a light question a tap is enough: on the tape, on the slot beside it, or from the field above', () => {
    const tap = laid(pullTape, { tap: true });
    tap.fire('pointerdown', 30);
    tap.fire('pointerup', 30);
    run(1500);
    expect(tap.times()).toBe(1);
    expect(tap.at()).toBe(300);
    expect(tap.press.hidden).toBe(true);

    const slot = laid(pullTape, { tap: true });
    slot.track.on.get('click')!({ target: slot.track, timeStamp: clock });
    run(1500);
    expect(slot.times()).toBe(1);

    const enter = laid(pullTape, { tap: true });
    enter.pull.go();
    enter.pull.go();
    run(1500);
    expect(enter.times()).toBe(1);
  });

  test('and a pull that was let go too early is still a no, also when the browser adds a click', () => {
    const t = laid(pullTape, { tap: true });
    t.drag(120, 900);
    t.track.on.get('click')!({ target: t.track, timeStamp: clock });
    run(1500);
    expect(t.times()).toBe(0);
    expect(t.at()).toBe(0);
    // For the questions that matter, a press on the slot does nothing at all.
    expect(laid().track.on.has('click')).toBe(false);
  });

  test('when the answer did not go through, it can be pulled again', () => {
    const t = laid();
    t.drag(320, 400);
    t.pull.back();
    run(1500);
    expect(t.at()).toBe(0);
    expect('done' in t.root.dataset).toBe(false);
    t.drag(320, 400);
    expect(t.times()).toBe(2);
  });

  test('for people who asked for less motion it is there at once', () => {
    calm = true;
    const t = laid();
    t.fire('click', 0, { detail: 0 });
    expect(t.at()).toBe(300);
    expect(t.times()).toBe(1);
    calm = false;
  });

  test('its source works on its own, as the server prints it into a page', () => {
    const alone = new Function(`return (${pullTape.toString()})`)() as typeof pullTape;
    const t = laid(alone);
    t.drag(320, 400);
    expect(t.times()).toBe(1);
  });

  test('it only uses names of its own, so a page that has a --out of its own cannot pull it', () => {
    const names = new Set([...`${PULL_CSS}${pullTape.toString()}`.matchAll(/--[a-z][\w-]*/g)].map((m) => m[0]));
    expect([...names].filter((n) => !n.startsWith('--pull-'))).toEqual([]);
  });

  test('the words are safe to print, and the button is named for what it does', () => {
    const html = pullHtml({ say: 'Pull to allow', word: '<b>Yes</b>' });
    expect(html).toContain('aria-label="Allow"');
    expect(html).toContain('&lt;b&gt;Yes');
    expect(html).not.toContain('<b>Yes');
  });
});
