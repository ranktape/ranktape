import { useEffect, useRef, useState } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import type { Agent } from '../../components/agent';
import { AppPicker } from '../../components/connectAi';
import { Icon } from '../../components/icons';
import { InfoTip, LiveDot } from '../../components/ui';
import { appOf, startWay, type AiApp } from '../../connectLinks';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { useNow } from './shared';

/**
 * One press, and everything is looked at again. We read the pages and the competitors ourselves; the owner's
 * own AI looks up where the site stands and what AI says, and each result shows the moment it arrives. The
 * counts come from the server, made only from what really came in.
 */

interface Part {
  id: 'pages' | 'competitors' | 'google' | 'searches' | 'questions';
  label: string;
  who: 'us' | 'ai';
  state: 'waiting' | 'working' | 'done' | 'skipped';
  done: number;
  of: number;
  line: string;
}

interface RunData {
  run: {
    id: string;
    at: number;
    by: 'you' | 'ai';
    agent: string | null;
    endedAt: number | null;
    stopped: boolean;
    parts: Part[];
    needsAi: boolean;
    aiStarted: boolean;
    lastAt: number;
    came: string[];
  } | null;
  earlier: Array<{ id: string; at: number; endedAt: number; came: string[] }>;
  ask: { mcp: string; cli: string; either: string };
}

const APP_KEY = 'rt-run-app';
const BUTTON =
  'btn-ink inline-flex h-11 max-w-full items-center justify-center gap-2 rounded-xl px-5 text-[16px] font-medium disabled:opacity-40';

function Mark({ state }: { state: Part['state'] }) {
  if (state === 'done') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[var(--surface)]">
        <Icon name="check" size={15} strokeWidth={2.75} />
      </span>
    );
  }
  if (state === 'working') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center">
        <LiveDot />
      </span>
    );
  }
  return (
    <span
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 border-[var(--axis)] text-[16px] leading-none text-muted ${state === 'skipped' ? '' : 'opacity-70'}`}
    >
      {state === 'skipped' ? '–' : ''}
    </span>
  );
}

function Parts({ parts }: { parts: Part[] }) {
  return (
    <ul className="space-y-1">
      {parts.map((p) => (
        <li key={p.id} className="flex min-h-[52px] items-center gap-3.5 px-2 py-1.5">
          <Mark state={p.state} />
          <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <span
              className={`text-[20px] leading-snug tracking-[-0.01em] ${p.state === 'done' || p.state === 'skipped' ? 'text-muted' : 'font-medium'}`}
            >
              {p.label}
            </span>
            <span className="tnum min-w-0 text-[16px] text-muted [overflow-wrap:anywhere] sm:text-right">
              {p.line || (p.state === 'waiting' ? (p.who === 'ai' ? 'Waiting for your AI' : 'Waiting') : '')}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The one press that starts the owner's AI on the run, for the app they use. Another app is one more press
 * away.
 */
function StartAi({ ask, connected }: { ask: RunData['ask']; connected: AiApp | null }) {
  const [app, setApp] = useState<AiApp>(() => {
    try {
      return (localStorage.getItem(APP_KEY) as AiApp | null) ?? connected ?? 'claude';
    } catch {
      return connected ?? 'claude';
    }
  });
  const [pick, setPick] = useState(false);
  // In a chat app the AI has our tools and nothing else; in an editor or a terminal it may have the command
  // instead.
  const text = app === 'claude' || app === 'chatgpt' ? ask.mcp : ask.either;
  const w = startWay(app, text);
  const copy = () =>
    void navigator.clipboard?.writeText(text).then(
      () => !w.page && !w.href && toast('Copied'),
      () => undefined,
    );
  const press = () => {
    copy();
    // Not waited for: the new tab must open in the same breath as the press, or the browser blocks it.
    if (w.page) window.open(w.page, '_blank', 'noopener,noreferrer');
  };
  const choose = (a: AiApp) => {
    setApp(a);
    setPick(false);
    try {
      localStorage.setItem(APP_KEY, a);
    } catch {}
  };
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        {w.href ? (
          <a href={w.href} onClick={copy} className={BUTTON}>
            <Icon name="play" size={14} />
            <span className="truncate">{w.button}</span>
          </a>
        ) : (
          <button type="button" onClick={press} className={BUTTON}>
            <Icon name={w.page ? 'external' : 'copy'} size={16} />
            <span className="truncate">{w.button}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setPick(!pick)}
          aria-expanded={pick}
          className="press inline-flex items-center gap-1 text-[16px] text-muted hover:text-ink"
        >
          Another AI
          <Icon name="chevronDown" size={14} className={`transition-transform ${pick ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <p className="mt-3 text-[16px] text-ink-2">{w.then}</p>
      {pick && (
        <div className="fade-in mt-3">
          <AppPicker value={app} onChange={choose} />
        </div>
      )}
    </div>
  );
}

/**
 * Before the first run: one quiet press beside the name of the loop. The run it starts has a card of its own
 * (below).
 */
export function RunAll() {
  const { base, canEdit, isDemo, isShare } = useApp();
  const q = useData<RunData>(base && canEdit && !isShare && !isDemo ? `${base}/grow/run` : null);
  const [busy, setBusy] = useState(false);
  if (!q.data || q.data.run) return null;
  const start = async () => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/run`, {});
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  return (
    <button
      type="button"
      onClick={() => void start()}
      disabled={busy}
      title="We read your pages and your rivals. Your AI looks up where you stand and what AI says."
      className="press inline-flex h-10 shrink-0 items-center gap-2 rounded-xl bg-hover px-4 text-[16px] font-medium disabled:opacity-50"
    >
      <Icon name="play" size={14} /> Run it all
    </button>
  );
}

/**
 * `slim`: on a page that shows the results itself, a finished run is one line and the button. `first`: the
 * invitation to a first run stands here, not beside the loop (RunAll).
 */
export function RunCard({ slim = false, first = true }: { slim?: boolean; first?: boolean } = {}) {
  const { base, canEdit, isDemo, isShare } = useApp();
  const can = Boolean(base) && !isShare && !isDemo;
  const [open, setOpen] = useState(false);
  // The live line says when something arrived. Asking every few seconds as well is for a connection that
  // holds it back.
  const q = useData<RunData>(can ? `${base}/grow/run` : null, open ? 8000 : undefined);
  const [busy, setBusy] = useState(false);
  const [looked, setLooked] = useState(false);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  useNow(20_000);

  const run = q.data?.run ?? null;
  const running = Boolean(run && !run.endedAt);
  useEffect(() => setOpen(running), [running]);
  // Who is connected is looked at again every 10 s while a run waits for an AI and none is there: the press
  // to start it shows by itself the moment one signs in.
  const [watch, setWatch] = useState(false);
  const who = useData<{ agents?: Agent[] }>(can && canEdit ? `${base}/agents` : null, watch ? 10_000 : undefined);
  const agent = who.data?.agents?.[0] ?? null;
  const waitsForAi = Boolean(running && run?.needsAi && !run.aiStarted && who.data && !agent);
  useEffect(() => setWatch(waitsForAi), [waitsForAi]);

  // Each result that arrives says so on the live line: the card asks again a moment later.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useLiveEvent<{ type: string }>(can ? base : null, 'grow', (m) => {
    if (!m.type.startsWith('traffic')) return;
    clearTimeout(soon.current);
    soon.current = setTimeout(() => reload.current(), 250);
  });

  if (!can || !q.data) return null;

  const start = async () => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/run`, {});
      setOpen(true);
      q.reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };

  // Never run yet: one line, so the card above it stays the one to follow.
  if (!run) {
    if (!first) return null;
    return (
      <section className="card rise flex items-center justify-between gap-4 p-3 pl-4 sm:pl-6" aria-label="Run">
        <h2 className="card-h flex items-center gap-1">
          Look at everything again{' '}
          <InfoTip>We read your pages and your rivals. Your AI looks up where you stand and what AI says.</InfoTip>
        </h2>
        {canEdit && (
          <button type="button" onClick={() => void start()} disabled={busy} className={BUTTON}>
            <Icon name="play" size={14} /> Run
          </button>
        )}
      </section>
    );
  }

  if (running) {
    const name = run.agent || 'Your AI';
    return (
      <section className="card rise p-5 sm:p-7" aria-live="polite">
        <div className="flex items-baseline gap-3">
          <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.025em] sm:text-[30px]">Running</h2>
          <span className="text-[16px] text-muted">started {timeAgo(run.at)}</span>
        </div>
        <div className="mt-4">
          <Parts parts={run.parts} />
        </div>
        {run.needsAi && run.aiStarted && (
          <div className="mt-4 flex items-center gap-2.5 px-2 text-[16px] text-ink-2">
            <LiveDot /> {name} is working
          </div>
        )}
        {run.needsAi &&
          !run.aiStarted &&
          canEdit &&
          (agent ? (
            <StartAi ask={q.data.ask} connected={appOf(agent)} />
          ) : who.data ? (
            <p className="mt-4 px-2 text-[16px] text-ink-2">
              The rest needs your AI. Connect it, and the press to start it shows here.
            </p>
          ) : null)}
      </section>
    );
  }

  if (slim) {
    return (
      <section className="card rise flex items-center justify-between gap-4 p-3 pl-4 sm:pl-6" aria-label="Run">
        <h2 className="card-h">
          Last run{' '}
          <span className="ml-1.5 font-normal text-muted">
            {run.stopped ? 'stopped ' : ''}
            {timeAgo(run.endedAt)}
          </span>
        </h2>
        {canEdit && (
          <button type="button" onClick={() => void start()} disabled={busy} className={BUTTON}>
            <Icon name="refresh" size={15} /> Run again
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="card rise p-5 sm:p-7">
      <div className="flex items-baseline gap-3">
        <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.025em] sm:text-[30px]">Run</h2>
        <span className="text-[16px] text-muted">
          {run.stopped ? 'stopped' : 'finished'} {timeAgo(run.endedAt)}
        </span>
      </div>
      {run.came.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {run.came.map((line) => (
            <li key={line} className="text-[20px] leading-snug tracking-[-0.01em] [overflow-wrap:anywhere]">
              {line}
            </li>
          ))}
        </ul>
      )}
      {run.stopped && (
        <p className="mt-3 text-[16px] text-muted">
          {run.aiStarted
            ? 'Your AI went quiet before the end. What came back is kept.'
            : 'No AI picked it up. What we read ourselves is kept.'}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        {canEdit && (
          <button type="button" onClick={() => void start()} disabled={busy} className={BUTTON}>
            <Icon name="refresh" size={15} /> Run again
          </button>
        )}
        <button
          type="button"
          onClick={() => setLooked(!looked)}
          aria-expanded={looked}
          className="press inline-flex items-center gap-1 text-[16px] text-muted hover:text-ink"
        >
          What was looked at
          <Icon name="chevronDown" size={14} className={`transition-transform ${looked ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {looked && (
        <div className="fade-in mt-3">
          <Parts parts={run.parts} />
        </div>
      )}
    </section>
  );
}
