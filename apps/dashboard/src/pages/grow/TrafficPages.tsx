import { useMemo, useState, type ReactNode } from 'react';
import { aiLine, stageLabel } from '@ranktape/engine/pagewords';
import { Icon } from '../../components/icons';
import { askForOne, askForSeveral } from './pagesAsk';
import { CopyPrompt } from './shared';
import { BTN, BTN_QUIET, Chevron, PagePath, ShowAll } from './trafficKit';
import type { LadderRow, PageSaid, TrafficView } from './trafficTypes';

/**
 * The pages behind one step of "Where pages stop". A row is a page, where it stands in a few words, and its
 * numbers.
 */

const GOOGLE_SAYS: Record<string, string> = {
  listed: 'Listed',
  passed: 'Read, left out',
  waiting: 'Not opened',
  unknown: 'Unknown to it',
  moved: 'Moved',
  hidden: 'Hidden',
};

function Opened({
  v,
  row,
  said,
  canEdit,
}: {
  v: TrafficView;
  row: LadderRow;
  said: PageSaid | undefined;
  canEdit: boolean;
}) {
  // Only when there is news: "no AI read it" under every page would be words for nothing.
  const ai = said && ((said.aiReads ?? 0) > 0 || said.fromAi > 0) ? aiLine(said) : null;
  const ask = row.link && row.state !== 'listed';
  return (
    <div className="fade-in px-3 pb-5 pt-1.5">
      {said ? (
        <>
          <p className="max-w-[62ch] text-[17px] leading-relaxed text-ink-2">{said.why}</p>
          <p className="mt-2 max-w-[62ch] text-[17px] font-medium leading-relaxed">{said.next}</p>
          {ai && (
            <p className="mt-3 flex items-start gap-2 text-[17px] leading-snug text-muted">
              <Icon name="ai" size={16} className="mt-[3px] shrink-0" />
              {ai}
            </p>
          )}
        </>
      ) : (
        <p className="text-[17px] text-muted">
          {row.state
            ? `Google: ${GOOGLE_SAYS[row.state]?.toLowerCase() ?? row.state}.`
            : 'Nothing measured about this page yet.'}
        </p>
      )}
      {((canEdit && said && said.who !== 'none') || ask) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {canEdit && said && said.who !== 'none' && (
            <CopyPrompt
              text={askForOne(v.domain, v.cli, said)}
              id={`page:${row.page}`}
              label="Give it to my AI"
              className={BTN}
            />
          )}
          {ask && (
            <a className={BTN_QUIET} href={row.link} target="_blank" rel="noreferrer">
              Open in Search Console
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function PageRows({
  v,
  rows,
  heading,
  canEdit,
}: {
  v: TrafficView;
  rows: LadderRow[];
  heading: ReactNode;
  canEdit: boolean;
}) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const plan = useMemo(
    () => new Map((v.pagePlan?.pages ?? []).map((p, i) => [p.page, { said: p, at: i }])),
    [v.pagePlan],
  );
  const sorted = useMemo(
    () => [...rows].sort((a, b) => (plan.get(a.page)?.at ?? 1e9) - (plan.get(b.page)?.at ?? 1e9)),
    [rows, plan],
  );
  const todo = useMemo(
    () =>
      sorted.flatMap((r) => {
        const said = plan.get(r.page)?.said;
        return said && said.who !== 'none' ? [said] : [];
      }),
    [sorted, plan],
  );
  const shown = all ? sorted : sorted.slice(0, 8);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[240px] text-[20px] font-medium">{heading}</div>
        {canEdit && todo.length > 0 && (
          <CopyPrompt
            text={askForSeveral(v.domain, v.cli, todo)}
            id="pages-here"
            label={todo.length === 1 ? 'Give it to my AI' : 'Give them to my AI'}
            className={BTN}
          />
        )}
      </div>
      {sorted.length > 0 && (
        <div className="-mx-3 mt-3">
          <div className="flex items-center gap-3 px-3 pb-1.5 text-[16px] font-medium text-muted">
            <span className="min-w-0 flex-1">Page</span>
            <span className="w-[48px] text-right">Place</span>
            <span className="w-[62px] text-right">Shown</span>
            <span aria-hidden className="w-[18px]" />
          </div>
          <ul>
            {shown.map((r) => {
              const said = plan.get(r.page)?.said;
              const stands = said ? stageLabel(said.stage) : r.state ? GOOGLE_SAYS[r.state] : '';
              const isOpen = open === r.page;
              return (
                <li key={r.page}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpen(isOpen ? null : r.page)}
                    className={`press flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left hover:bg-hover ${isOpen ? 'bg-hover' : ''}`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-x-4 sm:flex-row sm:items-baseline">
                      <PagePath page={r.page} className="min-w-0 text-[17px] font-medium sm:flex-1" />
                      {stands && (
                        <span className="truncate text-[16px] text-muted sm:w-[190px] sm:shrink-0 sm:text-[17px]">
                          {stands}
                        </span>
                      )}
                    </span>
                    <span className="tnum w-[48px] shrink-0 text-right text-[17px]">
                      {r.position === null ? '–' : Math.round(r.position)}
                    </span>
                    <span className="tnum w-[62px] shrink-0 text-right text-[17px]">
                      {r.impressions ? r.impressions.toLocaleString('en-US') : '–'}
                    </span>
                    <Chevron open={isOpen} />
                  </button>
                  {isOpen && <Opened v={v} row={r} said={said} canEdit={canEdit} />}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {sorted.length > shown.length && <ShowAll n={sorted.length} onClick={() => setAll(true)} />}
    </>
  );
}
