import { MARK, WORDMARK } from '@ranktape/shared';
import type { Me } from '../api';
import { Field, Select } from './ui';

/** The mark: an R folded from one strip of tape, its two sides in two colours. `size` is its height. */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size * MARK.wide} height={size} viewBox={MARK.box} aria-hidden className="shrink-0">
      <path fill="var(--ink)" d={MARK.front} />
      <path fill="var(--brand)" d={MARK.bowl} />
    </svg>
  );
}

/**
 * The name, drawn. `quiet` takes the text's colour for both sides, the bowl a shade lighter: a watermark, not
 * a sign. `wakes`: on the screens of the app our name keeps out of the way, pale until the cursor is on it.
 */
export function Logo({ size = 24, quiet, wakes }: { size?: number; quiet?: boolean; wakes?: boolean }) {
  return (
    <svg
      width={size * WORDMARK.wide}
      height={size}
      viewBox={WORDMARK.box}
      role="img"
      aria-label="RankTape"
      className={`shrink-0 ${wakes ? 'logo-wakes' : ''}`}
    >
      <path fill={quiet ? 'currentColor' : 'var(--ink)'} d={WORDMARK.front} />
      <path fill={quiet ? 'currentColor' : 'var(--brand)'} opacity={quiet ? 0.78 : undefined} d={WORDMARK.bowl} />
    </svg>
  );
}

/** Workspace picker used when adding a site (people can belong to several). */
export function TeamSelect({ me, value, onChange }: { me: Me | null; value: string; onChange: (id: string) => void }) {
  const teams = (me?.teams ?? []).filter((t) => t.role === 'owner' || t.role === 'admin');
  if (teams.length < 2) return null;
  return (
    <Field label="Workspace">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
