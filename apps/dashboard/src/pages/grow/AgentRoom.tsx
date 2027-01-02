import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { send, toast } from '../../api';
import { useApp } from '../../context';
import { timeAgo } from '../../format';
import { setParam } from '../../router';
import { Icon } from '../../components/icons';
import { BrandIcon, LogoTile } from '../../components/logos';
import { Lines } from '../../components/Lines';
import { Panes } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { Fold, LiveDot, Short } from '../../components/ui';
import { usePhone } from '../../media';
import { AgentLogo, AiFeed, useAiActivity } from './AiFeed';
import { CopyPrompt, masterPrompt, trackLink, useCli, useNow } from './shared';
import { useTold } from './Told';
import type { AgentEvent, AgentNote, AgentRun, RunSummary } from './types';

const KIND_ICON: Record<string, string> = {
  step: 'play',
  file: 'note',
  test: 'audit',
  note: 'info',
  ask: 'user',
  guard: 'eye',
  error: 'x',
  deploy: 'bolt',
};

/** One step, in one line. `when` is empty while it is the same as on the step above it. */
function EventRow({ e, fresh, when }: { e: AgentEvent; fresh: boolean; when: string }) {
  const [open, setOpen] = useState(false);
  const strong = e.kind === 'ask' || e.kind === 'test' || e.kind === 'deploy' || e.kind === 'error';
  // A changed file is told by what was done to it. Which file, and every other detail, waits behind a press.
  const told = e.kind === 'file' && e.detail ? e.detail : e.text;
  const rest = e.kind === 'test' ? '' : told === e.text ? e.detail : e.text;
  const look = `block w-full break-words text-start text-[16px] ${strong ? 'font-medium' : ''}`;
  const color = e.kind === 'error' ? { color: 'var(--down-bad)' } : undefined;
  return (
    <li className={`flex items-start gap-3 px-1.5 py-2.5 sm:px-2.5 ${fresh ? 'feed-in' : ''}`}>
      <Icon
        name={KIND_ICON[e.kind] ?? 'play'}
        size={17}
        className={`mt-[3px] shrink-0 ${strong ? 'text-ink' : 'text-muted'}`}
      />
      <div className="min-w-0 flex-1">
        {rest ? (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className={`press ${look}`}
            style={color}
          >
            {told}{' '}
            <Icon
              name="chevronDown"
              size={13}
              className={`inline align-[-2px] text-faint transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>
        ) : (
          <div className={look} style={color}>
            {told}
          </div>
        )}
        {open && (
          <div className={`mt-0.5 break-words text-[15px] text-muted ${e.kind === 'file' ? 'font-mono' : ''}`}>
            {rest}
          </div>
        )}
      </div>
      {when && <span className="tnum mt-[3px] shrink-0 text-[15px] text-muted">{when}</span>}
    </li>
  );
}

function NoteRow({ n }: { n: AgentNote }) {
  if (n.author === 'owner') {
    return (
      <li className="feed-in flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-s1 px-3 py-2 text-[16px] text-on-s1">
          {n.text}
          <div className="mt-0.5 flex items-center justify-end gap-1 text-[15px] opacity-60">
            {n.read_at ? (
              <>
                <Icon name="check" size={11} /> read
              </>
            ) : (
              'sent'
            )}
          </div>
        </div>
      </li>
    );
  }
  return (
    <li className="feed-in flex items-start gap-2">
      <span className="mt-[1px] grid h-6 w-6 shrink-0 place-items-center rounded-full bg-hover text-muted">
        <Icon name={n.author === 'agent' ? 'ai' : 'info'} size={12} />
      </span>
      <div className="min-w-0 flex-1 text-[16px] leading-snug">{n.text}</div>
    </li>
  );
}

/** Steps and notes shown before anybody asks for the rest. */
const STEPS = 6;
const NOTES = 4;

/** Your agent at work, live. You can see every step, and talk to it from here. */
export function AgentTab({ run, runs, onReload }: { run: AgentRun | null; runs: RunSummary[]; onReload: () => void }) {
  const phone = usePhone();
  const told = useTold();
  const room = useAgentRoom({ run, runs, onReload });
  const pane = (key: string, label: string, icon: string, body: ReactNode) =>
    body ? { key, label, icon, body } : null;
  const pair = (body: ReactNode[]) => (
    <div className="min-w-0 space-y-4">
      {body.map((b, i) => (
        <Fragment key={i}>{b}</Fragment>
      ))}
    </div>
  );
  const [left, right] = [[room.now, told].filter(Boolean), [room.job, room.notes].filter(Boolean)];
  return (
    <Panes
      id="agent"
      panes={
        phone
          ? [
              pane('now', 'Now', 'bolt', room.now),
              pane('job', 'Last job', 'check', room.job),
              pane('notes', 'Notes', 'chat', room.notes),
              pane('told', 'You said', 'user', told),
            ]
          : [
              pane(
                'all',
                'Now',
                'bolt',
                left.length && right.length ? (
                  <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                    {pair(left)}
                    {pair(right)}
                  </div>
                ) : (
                  pair([...left, ...right])
                ),
              ),
            ]
      }
    />
  );
}

function useAgentRoom({ run, runs, onReload }: { run: AgentRun | null; runs: RunSummary[]; onReload: () => void }): {
  now: ReactNode;
  job?: ReactNode;
  notes?: ReactNode;
} {
  const { base, site, canEdit, isDemo } = useApp();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [allNotes, setAllNotes] = useState(false);
  const seen = useRef(new Set<number>());
  const firstPaint = useRef(true);
  useNow(20_000);
  // Everything the AI did through the command line or MCP, live: first, because it is what happened most
  // recently.
  const feed = useAiActivity();

  useEffect(() => {
    const t = setTimeout(() => {
      firstPaint.current = false;
    }, 300);
    return () => clearTimeout(t);
  }, []);

  const prompt = masterPrompt(site.domain, trackLink(site.id), useCli());

  const now = feed.rows?.length ? <AiFeed rows={feed.rows} /> : null;
  if (!run && feed.rows === null)
    return { now: <section className="card h-48 motion-safe:animate-pulse" aria-busy="true" /> };
  if (!run && now) return { now };
  if (!run) {
    return {
      now: (
        <section className="card rise flex flex-col items-center gap-5 px-6 py-12 text-center">
          <div className="flex items-center gap-1.5">
            {['Claude', 'ChatGPT', 'Cursor', 'VS Code'].map((b) => (
              <LogoTile key={b} size={46} className="rounded-[12px]">
                <BrandIcon name={b} size={25} />
              </LogoTile>
            ))}
          </div>
          <div>
            <div className="text-[24px] font-semibold tracking-tight">Give the work to your AI</div>
            <p className="mx-auto mt-1 max-w-md text-[16px] text-muted">You'll watch it work here, live.</p>
          </div>
          <CopyPrompt primary text={prompt} label="Copy for my agent" />
          <button
            type="button"
            onClick={() => setShowPrompt(!showPrompt)}
            aria-expanded={showPrompt}
            className="press inline-flex h-10 items-center gap-1 text-[15px] text-muted hover:text-ink"
          >
            What it says
            <Icon name="chevronDown" size={14} className={`transition-transform ${showPrompt ? 'rotate-180' : ''}`} />
          </button>
          {showPrompt && (
            <div className="w-full max-w-xl rounded-2xl bg-[var(--sunken)] p-4 text-left font-mono text-[15px] leading-relaxed text-ink-2 [overflow-wrap:anywhere]">
              {prompt}
            </div>
          )}
          <div className="flex items-center gap-2 text-[15px] text-muted">
            <LiveDot /> Waiting for your agent
          </div>
        </section>
      ),
    };
  }

  const live = run.status === 'running';
  // What a point was about can be over: nothing stays local once it went live.
  const wentLive = run.events.some((e) => e.kind === 'deploy');
  const notes = run.notes.filter(
    (n) => !(n.rule === 'stays-local' && !live) && !(n.rule === 'local-score' && wentLive),
  );
  // Notes from the agent already show under "Points to note".
  const events = [...run.events].filter((e) => e.kind !== 'note').reverse();
  const asks = run.events.filter((e) => e.kind === 'ask');
  const lastAsk = asks[asks.length - 1];
  const answered = lastAsk ? run.notes.some((n) => n.author === 'owner' && n.at > lastAsk.at) : true;
  const sendNote = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      await send('POST', `${base}/grow/notes`, { text: t, run: run.id });
      setText('');
      onReload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setSending(false);
  };
  const moved = run.score_start !== null && run.score_end !== null ? run.score_end - run.score_start : null;

  const before = runs.filter((r) => r.id !== run.id).slice(0, 6);

  return {
    now,
    job: (
      <section
        className="card rise min-w-0 p-4 sm:p-6"
        style={{ '--i': 1 } as CSSProperties}
        aria-label="The last job it reported"
      >
        <header className="flex min-h-10 items-center gap-3">
          <AgentLogo name={run.agent} size={26} />
          <h2 className="card-h min-w-0 truncate" title={run.goal || undefined}>
            {live ? run.agent : 'Last job'}
          </h2>
          {live && !run.quiet && <LiveDot />}
          <span className="ml-auto shrink-0 text-[15px] text-muted">
            {live
              ? run.quiet
                ? `Quiet for ${timeAgo(run.last_at).replace(' ago', '')}`
                : 'Working'
              : run.status === 'done'
                ? timeAgo(run.ended_at ?? run.last_at)
                : 'Stopped'}
          </span>
        </header>
        {run.score_start !== null && (
          <div
            className="stand one"
            title={`Its score, from ${run.score_start} to ${run.score_end ?? run.score_start} of 100`}
          >
            <span className="stand-now">
              <span className="num">{run.score_end ?? run.score_start}</span>
              <Sign
                now={run.score_end ?? run.score_start}
                before={run.score_start}
                points
                as={moved ?? 0}
                than="points since it began"
              />
            </span>
          </div>
        )}
        {(run.summary || run.goal) && (
          <div className="mb-1 text-[16px] leading-relaxed text-ink-2">
            <Fold lines={2}>{run.summary || run.goal}</Fold>
          </div>
        )}
        {events.length ? (
          <Short rows={events} first={STEPS}>
            {(some) => (
              <ul>
                {some.map((e, i) => {
                  const fresh = !firstPaint.current && !seen.current.has(e.id);
                  seen.current.add(e.id);
                  const when = timeAgo(e.at);
                  return (
                    <EventRow
                      key={e.id}
                      e={e}
                      fresh={fresh}
                      when={i && when === timeAgo(some[i - 1]!.at) ? '' : when.replace(/ \d{4}$/, '')}
                    />
                  );
                })}
              </ul>
            )}
          </Short>
        ) : (
          <p className="py-6 text-center text-[16px] text-muted">Starting up…</p>
        )}
        {before.length > 0 && (
          <div className="mt-3 border-t border-[var(--border)] pt-2">
            <Lines
              rows={before}
              id={(r) => r.id}
              icon={(r) => <AgentLogo name={r.agent} size={18} />}
              name={(r) => r.goal || r.agent}
              cols={[
                {
                  key: 'score',
                  w: 50,
                  get: (r) =>
                    r.score_start !== null && r.score_end !== null ? (
                      <Sign small now={r.score_end} before={r.score_start} points as={r.score_end - r.score_start} />
                    ) : (
                      ''
                    ),
                  title: (r) => (r.score_end !== null ? `${r.score_start} to ${r.score_end}` : undefined),
                },
                { key: 'at', w: 74, phone: 62, get: (r) => timeAgo(r.started_at).replace(/ \d{4}$/, '') },
              ]}
              onOpen={(r) => setParam('run', r.id)}
              first={3}
            />
          </div>
        )}
      </section>
    ),
    notes:
      notes.length > 0 || (canEdit && !isDemo) ? (
        <section
          className="card rise flex min-w-0 flex-col p-4 sm:p-6"
          style={{ '--i': 2 } as CSSProperties}
          aria-label="Notes"
        >
          <header className="mb-2 flex min-h-9 items-center gap-2">
            <h2 className="card-h flex-1">Notes</h2>
            {notes.length > NOTES + 1 && (
              <button
                type="button"
                onClick={() => setAllNotes(!allNotes)}
                aria-expanded={allNotes}
                title={allNotes ? 'Only the newest' : `${notes.length - NOTES} earlier`}
                className="press inline-flex h-9 items-center gap-1 rounded-lg px-2 text-[15px] text-muted hover:text-ink"
              >
                {allNotes ? '' : notes.length - NOTES}
                <Icon name="history" size={17} />
              </button>
            )}
          </header>
          <ul className="flex flex-1 flex-col gap-3">
            {(allNotes || notes.length <= NOTES + 1 ? notes : notes.slice(-NOTES)).map((n) => (
              <NoteRow key={n.id} n={n} />
            ))}
          </ul>
          {canEdit && !isDemo && (
            <form
              className="mt-4 flex h-12 items-center gap-2 rounded-[14px] bg-[var(--sunken)] pl-3.5 pr-1.5 focus-within:shadow-[0_0_0_2px_var(--ink)]"
              onSubmit={(e) => {
                e.preventDefault();
                void sendNote();
              }}
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={!answered ? 'Answer your agent…' : 'Tell your agent…'}
                maxLength={1000}
                aria-label="Message your agent"
                enterKeyHint="send"
                className="bare-input min-w-0 flex-1 bg-transparent text-[16px] outline-none"
              />
              <button
                type="submit"
                disabled={sending || !text.trim()}
                aria-label="Send"
                className="press grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-s1 text-on-s1 disabled:opacity-25"
              >
                <Icon name="arrowRight" size={17} />
              </button>
            </form>
          )}
        </section>
      ) : null,
  };
}
