import { useId } from 'react';

/** The last 30 days as one soft line. Grey and flat when nobody came. */
export function Spark({ days, height = 72 }: { days: number[]; height?: number }) {
  const id = useId().replace(/:/g, '');
  const W = 300;
  const H = height;
  const n = days.length;
  const max = Math.max(1, ...days);
  const quiet = !days.some((v) => v > 0);
  if (n < 2) return <div style={{ height }} />;
  const pts = days.map((v, k) => [(k / (n - 1)) * W, H - 3 - (v / max) * (H - 10)] as [number, number]);
  const line = monotonePath(pts);
  const color = quiet ? 'var(--axis)' : 'var(--d1)';
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="t-reveal block w-full overflow-visible"
      style={{ height }}
      aria-hidden
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity={quiet ? 0 : 0.2} />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {!quiet && <path d={`${line} L${W},${H} L0,${H} Z`} fill={`url(#${id})`} />}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** A smooth line through the points that never swings past them (monotone cubic). */
export function monotonePath(p: Array<[number, number]>): string {
  const n = p.length;
  if (n < 2) return '';
  const dx: number[] = [];
  const m: number[] = [];
  for (let k = 0; k < n - 1; k++) {
    dx[k] = p[k + 1]![0] - p[k]![0];
    m[k] = (p[k + 1]![1] - p[k]![1]) / (dx[k] || 1);
  }
  const t: number[] = [m[0]!];
  for (let k = 1; k < n - 1; k++) t[k] = m[k - 1]! * m[k]! <= 0 ? 0 : (m[k - 1]! + m[k]!) / 2;
  t[n - 1] = m[n - 2]!;
  for (let k = 0; k < n - 1; k++) {
    if (m[k] === 0) {
      t[k] = 0;
      t[k + 1] = 0;
      continue;
    }
    const a = t[k]! / m[k]!;
    const b = t[k + 1]! / m[k]!;
    const s = a * a + b * b;
    if (s > 9) {
      const f = 3 / Math.sqrt(s);
      t[k] = f * a * m[k]!;
      t[k + 1] = f * b * m[k]!;
    }
  }
  let d = `M${p[0]![0].toFixed(1)},${p[0]![1].toFixed(1)}`;
  for (let k = 0; k < n - 1; k++) {
    const h = dx[k]! / 3;
    const [x0, y0] = p[k]!;
    const [x1, y1] = p[k + 1]!;
    d += ` C${(x0 + h).toFixed(1)},${(y0 + t[k]! * h).toFixed(1)} ${(x1 - h).toFixed(1)},${(y1 - t[k + 1]! * h).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}
