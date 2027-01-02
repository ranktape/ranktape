/**
 * Google's first ten, before anyone has looked: nine quiet lines, and yours on its way up. A picture of what
 * will be here, never a promise.
 */
const WIDTHS = [74, 88, 62, 80, 70, 92, 58, 84, 66];

export function Ladder({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden className={`ladder ${className}`}>
      {WIDTHS.map((w, i) => (
        <i key={i} style={{ width: `${w}%`, top: `${(i < 2 ? i : i + 1) * 10}%` }} />
      ))}
      <b>
        <span>You</span>
      </b>
    </div>
  );
}
