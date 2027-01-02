import { useState, type ReactNode } from 'react';
import { attempt, send, useData } from '../../api';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { Confirm, InfoTip } from '../../components/ui';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';

/**
 * What the owner told their AI in an interview (grow/interview.ts), in their own words, with a way to take
 * each back. Nothing stands here until there is an answer: the AI asks, the owner only reads.
 */
interface Told {
  id: string;
  ask: string;
  answer: string;
  page: string | null;
  at: number;
}

export function useTold(): ReactNode {
  const { base, site, canEdit, isDemo, isShare } = useApp();
  const may = !isDemo && !isShare;
  const q = useData<{ told: Told[] }>(may ? `${base}/grow/told` : null);
  const [going, setGoing] = useState<Told | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useLiveEvent<{ type: string }>(may ? base : null, 'grow', (e) => {
    if (e.type === 'told') q.reload();
  });
  const told = q.data?.told ?? [];
  if (!told.length) return null;
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" data-told aria-label="What you told your AI">
      <header className="mb-1 flex h-9 items-center gap-1">
        <h2 className="card-h">What you told your AI</h2>
        <InfoTip>In your words. The next page it writes uses them.</InfoTip>
      </header>
      <Lines
        rows={told}
        id={(t) => t.id}
        name={(t) => t.ask}
        wrap
        first={5}
        cols={[{ key: 'at', w: 74, phone: 0, get: (t) => timeAgo(t.at).replace(/ \d{4}$/, '') }]}
        onOpen={(t) => setOpen(open === t.id ? null : t.id)}
        isOpen={(t) => open === t.id}
        side={(t) =>
          canEdit && (
            <button
              type="button"
              onClick={() => setGoing(t)}
              aria-label={`Remove your answer to: ${t.ask}`}
              title="Remove"
              className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
            >
              <Icon name="trash" size={16} />
            </button>
          )
        }
        body={(t) => (
          <p className="fade-in max-w-[72ch] whitespace-pre-line px-1.5 pb-4 text-[16px] leading-relaxed text-ink-2 sm:px-2.5">
            {t.answer}
          </p>
        )}
      />
      <Confirm
        open={going !== null}
        onClose={() => setGoing(null)}
        title="Remove this answer?"
        confirmLabel="Remove"
        onConfirm={async () => {
          if (
            going &&
            (await attempt(() => send('DELETE', `${base}/grow/told/${encodeURIComponent(going.id)}`), 'Removed'))
          )
            q.reload();
        }}
      >
        Your AI won’t see it again. Pages of {site.domain} that already use it stay as they are.
      </Confirm>
    </section>
  );
}
