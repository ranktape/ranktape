import { signOf } from '../columns';
import { compact } from '../format';

export function Sign({
  now,
  before,
  sure = true,
  format = compact,
  than,
  upIsGood = true,
  points = false,
  as,
  tone,
  small = false,
}: {
  now: number | undefined;
  before: number | null | undefined;
  sure?: boolean;
  format?: (n: number) => string;
  than?: string;
  upIsGood?: boolean;
  points?: boolean;
  as?: number;
  tone?: 'good' | 'bad' | 'same';
  small?: boolean;
}) {
  if (now === undefined || before === null || before === undefined) return null;
  const by = as ?? Math.round((now - before) * 10) / 10;
  const { way, says } =
    as !== undefined || points
      ? {
          way: by > 0 ? ('up' as const) : by < 0 ? ('down' as const) : ('same' as const),
          says: by
            ? `${by > 0 ? '+' : '−'}${as === undefined || !Number.isInteger(by) ? Math.abs(by).toFixed(1) : compact(Math.abs(by))}`
            : '=',
        }
      : signOf(now, before, format);
  const quiet = !sure && way !== 'same' ? '. No bigger than the usual ups and downs' : '';
  return (
    <span
      className="sign tnum"
      data-tone={way === 'same' ? 'same' : (tone ?? ((way === 'up') === upIsGood ? 'good' : 'bad'))}
      data-sure={(sure && way !== 'same') || undefined}
      data-small={small || undefined}
      title={than && `${as === undefined ? `${points ? before.toFixed(1) : format(before)} ` : ''}${than}${quiet}`}
    >
      {says}
    </span>
  );
}
