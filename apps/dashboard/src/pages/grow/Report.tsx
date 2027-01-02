import { useEffect, useState } from 'react';
import {
  type ClientReport,
  type ReportFacts,
  type ReportPart,
  type ReportReplies,
  type ReportStep,
  type ReportWords,
} from '@ranktape/shared/src/clientReport';
const PLANS = { business: { name: 'RankTape' } };
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { plural, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { setParam, useRoute } from '../../router';
import { Icon } from '../../components/icons';
import { SiteIcon } from '../../components/logos';
import { ReportView } from '../../components/ReportView';
import { Button, Confirm, Modal, Seg, Spinner, Toggle, useCopy } from '../../components/ui';
import { BTN_ICON, BTN_QUIET } from './trafficKit';

/**
 * Client report: pick a month, write a line on the page itself, take the link. The page below is exactly what
 * the client opens; what is left out here is not in their page at all.
 */

interface Card {
  id: string;
  period: string;
  title: string;
  link: string;
  made_at: number;
  sent_at: number | null;
  opens: number;
  last_open_at: number | null;
  yes: number;
  steps: number;
  says: number;
}
interface Whole extends Card {
  facts: ReportFacts | null;
  words: ReportWords;
  replies: ReportReplies;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const periodLabel = (p: string) => (p === '28d' ? 'Last 28 days' : MONTHS[Number(p.slice(5, 7)) - 1]!);

/** What the client did with it, in a few words. */
function reportState(r: Pick<Card, 'sent_at' | 'opens' | 'last_open_at' | 'yes' | 'steps' | 'says'>): string {
  const said = [
    r.yes ? `said go ahead to ${r.yes} of ${r.steps}` : '',
    r.says ? `wrote ${plural(r.says, 'message')}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  if (r.opens)
    return `Opened ${r.opens === 1 ? 'once' : `${r.opens} times`}, last ${timeAgo(r.last_open_at)}${said ? ` · ${said}` : ''}`;
  return r.sent_at ? `Link taken ${timeAgo(r.sent_at)}, not opened yet` : 'Not sent yet';
}

function From({
  words,
  ownName,
  onSave,
}: {
  words: ReportWords;
  ownName: boolean;
  onSave: (w: Pick<ReportWords, 'by' | 'hide'>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(words.by.name);
  const [site, setSite] = useState(words.by.site);
  const [made, setMade] = useState(!ownName || !words.hide.includes('made'));
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Who is it from?"
        className={`${BTN_QUIET} -ml-3 min-w-0 sm:ml-0`}
      >
        {words.by.site ? <SiteIcon domain={words.by.site} size={18} /> : <Icon name="user" size={17} />}{' '}
        <span className="truncate max-sm:sr-only">{words.by.name || 'Your name on it'}</span>
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Who is it from?" width={420}>
        <div className="space-y-3">
          <input
            aria-label="Name"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            placeholder="North Studio"
            className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
          />
          <input
            aria-label="Website"
            value={site}
            maxLength={100}
            onChange={(e) => setSite(e.target.value)}
            placeholder="northstudio.com"
            autoCapitalize="none"
            spellCheck={false}
            className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
          />
          <p className="text-[15px] text-muted">
            Your website's own icon becomes the logo. All of this is kept for your next reports.
          </p>
          <label className="flex min-h-11 items-center justify-between gap-4 text-[16px]">
            {ownName ? 'Say it was made with RankTape' : `Without “Made with RankTape”: with ${PLANS.business.name}`}
            {ownName && <Toggle checked={made} onChange={setMade} />}
          </label>
        </div>
        <div className="mt-5 flex justify-end">
          <Button
            variant="primary"
            onClick={() => {
              onSave({
                by: { name, site },
                hide: [...words.hide.filter((p) => p !== 'made'), ...(made ? [] : (['made'] as const))],
              });
              setOpen(false);
            }}
          >
            Save
          </Button>
        </div>
      </Modal>
    </>
  );
}

export function ReportTab() {
  const { base, canEdit, isDemo } = useApp();
  const route = useRoute();
  const edit = canEdit && !isDemo;
  const list = useData<{ reports: Card[]; periods: string[]; own_name?: boolean }>(`${base}/client-reports`);
  const reports = list.data?.reports ?? [];
  const asked = route.params.id;
  const [period, setPeriod] = useState<string | null>(null);
  const chosen =
    period ?? reports.find((r) => r.id === asked)?.period ?? reports[0]?.period ?? list.data?.periods[0] ?? null;
  const card = reports.find((r) => r.period === chosen) ?? null;
  const one = useData<Whole>(card ? `${base}/client-reports/${card.id}` : null);
  const [mine, setMine] = useState<Whole | null>(null);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [copied, copy] = useCopy();
  useEffect(() => setMine(one.data && one.data.id === card?.id ? one.data : null), [one.data, card?.id]);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type !== 'report') return;
    list.reload();
    one.reload();
  });
  if (!list.data)
    return (
      <section className="card rise grid h-[280px] place-items-center">
        {list.error ? <span className="text-[16px] text-muted">{list.error}</span> : <Spinner />}
      </section>
    );

  const failed = (e: unknown) => {
    if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
  };
  const make = async (p: string) => {
    setBusy(true);
    try {
      const got = await send<Whole>('POST', `${base}/client-reports`, { period: p });
      setMine(got);
      list.reload();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };
  const save = async (words: Partial<ReportWords>) => {
    if (!mine) return;
    setMine({ ...mine, words: { ...mine.words, ...words } });
    try {
      setMine(await send<Whole>('PUT', `${base}/client-reports/${mine.id}`, { words }));
    } catch (e) {
      failed(e);
      one.reload();
    }
  };
  const take = async () => {
    if (!mine) return;
    copy(mine.link, 'link');
    if (mine.sent_at) return;
    await send('PUT', `${base}/client-reports/${mine.id}`, { sent: true }).then(() => list.reload(), failed);
  };
  const shown = [...new Set([...list.data.periods.slice(0, 3), '28d', ...reports.map((r) => r.period)])];
  const report: ClientReport | null = mine?.facts
    ? { facts: mine.facts, words: mine.words, replies: mine.replies, madeAt: mine.made_at }
    : null;
  return (
    <div className="space-y-4">
      <section
        className="card rise flex flex-wrap items-center justify-between gap-x-6 gap-y-3 p-4 sm:px-6"
        aria-label="Your report"
      >
        <div className="min-w-0 max-w-full">
          <Seg className="t-seg no-scrollbar max-w-full overflow-x-auto" role="tablist" aria-label="Which month">
            {shown.map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={p === chosen}
                onClick={() => {
                  setPeriod(p);
                  setParam('id', null);
                }}
              >
                {periodLabel(p)}
              </button>
            ))}
          </Seg>
        </div>
        {mine && (
          <div className="flex items-center gap-1 max-sm:w-full">
            {edit && (
              <From
                key={`${mine.words.by.name}${mine.words.by.site}`}
                words={mine.words}
                ownName={list.data?.own_name !== false}
                onSave={(w) => void save(w)}
              />
            )}
            {edit && (
              <button
                type="button"
                onClick={() => void make(mine.period)}
                disabled={busy}
                aria-label="Fresh numbers"
                title="Fresh numbers. Your words and its link stay."
                className={BTN_ICON}
              >
                {busy ? <Spinner /> : <Icon name="refresh" size={17} />}
              </button>
            )}
            <a href={mine.link} target="_blank" rel="noreferrer" aria-label="Open" title="Open" className={BTN_ICON}>
              <Icon name="external" size={17} />
            </a>
            <span className="flex-1" />
            <Button variant="primary" icon={copied === 'link' ? 'check' : 'copy'} onClick={() => void take()}>
              {copied === 'link' ? 'Copied' : 'Copy the link'}
            </Button>
          </div>
        )}
        {mine && <p className="w-full text-[15px] text-muted">{reportState(mine)}</p>}
      </section>

      {!mine && (
        <section className="card rise p-6 sm:p-10">
          {card || busy ? (
            <div className="flex items-center gap-3 py-10 text-[17px] text-muted">
              <Spinner /> {busy ? 'Gathering the month. A few seconds.' : 'Opening'}
            </div>
          ) : (
            <>
              <h2 className="max-w-[20ch] text-[32px] font-semibold leading-[1.08] tracking-tight sm:text-[44px]">
                A report your client will really open
              </h2>
              <p className="mt-4 max-w-[52ch] text-[17px] text-muted">
                One page they can play with: how the month went, their searches climbing, what you did and what it
                changed. They press "Go ahead" on what comes next.
              </p>
              {edit && chosen && (
                <div className="mt-7">
                  <Button variant="primary" onClick={() => void make(chosen)}>
                    Make {chosen === '28d' ? 'it for the last 28 days' : `${periodLabel(chosen)}'s report`}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {report && mine && (
        <section className="card rise overflow-hidden px-5 sm:px-10">
          <ReportView
            key={mine.id}
            report={report}
            edit={
              edit
                ? {
                    onNote: (note) => void save({ note }),
                    onNext: (next: ReportStep[]) => void save({ next }),
                    hide: mine.words.hide,
                    onHide: (part: ReportPart, off) =>
                      void save({ hide: off ? [...mine.words.hide, part] : mine.words.hide.filter((p) => p !== part) }),
                  }
                : undefined
            }
          />
          {edit && (
            <div className="-mt-4 pb-8">
              <button
                type="button"
                onClick={() => setClosing(true)}
                className="press rounded-xl px-3 py-2 text-[15px] text-muted hover:bg-hover hover:text-ink"
              >
                Close this link
              </button>
              <Confirm
                open={closing}
                onClose={() => setClosing(false)}
                title="Close this report?"
                confirmLabel="Close it"
                onConfirm={async () => {
                  await send('DELETE', `${base}/client-reports/${mine.id}`).then(() => {
                    setMine(null);
                    list.reload();
                  }, failed);
                }}
              >
                Its link stops working at once, for everybody who has it.
              </Confirm>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
