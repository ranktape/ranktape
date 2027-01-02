/**
 * The way up: your icon hops from step to step until it stands on yours. It is a child of its own step, so it
 * stands right without any of this, and stays right when the window changes.
 */
const HOP = 230;
const OVER = 16;

export function climb(
  stairs: HTMLElement,
  you: HTMLElement,
  from: number,
  to: number,
  still: boolean,
): (() => void) | undefined {
  if (still || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const blocks = [...stairs.querySelectorAll<HTMLElement>('.stair-block')];
  let moving: Animation | undefined;
  // Not before somebody can see it.
  const seen = new IntersectionObserver(
    (e) => {
      if (!e.at(-1)!.isIntersecting) return;
      seen.disconnect();
      const box = (i: number) => blocks[i]!.getBoundingClientRect();
      const end = box(to);
      const at = (i: number): [number, number] => [box(i).left - end.left, box(i).top - end.top];
      const frames: Keyframe[] = [];
      const hops = to - from;
      for (let i = from; i <= to; i++) {
        const [x, y] = at(i);
        const k = (i - from) / hops;
        frames.push({ offset: k, transform: `translate(${x}px, ${y}px)`, easing: 'cubic-bezier(0.2, 0.7, 0.4, 1)' });
        if (i === to) break;
        const [nx, ny] = at(i + 1);
        frames.push({
          offset: k + 0.55 / hops,
          transform: `translate(${x + (nx - x) * 0.6}px, ${Math.min(y, ny) - OVER}px)`,
          easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)',
        });
      }
      moving = you.animate(frames, { duration: HOP * hops, delay: 420, fill: 'backwards' });
    },
    { threshold: 0.35 },
  );
  seen.observe(stairs);
  return () => {
    seen.disconnect();
    moving?.cancel();
  };
}
