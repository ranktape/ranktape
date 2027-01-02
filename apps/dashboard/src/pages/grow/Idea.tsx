import { useEffect, useRef, useState } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { InfoTip } from '../../components/ui';
import { useApp } from '../../context';
import { navigate, type View } from '../../router';

/** What GET /:site/idea answers (apps/server/src/journey/idea.ts). */
interface Question {
  id: string;
  title: string;
  ask: string;
  why: string;
  evidence: { said: string | null; source: string; go: { view: string; tab?: string } | null };
  answer: string;
  answeredAt: number | null;
}
interface IdeaData {
  verdict: { kind: 'found' | 'product' | 'working' | 'unknown'; said: string };
  questions: Question[];
  credit: { words: string; url: string };
}

const VERDICT: Record<IdeaData['verdict']['kind'], { label: string; tone: string }> = {
  found: { label: 'Getting found comes first', tone: 'bg-[var(--d1-soft)] text-[var(--d1-strong)]' },
  product: { label: 'Search is not the problem yet', tone: 'bg-[var(--money-wash)] text-ink' },
  working: { label: 'Worth getting found', tone: 'bg-[var(--d1-soft)] text-[var(--d1-strong)]' },
  unknown: { label: 'Nothing to read yet', tone: 'bg-hover text-muted' },
};

/**
 * The idea check (Grow → Research): before building more, six questions about the idea itself, each beside
 * what this site's own numbers already say about it, and one line on whether getting found is the problem at
 * all. The owner can write an answer under each; it is kept for the team. Questions adapted from gstack
 * (MIT), credited.
 */
export function IdeaTab() {
  const { base, canEdit, isDemo, isShare } = useApp();
  const q = useData<IdeaData>(`${base}/idea`);
  const d = q.data;
  /** the one question that is open; null until somebody presses, '' when all are closed */
  const [picked, setPicked] = useState<string | null>(null);
  if (!d) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return (
      <section className="card p-5 sm:p-8" aria-busy="true">
        <div className="h-6 w-64 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        <div className="mt-3 h-6 w-96 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
      </section>
    );
  }
  const can = canEdit && !isDemo && !isShare;
  const v = VERDICT[d.verdict.kind];
  const open = picked ?? (d.questions.find((x) => !x.answer) ?? d.questions[0])?.id;
  return (
    <div className="space-y-4" data-idea>
      <section className="card rise p-4 sm:p-6" aria-label="Your idea, from your own numbers">
        <span className={`inline-block rounded-full px-3 py-1 text-[15px] font-semibold ${v.tone}`}>{v.label}</span>
        <p className="mt-3 max-w-[62ch] text-[18px] leading-snug tracking-[-0.01em] text-ink">{d.verdict.said}</p>
      </section>
      <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as React.CSSProperties} aria-label="Six questions">
        <header className="mb-1 flex min-h-9 items-center gap-1">
          <h2 className="card-h">Before you build more</h2>
          <InfoTip>
            Six questions about the idea itself, adapted from the office hours in{' '}
            <a href={d.credit.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              gstack
            </a>{' '}
            by Garry Tan (MIT License).
          </InfoTip>
          <span className="flex-1" />
          <span className="tnum text-[15px] text-muted" title="Answered">
            {d.questions.filter((x) => x.answer.trim()).length} of {d.questions.length}
          </span>
        </header>
        <ol>
          {d.questions.map((x, i) => (
            <li key={x.id}>
              <Row n={i + 1} x={x} can={can} open={open === x.id} onOpen={(yes) => setPicked(yes ? x.id : '')} />
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Row({
  n,
  x,
  can,
  open,
  onOpen,
}: {
  n: number;
  x: Question;
  can: boolean;
  open: boolean;
  onOpen: (yes: boolean) => void;
}) {
  const { base } = useApp();
  const [text, setText] = useState(x.answer);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const kept = useRef(x.answer);
  useEffect(() => {
    setText(x.answer);
    kept.current = x.answer;
  }, [x.answer]);
  const save = async () => {
    if (text.trim() === kept.current.trim()) return;
    setState('saving');
    try {
      await send('PUT', `${base}/idea/${x.id}`, { answer: text });
      kept.current = text.trim();
      setState('saved');
    } catch (e) {
      setState('idle');
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };
  const go = x.evidence.go;
  const answered = Boolean(text.trim());
  const title = (
    <h3>
      <button type="button" onClick={() => onOpen(!open)} aria-expanded={open} className="line-row press line-press">
        <span
          className={`tnum grid h-6 w-6 shrink-0 place-items-center rounded-full text-[15px] font-semibold ${answered ? 'bg-[var(--gained)] text-white' : 'bg-hover text-muted'}`}
          aria-label={answered ? `${n}, answered` : String(n)}
        >
          {answered ? <Icon name="check" size={14} strokeWidth={2.6} /> : n}
        </span>
        <span className="line-wrap min-w-0 flex-1 text-[16px] font-medium leading-[22px]">{x.title}</span>
        <Icon
          name="chevronDown"
          size={16}
          className={`shrink-0 text-faint transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
    </h3>
  );
  if (!open) return title;
  return (
    <div>
      {title}
      <div className="open-in grid grid-cols-1 gap-4 px-2 pb-5 pt-1 sm:pl-11 md:grid-cols-2 md:gap-x-8">
        <div className="min-w-0 space-y-3">
          <p className="text-[16px] text-ink-2">{x.ask}</p>
          <div className="rounded-[14px] bg-[var(--sunken)] py-3 pl-4 pr-2">
            <p className="pr-2 text-[16px] text-ink">{x.evidence.said ?? 'Nothing to measure here yet.'}</p>
            <span className="flex min-h-9 items-center justify-between">
              {go && x.evidence.said ? (
                <button
                  type="button"
                  onClick={() => navigate({ view: go.view as View, params: go.tab ? { tab: go.tab } : {} })}
                  className="press inline-flex h-9 items-center gap-1 text-[15px] font-semibold text-ink hover:underline"
                >
                  See it <Icon name="chevronRight" size={14} />
                </button>
              ) : (
                <span />
              )}
              <InfoTip>{x.why}</InfoTip>
            </span>
          </div>
        </div>
        <label className="block min-w-0">
          <span className="sr-only">Your answer</span>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (state === 'saved') setState('idle');
            }}
            onBlur={() => void save()}
            readOnly={!can}
            maxLength={2000}
            rows={4}
            placeholder={can ? 'Your answer: a name, a number, something you saw…' : 'Only the team can write here.'}
            className="rt-field block w-full resize-y bg-hover px-4 py-3 text-[17px] leading-snug"
          />
          <span className="mt-1 block h-5 text-right text-[15px] text-muted" aria-live="polite">
            {state === 'saving' ? (
              'Saving…'
            ) : state === 'saved' ? (
              <span className="text-[var(--up-good)]">Saved</span>
            ) : null}
          </span>
        </label>
      </div>
    </div>
  );
}
