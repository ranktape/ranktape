import { claimOf } from '@ranktape/engine/rulebook';
import { Icon } from './icons';

const GRADE_WORD = {
  A: 'Said by the company itself',
  B: 'Shown by our results',
  C: 'Said by many experts',
  D: 'Wrong',
} as const;

/**
 * No source, no sentence: why this matters, from the page it comes from, with its exact words a press away. A
 * text fragment link (#:~:text=) opens the page scrolled to the quote in Chrome, Edge and Safari; others open
 * the page.
 */
export function WhySource({ ids }: { ids: string[] }) {
  const claims = ids.map(claimOf).filter((c) => c && c.grade !== 'D');
  if (!claims.length) return null;
  return (
    <ul className="space-y-1.5">
      {claims.slice(0, 2).map((c) => (
        <li key={c!.id} className="flex gap-2 text-[15px] text-ink-2">
          <Icon name="check" size={13} className="mt-[4px] shrink-0 text-[var(--d1)]" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {c!.says}{' '}
            <a
              href={`${c!.source.url}#:~:text=${encodeURIComponent(c!.quote.split(/\s+/).slice(0, 8).join(' '))}`}
              target="_blank"
              rel="noreferrer noopener"
              className="text-muted underline decoration-dotted underline-offset-2 hover:text-ink"
              title={`“${c!.quote}” — ${GRADE_WORD[c!.grade]}, read ${c!.checked}`}
            >
              {c!.source.publisher}
            </a>
          </span>
        </li>
      ))}
    </ul>
  );
}
