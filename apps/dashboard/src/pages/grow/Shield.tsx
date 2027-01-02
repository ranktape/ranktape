import { useState, type CSSProperties, type FormEvent } from 'react';
import { useData } from '../../api';
import { useApp } from '../../context';
import { shortDate, timeAgo } from '../../format';
import { LAUNCH_KIT } from '../../launchKit';
import { Icon } from '../../components/icons';
import { InfoTip } from '../../components/ui';

/**
 * The Shield (server: grow/shield-routes.ts; the rules: the engine's rulebook). Before a step is taken, it is
 * read for what gets sites banned, and every answer quotes the rule a place wrote, with its page and what our
 * weekly reading of that page found.
 */

export interface ShieldRule {
  id: string;
  says: string;
  quote: string;
  source: { url: string; publisher: string };
  state: 'found' | 'changed' | 'unreachable' | 'not yet';
  lastRead: number | null;
  /** read by a person, YYYY-MM-DD */
  checked: string;
}

export interface ShieldView {
  places: Record<string, ShieldRule[]>;
  never: Array<{ id: string; name: string; rules: ShieldRule[] }>;
}

interface ShieldAnswer {
  step: string;
  refused: ShieldView['never'];
  place: ShieldRule[];
}

/** Where a rule stands: still on its page, gone from it, or its page didn't open. */
function standing(r: ShieldRule): { text: string; warn: boolean } {
  if (r.state === 'changed') return { text: 'Gone from their page: read it there before posting', warn: true };
  if (r.state === 'unreachable') return { text: "Their page didn't open last time: read it there", warn: true };
  if (r.state === 'found' && r.lastRead)
    return { text: `Still on their page, read ${timeAgo(r.lastRead)}`, warn: false };
  // Noon, so the day is the same day wherever the screen is.
  return { text: `Read on their page ${shortDate(new Date(`${r.checked}T12:00:00`).getTime())}`, warn: false };
}

export function RuleQuote({ rule }: { rule: ShieldRule }) {
  const s = standing(rule);
  return (
    <figure data-rule={rule.id} data-state={rule.state} className="min-w-0">
      <blockquote className="border-l-2 border-[var(--border-strong)] pl-3 text-[15px] leading-snug text-ink [overflow-wrap:anywhere]">
        “{rule.quote}”
      </blockquote>
      <figcaption className="mt-1 pl-3 text-[15px] text-muted">
        <a href={rule.source.url} target="_blank" rel="noreferrer" className="font-medium text-ink-2 hover:underline">
          {rule.source.publisher}
        </a>
        {' · '}
        <span style={s.warn ? { color: 'var(--down-bad)' } : undefined}>{s.text}</span>
      </figcaption>
    </figure>
  );
}

export function ShieldCard() {
  const { base } = useApp();
  const view = useData<ShieldView>(`${base}/shield`);
  const [step, setStep] = useState('');
  const [place, setPlace] = useState('');
  const [asked, setAsked] = useState<{ step: string; place: string } | null>(null);
  const answer = useData<ShieldAnswer>(
    asked
      ? `${base}/shield/check?step=${encodeURIComponent(asked.step)}${asked.place ? `&place=${encodeURIComponent(asked.place)}` : ''}`
      : null,
  );
  const [open, setOpen] = useState<string | null>(null);
  const withRules = LAUNCH_KIT.filter((p) => view.data?.places[p.id]?.length);
  const a = answer.data;
  const never = view.data?.never.find((n) => n.id === open);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step.trim()) setAsked({ step: step.trim(), place });
  };

  return (
    <section
      data-shield
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 2 } as CSSProperties}
      aria-label="Check a step first"
    >
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Check a step first</h2>
        <InfoTip>
          Would it get you banned? Every answer quotes the rule the place wrote, and we read each rule on its page every
          week.
        </InfoTip>
      </header>
      <form
        onSubmit={submit}
        className="mt-1 rounded-[14px] bg-[var(--sunken)] p-1.5 focus-within:shadow-[0_0_0_2px_var(--ink)]"
      >
        <div className="flex items-center gap-2 pl-2.5">
          <input
            value={step}
            onChange={(e) => setStep(e.target.value)}
            placeholder="Post our launch in 20 subreddits"
            aria-label="The step"
            maxLength={2000}
            enterKeyHint="go"
            className="bare-input h-10 min-w-0 flex-1 bg-transparent text-[16px] outline-none"
          />
          <button
            type="submit"
            disabled={!step.trim()}
            aria-label="Check"
            title="Check"
            className="press grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-s1 text-on-s1 disabled:opacity-25"
          >
            <Icon name="arrowRight" size={18} />
          </button>
        </div>
        <select
          value={place}
          onChange={(e) => setPlace(e.target.value)}
          aria-label="Where"
          className="bare-input h-9 max-w-full bg-transparent pl-2 text-[15px] text-muted outline-none"
        >
          <option value="">Anywhere</option>
          {withRules.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </form>

      {asked &&
        (answer.error ? (
          <p className="mt-5 text-[16px]" style={{ color: 'var(--down-bad)' }}>
            Couldn't check it just now. Try again in a moment.
          </p>
        ) : !a || a.step !== asked.step ? (
          <div className="mt-5 h-16 rounded-xl bg-hover motion-safe:animate-pulse" aria-busy="true" />
        ) : (
          <div data-answer={a.refused.length ? 'refused' : 'clean'} className="mt-5 space-y-5" aria-live="polite">
            {a.refused.length > 0 ? (
              a.refused.map((n) => (
                <div key={n.id} data-refused={n.id} className="space-y-2.5">
                  <div
                    className="flex items-center gap-2 text-[18px] font-semibold"
                    style={{ color: 'var(--down-bad)' }}
                  >
                    <Icon name="x" size={16} /> No: {n.name.toLowerCase()}
                  </div>
                  {n.rules.map((r) => (
                    <RuleQuote key={r.id} rule={r} />
                  ))}
                </div>
              ))
            ) : (
              <div className="flex items-center gap-2 text-[18px] font-semibold" style={{ color: 'var(--up-good)' }}>
                <Icon name="check" size={16} /> Nothing in it gets sites banned
              </div>
            )}
            {a.place.length > 0 ? (
              <div className="space-y-2.5">
                <div className="text-[16px] font-medium">Their own rules</div>
                {a.place.map((r) => (
                  <RuleQuote key={r.id} rule={r} />
                ))}
              </div>
            ) : (
              !a.refused.length && (
                <p className="text-[15px] text-muted">The place's own rules still apply: read them before you post.</p>
              )
            )}
          </div>
        ))}

      {view.data && (
        <div className="mt-4">
          <h3 className="text-[15px] text-muted">Never, anywhere</h3>
          <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
            {view.data.never.map((n) => (
              <button
                key={n.id}
                type="button"
                data-never={n.id}
                aria-expanded={open === n.id}
                aria-pressed={open === n.id}
                onClick={() => setOpen(open === n.id ? null : n.id)}
                className="lk-chip press shrink-0 !max-w-none whitespace-nowrap"
              >
                {n.name}
              </button>
            ))}
          </div>
          {never && (
            <div className="mt-3 space-y-3">
              {never.rules.map((r) => (
                <RuleQuote key={r.id} rule={r} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
