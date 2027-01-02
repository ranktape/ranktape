import { useState, type CSSProperties } from 'react';
import { useData } from '../../api';
import { useApp } from '../../context';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { CopyPrompt } from './shared';
import { Lines } from '../../components/Lines';
import { InfoTip } from '../../components/ui';
import { BTN } from './trafficKit';
import { holePrompt, worth, type HoleNeed, type HoleView } from './unansweredAsk';

/**
 * Questions people type that no page standing there answers (aiwatch/unanswered.ts). One mark for each thing
 * the asker needs: full when some page says it, an empty ring when none does. The ring is what the owner can
 * fill.
 */
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : url);

function Mark({ need, i }: { need: HoleNeed; i: number }) {
  const said = need.by.length > 0;
  return (
    <span
      className="mark-in inline-block h-[13px] w-[13px] shrink-0 rounded-full sm:h-[14px] sm:w-[14px]"
      style={
        {
          '--i': i,
          background: said ? 'var(--prev)' : undefined,
          boxShadow: said ? undefined : 'inset 0 0 0 2.5px var(--d1)',
        } as CSSProperties
      }
    />
  );
}

/** One question, opened: everything its asker needs, and how many pages say it. */
function Needs({
  h,
  at,
  domain,
  cli,
  canEdit,
}: {
  h: HoleView;
  at: number;
  domain: string;
  cli: string;
  canEdit: boolean;
}) {
  return (
    <div className="fade-in px-2.5 pb-4 pt-1">
      <ul>
        {h.needs.map((n, k) => (
          <li
            key={n.ask}
            className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 py-1.5 text-[16px] leading-snug"
            title={n.by[0] ? `${hostOf(n.by[0].url)}: “${n.by[0].words}”` : undefined}
          >
            <span className="mt-[2px]">
              <Mark need={n} i={k} />
            </span>
            <span className={n.by.length ? 'text-muted' : 'font-medium'}>
              {k === 0 ? 'The question itself' : n.ask}
            </span>
            <span className={`tnum text-right ${n.by.length ? 'text-muted' : 'font-medium'}`}>
              {n.by.length ? `${n.by.length} of ${h.pages.length}` : 'nobody'}
            </span>
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className="mt-3">
          <CopyPrompt text={holePrompt(domain, cli, h)} id={`hole-${at}`} label="Write this page" className={BTN} />
        </div>
      )}
    </div>
  );
}

export function Unanswered({ domain, cli, canEdit }: { domain: string; cli: string; canEdit: boolean }) {
  const { base } = useApp();
  const q = useData<{ holes: HoleView[] }>(`${base}/unanswered`);
  useLiveEvent(base, 'unanswered', () => q.reload());
  const [open, setOpen] = useState<string | null>(null);
  const phone = usePhone();
  if (!q.data) return null;
  const holes = worth(q.data.holes);
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What nobody answers">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">What nobody answers</h2>
        <InfoTip>
          Questions people type, and what the pages that stand there leave out. A ring is something no page there says.
        </InfoTip>
        {canEdit && (
          <CopyPrompt
            primary={!holes.length}
            text={holePrompt(domain, cli)}
            id="holes"
            label={q.data.holes.length ? 'Look again' : 'Find them'}
            icon={phone && holes.length > 0}
            className="ml-auto"
          />
        )}
      </header>
      {holes.length > 0 ? (
        <Lines
          rows={holes}
          id={(h) => h.question}
          first={5}
          name={(h) => h.question}
          title={(h) => `Nobody says ${h.open} of ${h.needs.length} things the asker needs`}
          cols={[
            {
              key: 'needs',
              w: 130,
              phone: 92,
              get: (h) => (
                <span className="flex items-center gap-[6px]">
                  {h.needs.slice(0, 6).map((n, k) => (
                    <Mark key={n.ask} need={n} i={k} />
                  ))}
                </span>
              ),
            },
          ]}
          onOpen={(h) => setOpen(open === h.question ? null : h.question)}
          isOpen={(h) => open === h.question}
          body={(h) => <Needs h={h} at={holes.indexOf(h)} domain={domain} cli={cli} canEdit={canEdit} />}
        />
      ) : (
        q.data.holes.length > 0 && (
          <p className="py-4 text-center text-[16px] text-muted">All answered already. Try other subjects.</p>
        )
      )}
    </section>
  );
}
