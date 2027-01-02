import { useState, type CSSProperties } from 'react';
import { useData } from '../../api';
import { useApp } from '../../context';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { InfoTip, useCopy } from '../../components/ui';
import { useLiveEvent } from '../../live';
import { blindPrompt, inOrder, lost, type BlindView, type Row } from './blindAsk';
import { CopyPrompt } from './shared';
import { BTN } from './trafficKit';

/**
 * The blind test (aiwatch/blind.ts): this page's lines among the lines of the pages that answer the same
 * question, names off, shuffled. A dot is one round: did the AI use these words? The owner's own AI does it,
 * so there is nothing to buy.
 */

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

function Dots({ row, i }: { row: Row; i: number }) {
  return (
    <span
      className="flex flex-wrap items-center gap-[5px] sm:gap-[7px]"
      role="img"
      aria-label={`Used in ${row.picked} of ${row.parts.length} rounds`}
    >
      {row.parts.map((p, k) => (
        <span
          key={k}
          className="mark-in inline-block h-[11px] w-[11px] rounded-full sm:h-[14px] sm:w-[14px]"
          style={
            {
              '--i': i * 3 + k,
              background: p > 0 ? (row.yours ? 'var(--d1)' : 'var(--prev)') : undefined,
              boxShadow: p > 0 ? undefined : 'inset 0 0 0 1.5px var(--axis)',
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

function PageRow({ row, i, faint, label }: { row: Row; i: number; faint?: boolean; label?: string }) {
  return (
    <li
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-1.5 sm:grid-cols-[220px_auto_minmax(0,1fr)] sm:gap-x-6 ${faint ? 'opacity-55' : ''}`}
      title={row.line || undefined}
    >
      <span className={`flex min-w-0 items-center gap-2.5 text-[17px] ${row.yours ? 'font-semibold' : 'text-muted'}`}>
        {!label && !row.yours && <SiteIcon domain={hostOf(row.url)} size={18} />}
        <span className="truncate">{label ?? (row.yours ? 'You' : hostOf(row.url))}</span>
      </span>
      <span className="order-last col-span-2 sm:order-none sm:col-span-1">
        <Dots row={row} i={i} />
      </span>
      <span className={`tnum text-right text-[17px] sm:text-left ${row.yours ? 'font-semibold' : 'text-muted'}`}>
        {row.picked} of {row.parts.length}
      </span>
    </li>
  );
}

/**
 * What is under a question: every page that answers it, what the AI took from the best one, and how yours can
 * win.
 */
function Open({ t, domain, cli, canEdit }: { t: BlindView; domain: string; cli: string; canEdit: boolean }) {
  const best = t.now.rows.find((r) => !r.yours);
  const before = t.first?.rows.find((r) => r.yours);
  return (
    <div className="fade-in px-1.5 pb-5 pt-1 sm:px-2.5">
      <ul>
        {t.now.rows.flatMap((r, i) => [
          <PageRow key={r.url} row={r} i={i} />,
          // Where it began stands right under where it is now.
          ...(r.yours && before ? [<PageRow key="before" row={before} i={i} faint label="Before" />] : []),
        ])}
      </ul>
      <div className="mt-4 grid gap-4 text-[16px] leading-relaxed">
        {best?.line && (
          <div className="max-w-[62ch]">
            <div className="text-muted">What it used from {hostOf(best.url)}</div>
            <p>“{best.line}”</p>
          </div>
        )}
        {t.why.length > 0 && (
          <ul className="max-w-[62ch] space-y-2">
            {t.why.map((w) => (
              <li key={w.says}>
                {w.says} <span className="text-muted">{w.fix}</span>
              </li>
            ))}
          </ul>
        )}
        {t.now.words && (
          <div className="flex max-w-[62ch] items-start gap-2 rounded-2xl bg-hover p-4">
            <p className="min-w-0 flex-1">{t.now.words}</p>
            <CopyWords text={t.now.words} />
          </div>
        )}
        {canEdit && lost(t) && (
          <div>
            <CopyPrompt
              text={blindPrompt(domain, cli, t.question, t.page)}
              id="blind-one"
              label="Win this one"
              className={BTN}
            />
          </div>
        )}
        {(t.how === 'chat' || t.now.rounds < 10) && (
          <p className="text-muted">
            {t.how === 'chat'
              ? `${t.now.rounds} rounds in one chat: a hint.`
              : `${t.now.rounds} rounds: a hint. Ten say more.`}
          </p>
        )}
      </div>
    </div>
  );
}

function CopyWords({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  const says = copied ? 'Copied' : 'Copy the words';
  return (
    <button
      type="button"
      aria-label={says}
      title={says}
      onClick={() => copy(text)}
      className="press -mr-1.5 -mt-1.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:text-ink"
    >
      <Icon name={copied ? 'check' : 'copy'} size={17} />
    </button>
  );
}

const yours = (t: BlindView) => t.now.rows.find((r) => r.yours);

export function BlindTests({ domain, cli, canEdit }: { domain: string; cli: string; canEdit: boolean }) {
  const { base } = useApp();
  const q = useData<{ tests: BlindView[] }>(`${base}/blind`);
  useLiveEvent(base, 'blind', () => q.reload());
  const [open, setOpen] = useState<string | null>(null);
  if (!q.data) return null;
  const tests = inOrder(q.data.tests.filter((t) => yours(t) && t.now.rows.length > 1));
  const won = tests.filter((t) => !lost(t)).length;
  return (
    <section
      className="card rise p-4 sm:p-6"
      style={{ '--i': 2 } as CSSProperties}
      aria-label="Would AI use your words?"
    >
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Would AI use your words?</h2>
        <InfoTip>
          Your lines among the lines of the pages that answer the same question. Names hidden, order shuffled. A dot is
          one round, and it is blue when the AI used yours.
        </InfoTip>
        <span className="flex-1" />
        {tests.length > 0 && (
          <span
            className="tnum text-[17px] font-semibold"
            title={`Used every time for ${won} of ${tests.length} questions`}
          >
            {won}/{tests.length}
          </span>
        )}
        {canEdit && (
          <CopyPrompt
            primary={!tests.length}
            icon={tests.length > 0}
            text={blindPrompt(domain, cli)}
            id="blind"
            label={tests.length ? 'Test again' : 'Test my site'}
            className={tests.length ? '' : BTN}
          />
        )}
      </header>
      {tests.length > 0 && (
        <Lines
          rows={tests}
          id={(t) => t.question}
          name={(t) => t.question}
          note={(t) => (t.page === '/' ? 'Home page' : t.page)}
          wrap
          first={6}
          cols={[
            { key: 'dots', w: 200, phone: 0, get: (t) => <Dots row={yours(t)!} i={tests.indexOf(t)} /> },
            {
              key: 'n',
              w: 52,
              strong: true,
              get: (t) => `${yours(t)!.picked}/${yours(t)!.parts.length}`,
              title: (t) => `Used in ${yours(t)!.picked} of ${yours(t)!.parts.length} rounds`,
            },
          ]}
          onOpen={(t) => setOpen(open === t.question ? null : t.question)}
          isOpen={(t) => open === t.question}
          body={(t) => <Open t={t} domain={domain} cli={cli} canEdit={canEdit} />}
        />
      )}
    </section>
  );
}
