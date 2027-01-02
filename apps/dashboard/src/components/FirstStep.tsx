import { useEffect, useState } from 'react';
import { answered, LAUNCHES, openAsks, stepFor } from '@ranktape/shared/src/launches';
import type { FirstPage } from '@ranktape/shared/src/rewind';
import { useData } from '../api';
import { useApp } from '../context';
import { useLiveEvent } from '../live';
import { navigate } from '../router';
import { Icon } from './icons';

const HIGH = Math.max(...LAUNCHES.steps.map((s) => s.grew));
const go = () => navigate({ view: 'grow', params: { tab: 'rewind' } });

/**
 * Something about their own site for a new owner, before anybody has come: how many of a stranger's questions
 * the first page answers, and the one to answer next. A small copy of the stairs on Rewind
 * (pages/grow/Stairs.tsx).
 */
export default function FirstStep() {
  const { base } = useApp();
  const more = (
    <Icon
      name="chevronRight"
      size={18}
      className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
    />
  );
  const [every, setEvery] = useState<number | undefined>(3000);
  const q = useData<{ front: FirstPage }>(`${base}/rewind/front`, every);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => m.type === 'rewind' && q.reload());
  const front = q.data?.front;
  const known = front !== undefined && front.is !== 'reading';
  useEffect(() => {
    if (known) setEvery(undefined);
  }, [known]);

  // Nothing of it can be read: what others had is still worth a look.
  if (q.error || (known && front.is !== 'read'))
    return (
      <button
        type="button"
        onClick={go}
        className="card press group flex w-full items-center gap-4 p-6 text-left hover:bg-hover"
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-[var(--sunken)]" aria-hidden>
          <Icon name="rewind" size={22} />
        </span>
        <span className="min-w-0 flex-1 text-[18px] font-semibold leading-snug tracking-[-0.015em]">
          See what others had when they were as new as you
        </span>
        {more}
      </button>
    );

  const n = known ? answered(front) : 0;
  const mine = stepFor(n);
  const next = known ? openAsks(front)[0] : undefined;
  return (
    <button type="button" onClick={go} className="card press group block w-full p-6 text-left hover:bg-hover">
      <span className="block text-balance text-[20px] font-semibold leading-snug tracking-[-0.015em]">
        {!known
          ? 'Reading your first page'
          : n === 0
            ? 'Your first page answers none of a visitor’s questions'
            : `Your first page answers ${n === 1 ? 'one question of a visitor' : `${n} of a visitor’s questions`}`}
      </span>
      <span
        className="mt-4 grid h-14 items-end gap-1"
        style={{ gridTemplateColumns: `repeat(${LAUNCHES.steps.length}, minmax(0, 1fr))` }}
        aria-hidden
      >
        {LAUNCHES.steps.map((s, i) => (
          <i
            key={i}
            className="rounded-b-[2px] rounded-t-[5px] transition-colors duration-300"
            style={{
              height: `${(s.grew / HIGH) * 100}%`,
              background: !known || i > mine ? 'var(--s1-bar)' : i === mine ? 'var(--d1)' : 'var(--d1-soft)',
            }}
          />
        ))}
      </span>
      <span className="mt-4 flex items-center gap-3 text-[16px]">
        <span className="min-w-0 flex-1 text-muted">
          {next ? (
            <>
              Answer next: <b className="font-medium text-ink">{next.asks}</b>
            </>
          ) : (
            'It takes a few seconds'
          )}
        </span>
        {more}
      </span>
    </button>
  );
}
