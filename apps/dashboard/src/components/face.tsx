import { memo } from 'react';
import { faceInner } from '@ranktape/shared/src/face';
import { DimIcon } from './logos';

/**
 * Each visitor's face, by their anonymous id (packages/shared/src/face.ts), as a round picture `size` pixels
 * wide.
 */
export const Face = memo(function Face({
  seed,
  size = 40,
  className = '',
}: {
  seed: string;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={`block shrink-0 rounded-full ${className}`}
      aria-hidden
      dangerouslySetInnerHTML={{ __html: faceInner(seed) }}
    />
  );
});

/** A face with where they came from in its corner (the source's logo on a white disc). */
export function FaceBadge({
  seed,
  source,
  size = 40,
  paid = false,
}: {
  seed: string;
  source: string;
  size?: number;
  paid?: boolean;
}) {
  const b = Math.max(16, Math.round(size * 0.44));
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <Face seed={seed} size={size} className={paid ? 'ring-2 ring-ink' : ''} />
      <span
        className="absolute -bottom-1 -right-1 grid place-items-center rounded-full bg-white shadow-[0_0_0_2px_var(--surface)]"
        style={{ width: b, height: b, ['--ink' as string]: '#0b0d0c' }}
      >
        <DimIcon dim="source" value={source} size={Math.round(b * 0.62)} />
      </span>
    </span>
  );
}
