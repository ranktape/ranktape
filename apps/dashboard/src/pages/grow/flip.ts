import { useLayoutEffect, useRef } from 'react';

export function useFlip<T extends HTMLElement>(when: string): [React.RefObject<T | null>, remember: () => void] {
  const box = useRef<T | null>(null);
  const was = useRef(new Map<string, DOMRect>());
  const look = () => {
    const seen = new Map<string, DOMRect>();
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-flip]') ?? [])
      seen.set(el.dataset.flip!, el.getBoundingClientRect());
    return seen;
  };
  useLayoutEffect(() => {
    const before = was.current;
    was.current = new Map();
    if (!before.size || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-flip]') ?? []) {
      const from = before.get(el.dataset.flip!);
      const to = el.getBoundingClientRect();
      const ease = { duration: 260, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' };
      if (!from) {
        el.animate(
          [
            { opacity: 0, transform: 'scale(0.92)' },
            { opacity: 1, transform: 'none' },
          ],
          { ...ease, duration: 180 },
        );
        continue;
      }
      const [dx, dy] = [from.left - to.left, from.top - to.top];
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const far = Math.abs(dy) > 20;
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)`, zIndex: far ? 2 : 0 },
          { transform: 'none', zIndex: far ? 2 : 0 },
        ],
        ease,
      );
    }
  }, [when]);
  return [box, () => void (was.current = look())];
}
