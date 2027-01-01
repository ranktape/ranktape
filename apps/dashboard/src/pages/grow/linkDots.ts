export type DotKind = 'you' | 'both' | 'them';

export interface Dot {
  x: number;
  y: number;
  kind: DotKind;
}

const MOST = 260;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function perDot(total: number, most = MOST): number {
  if (total <= most) return 1;
  for (let ten = 1; ; ten *= 10) for (const n of [1, 2, 5]) if (total / (n * ten) <= most) return n * ten;
}

export function dotsOf(p: { yours: number; both: number; theirs: number }): { per: number; dots: Dot[]; size: number } {
  const per = perDot(p.yours + p.both + p.theirs);
  const count = (n: number) => (n > 0 ? Math.max(1, Math.round(n / per)) : 0);
  const kinds: DotKind[] = [
    ...Array<DotKind>(count(p.yours)).fill('you'),
    ...Array<DotKind>(count(p.both)).fill('both'),
    ...Array<DotKind>(count(p.theirs)).fill('them'),
  ];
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
