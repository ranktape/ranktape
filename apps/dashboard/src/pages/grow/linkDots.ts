/**
 * The disc of dots on Grow → Links: every site that links to you or to a rival, as a sunflower. You are its
 * heart, the sites that link to both come next, and the ones that link only to them are all around. A dot
 * stands for the same number of sites everywhere on the disc, and a kind with anybody in it always has a dot.
 */
export type DotKind = 'you' | 'both' | 'them';

export interface Dot {
  x: number;
  y: number;
  kind: DotKind;
}

const MOST = 260;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** The rounded number of sites one dot stands for: 1, 2, 5, 10, 20, 50… */
export function perDot(total: number, most = MOST): number {
  if (total <= most) return 1;
  for (let ten = 1; ; ten *= 10) for (const n of [1, 2, 5]) if (total / (n * ten) <= most) return n * ten;
}

/** Dots on a disc from -1 to 1, from the heart outward. */
export function dotsOf(p: { yours: number; both: number; theirs: number }): { per: number; dots: Dot[]; size: number } {
  const per = perDot(p.yours + p.both + p.theirs);
  const count = (n: number) => (n > 0 ? Math.max(1, Math.round(n / per)) : 0);
  const kinds: DotKind[] = [
    ...Array<DotKind>(count(p.yours)).fill('you'),
    ...Array<DotKind>(count(p.both)).fill('both'),
    ...Array<DotKind>(count(p.theirs)).fill('them'),
  ];
  // A few dots stay a small bunch: ten sites must not look like a crowd.
  const room = Math.sqrt(Math.max(kinds.length, 60));
  return {
    per,
    size: 0.62 / room,
    dots: kinds.map((kind, i) => {
      const r = (Math.sqrt(i + 0.5) / room) * 0.96;
      return { x: r * Math.cos(i * GOLDEN), y: r * Math.sin(i * GOLDEN), kind };
    }),
  };
}
