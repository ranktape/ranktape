/**
 * The picture under the sign-in form: the web as a mountain of ice needles, before the sun is up. Its land is
 * in packages/shared/src/land.
 *
 * It says two true things. On the top stands what Google is doing today, and while Google is changing its
 * rankings a wave runs over the mountain now and then. On the plain in front stands your own needle, once we
 * know your website. The moment you are in, the sun comes out and it grows.
 */
import { seenAt, type Camera } from '@ranktape/shared/src/land/camera';
import { Land } from '@ranktape/shared/src/land/land';
import { theMountain } from '@ranktape/shared/src/land/terrain';

export interface Dawn {
  /** the website behind the address being typed, "You" for somebody new, or nothing */
  name: (words: string) => void;
  /** Google is changing its rankings today */
  moves: (on: boolean) => void;
  /** they are in */
  win: () => void;
  stop: () => void;
}

const WIDE: Camera = { at: [0, 12, 8], far: 100, down: 14, side: -20, wide: 46 };
const NARROW: Camera = { at: [-2, 11, 18], far: 120, down: 16, side: -14, wide: 44 };
/**
 * Left free over the peak, for the words that stand on it, and under your needle, for the links at the foot
 * of the page.
 */
const [ABOVE, BELOW] = [92, 62];
const [ABOVE_PHONE, BELOW_PHONE] = [52, 96];

/** `top` and `me`: the two labels, which this keeps on their needles. Null where the browser can't draw it. */
export function dawn(
  canvas: HTMLCanvasElement,
  { top, me }: { top: HTMLElement; me: HTMLElement },
  still = false,
): Dawn | null {
  const phone = canvas.clientWidth < 720;
  const shape = theMountain(phone, phone ? 0.72 : 0.78);
  const summit = shape.spot(1);
  const plain = shape.near(phone ? -9 : -25, phone ? 37 : 42);
  /**
   * The form takes the room it needs, so the picture is not always as tall. The camera steps back until all
   * of it fits, from the words on the peak to the foot of your needle.
   */
  const view = (c: Camera, nearer = 1): Camera => {
    const size = [canvas.clientWidth, canvas.clientHeight] as const;
    const [above, below] = phone ? [ABOVE_PHONE, BELOW_PHONE] : [ABOVE, BELOW];
    const tall = (far: number) =>
      seenAt({ ...c, far }, size, [plain.x, 0, plain.z])[1] -
      seenAt({ ...c, far }, size, [summit.x, summit.h, summit.z])[1];
    let [a, b] = [60, 400];
    for (let i = 0; i < 14; i++) {
      const m = (a + b) / 2;
      if (tall(m) > size[1] - above - below) a = m;
      else b = m;
    }
    const at = { ...c, far: b * nearer };
    const [x, y] = seenAt(at, size, [summit.x, summit.h, summit.z]);
    return { ...at, shift: [0.5 - x / size[0], (y - above) / size[1]] };
  };
  const from = phone ? NARROW : WIDE;
  let land: Land;
  try {
    land = new Land(canvas, shape, view(from), { phone, still });
  } catch (e) {
    console.info('[sign in] no 3D here:', e instanceof Error ? e.message : e);
    return null;
  }
  let named = false;
  let won = false;
  let waves = 0;

  land.onDraw = () => {
    const put = (el: HTMLElement, x: number, h: number, z: number) => {
      const [px, py] = land.where(x, h, z);
      el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
    };
    put(top, summit.x, summit.h + 0.8, summit.z);
    put(me, plain.x, land.height + 0.6, plain.z);
  };
  land.mist = 0.5;
  land.shine(-78, 8);
  if (!still) land.stand(view({ ...from, down: from.down + 4 }, 1.12));
  land.aim(view(from), 3200);

  const size = new ResizeObserver(() => {
    land.size();
    land.aim(view(from, won ? 0.96 : 1), 500);
  });
  size.observe(canvas);
  const seen = () => land.visible(!document.hidden);
  document.addEventListener('visibilitychange', seen);
  const under = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    land.point(e.clientY > r.top ? [e.clientX - r.left, e.clientY - r.top] : null);
  };
  const mouse = matchMedia('(hover: hover)').matches;
  if (mouse) addEventListener('pointermove', under, { passive: true });
  land.visible(true);

  return {
    name(words) {
      if (won) return;
      me.dataset.on = words ? 'true' : 'false';
      if (words && !named) {
        land.you({ x: plain.x, z: plain.z, h: 4 });
        land.wave(plain.x, plain.z, 1.4);
      } else if (!words && named) land.you(null);
      named = Boolean(words);
    },
    moves(on) {
      clearInterval(waves);
      if (!on || still) return;
      const once = () => !document.hidden && land.wave(summit.x, summit.z, 2.2);
      once();
      waves = window.setInterval(once, 5200);
    },
    win() {
      won = true;
      land.shine(52, 24, 1500);
      land.you({ x: plain.x, z: plain.z, h: 15 });
      land.wave(plain.x, plain.z, 3);
      land.aim(view(from, 0.96), 1500);
    },
    stop() {
      clearInterval(waves);
      size.disconnect();
      document.removeEventListener('visibilitychange', seen);
      if (mouse) removeEventListener('pointermove', under);
      land.destroy();
    },
  };
}
