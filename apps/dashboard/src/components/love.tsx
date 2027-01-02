import { useEffect, useState } from 'react';
import { send } from '../api';
import { Icon } from './icons';
import { Button, Textarea } from './ui';

/**
 * One question, in a corner, never in the way: "How would you feel if you could no longer use RankTape?"
 * (Superhuman's product-market-fit question). The server decides who is asked: two weeks in, and two days of
 * use in the last two. The press saves the answer at once; the line after it is optional.
 *
 * Asked once per visit at most, 40 seconds in, so it never meets someone on their first look at a screen.
 */

type Answer = 'very' | 'somewhat' | 'not';
const CHOICES: Array<[Answer, string]> = [
  ['very', 'Very disappointed'],
  ['somewhat', 'Somewhat disappointed'],
  ['not', 'Not disappointed'],
];
const CHECKED = 'rt.love.checked';
const WAIT_MS = 40_000;

export function LoveAsk() {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Answer | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [thanked, setThanked] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(CHECKED)) return;
    } catch {
      return;
    }
    const t = setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      try {
        sessionStorage.setItem(CHECKED, '1');
      } catch {
        return;
      }
      fetch('/api/auth/love', { credentials: 'same-origin' })
        .then((r) => (r.ok ? (r.json() as Promise<{ ask: boolean }>) : { ask: false }))
        .then((r) => r.ask && setOpen(true))
        .catch((e) => console.warn('[love] could not check', (e as Error).message));
    }, WAIT_MS);
    return () => clearTimeout(t);
  }, []);

  if (!open) return null;

  const pick = (a: Answer) => {
    setPicked(a);
    void send('POST', '/api/auth/love', { answer: a }).catch((e) =>
      console.warn('[love] answer not saved', (e as Error).message),
    );
  };
  const later = () => {
    setOpen(false);
    if (!picked)
      void send('POST', '/api/auth/love/later').catch((e) =>
        console.warn('[love] later not saved', (e as Error).message),
      );
  };
  const finish = async () => {
    if (!picked) return;
    if (note.trim()) {
      setBusy(true);
      await send('POST', '/api/auth/love', { answer: picked, note }).catch((e) =>
        console.warn('[love] note not saved', (e as Error).message),
      );
      setBusy(false);
    }
    setThanked(true);
    setTimeout(() => setOpen(false), 1600);
  };

  return (
    <section
      aria-label="A question from RankTape"
      className="card rise fixed inset-x-3 bottom-[calc(14px+var(--dock))] z-[40] mx-auto max-w-[400px] p-5 !shadow-[0_2px_6px_rgba(0,0,0,0.06),0_18px_44px_-14px_rgba(0,0,0,0.32)] lg:inset-x-auto lg:bottom-6 lg:right-6 lg:w-[400px]"
    >
      {thanked ? (
        <p className="flex items-center gap-2.5 py-1 text-[17px] font-medium">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-d1 text-page">
            <Icon name="check" size={16} />
          </span>
          Thank you. We read every answer.
        </p>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <h2 className="flex-1 text-[17px] font-semibold leading-snug tracking-[-0.01em] [text-wrap:balance]">
              How would you feel if you could no longer use RankTape?
            </h2>
            <button
              type="button"
              onClick={later}
              aria-label="Not now"
              className="press -mr-1.5 -mt-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
            >
              <Icon name="x" size={18} />
            </button>
          </div>
          <div className="mt-4 flex flex-col">
            {CHOICES.map(([a, label]) => {
              const mine = picked === a;
              const gone = picked !== null && !mine;
              return (
                <div key={a} className={`love-choice grid ${gone ? 'love-gone' : ''}`} aria-hidden={gone || undefined}>
                  <div className="min-h-0 overflow-hidden">
                    <button
                      type="button"
                      disabled={picked !== null}
                      onClick={() => pick(a)}
                      className={`press mb-2 flex h-12 w-full items-center gap-2.5 rounded-xl border px-4 text-left text-[16px] transition-colors ${mine ? 'border-d1 bg-d1-soft font-medium text-ink' : 'border-line enabled:hover:border-line-strong enabled:hover:bg-hover'}`}
                    >
                      {mine && <Icon name="check" size={17} className="text-d1-strong" />}
                      {label}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {picked && (
            <div className="fade-in mt-1">
              <label htmlFor="love-note" className="text-[16px] text-ink-2">
                {picked === 'very' ? 'What does RankTape do for you?' : 'What would make it a must-have?'}
              </label>
              <Textarea
                id="love-note"
                autoFocus={window.matchMedia('(pointer: fine)').matches}
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="mt-2 !text-[16px]"
              />
              <div className="mt-3 flex justify-end gap-2">
                <Button onClick={() => setOpen(false)}>Skip</Button>
                <Button variant="primary" loading={busy} onClick={() => void finish()}>
                  Send
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
