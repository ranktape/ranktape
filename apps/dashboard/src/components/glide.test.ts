import { afterAll, describe, expect, test } from 'bun:test';
import { at, boxFor, inverted, walkKeys } from './glide';

/** Where a box ends up on screen when an element of size `size` is given `transform` with its origin at 0 0. */
function drawn(transform: string, size: { w: number; h: number }) {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)(?: scale\(([\d.]+), ([\d.]+)\))?/.exec(transform)!;
  const sx = m[3] ? Number(m[3]) : 1;
  const sy = m[4] ? Number(m[4]) : 1;
  return { x: Number(m[1]), y: Number(m[2]), w: size.w * sx, h: size.h * sy };
}

describe('the mark that moves to the chosen tab', () => {
  const tab = { offsetLeft: 120, offsetTop: 4, offsetWidth: 96, offsetHeight: 38 };

  test('a tile covers the chosen one exactly', () => {
    expect(boxFor(tab, 'tile')).toEqual({ x: 120, y: 4, w: 96, h: 38 });
  });

  test('a line sits under the word only, not under the padding around it, 2px tall near the bottom', () => {
    const word = { offsetLeft: 14, offsetWidth: 68 };
    expect(boxFor(tab, 'line', word)).toEqual({ x: 134, y: 4 + 38 - 5 - 2, w: 68, h: 2 });
  });

  test('a line under a tab without its own word spans the tab', () => {
    expect(boxFor(tab, 'line')).toMatchObject({ x: 120, w: 96 });
  });

  test('the first frame of a move draws the mark exactly where it was seen, at its new size', () => {
    // Seen halfway through a move (a second press), the mark is 80px wide at x=200; the new tab is 120px
    // wide.
    const seen = { x: 200, y: 4, w: 80, h: 38 };
    const to = { x: 400, y: 4, w: 120, h: 38 };
    const first = drawn(inverted(seen, to), to);
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(first[k] - seen[k])).toBeLessThan(0.01);
    // and the move ends on the tab, at scale 1
    expect(drawn(at(to), to)).toEqual(to);
  });

  test('nothing is divided by zero for a box with no size', () => {
    expect(inverted({ x: 1, y: 2, w: 10, h: 2 }, { x: 0, y: 0, w: 0, h: 0 })).toBe('translate(1px, 2px) scale(1, 1)');
  });
});

describe('arrow keys walk the row', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'document');
  // A stand-in page left behind would make the files after this one think they run in a browser.
  afterAll(() => {
    if (real) Object.defineProperty(globalThis, 'document', real);
    else delete (globalThis as { document?: unknown }).document;
  });

  /** A row of buttons, as walkKeys sees it: offsetWidth > 0 means shown. */
  function row(n: number, focused: number, hidden: number[] = []) {
    const buttons: Array<{ i: number; offsetWidth: number; focus: () => void }> = Array.from({ length: n }, (_, i) => ({
      i,
      offsetWidth: hidden.includes(i) ? 0 : 50,
      focus: () => {},
    }));
    let now = buttons[focused];
    for (const b of buttons) b.focus = () => void (now = b);
    (globalThis as { document?: unknown }).document = {
      get activeElement() {
        return now;
      },
    };
    const currentTarget = { querySelectorAll: () => buttons } as unknown as HTMLElement;
    const press = (key: string) => {
      let stopped = false;
      walkKeys({ key, currentTarget, preventDefault: () => void (stopped = true) }, 'button');
      return { at: now?.i, stopped };
    };
    return press;
  }

  test('right and left move by one and wrap around', () => {
    const press = row(4, 3);
    expect(press('ArrowRight')).toEqual({ at: 0, stopped: true });
    expect(press('ArrowLeft')).toEqual({ at: 3, stopped: true });
  });

  test('Home and End go to the ends; other keys are left alone', () => {
    const press = row(5, 2);
    expect(press('End').at).toBe(4);
    expect(press('Home').at).toBe(0);
    expect(press('a')).toEqual({ at: 0, stopped: false });
  });

  test('a hidden one is skipped', () => {
    const press = row(4, 0, [1]);
    expect(press('ArrowRight').at).toBe(2);
  });
});
