import { useState } from 'react';
import { toast } from '../api';
import { AI_APPS, byHand, MORE_APPS, wayIn, type AiApp } from '../connectLinks';
import { Icon } from './icons';
import { PlatformMark, StepText } from './setup';
import { CodeBlock, CopyField } from './ui';

/**
 * The AI apps, as logos to press. A tick sits on the ones already connected. "Other" opens a second, quieter
 * row.
 */
export function AppPicker({
  value,
  onChange,
  linked,
}: {
  value: AiApp;
  onChange: (a: AiApp) => void;
  linked?: (a: AiApp) => boolean;
}) {
  const further = value === 'other' || MORE_APPS.some(([id]) => id === value);
  return (
    <>
      <div className="grid grid-cols-3 gap-1 sm:grid-cols-5 lg:grid-cols-9">
        {AI_APPS.map(([id, name, logo]) => {
          const on = linked?.(id) || (id === 'other' && MORE_APPS.some(([m]) => linked?.(m)));
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChange(id)}
              aria-pressed={value === id || (id === 'other' && further)}
              aria-label={on ? `${name}, connected` : name}
              className="press flex flex-col items-center gap-2.5 rounded-2xl px-1 py-4 text-[15px] font-medium text-muted hover:bg-hover hover:text-ink aria-pressed:bg-hover-strong aria-pressed:text-ink"
            >
              <span className="relative grid h-7 w-7 place-items-center">
                {logo ? <PlatformMark logo={logo} name={name} size={28} /> : <Icon name="code" size={26} />}
                {on && (
                  <span className="absolute -bottom-1.5 -right-2 grid h-[18px] w-[18px] place-items-center rounded-full bg-ink text-page shadow-[0_0_0_2px_var(--surface)]">
                    <Icon name="check" size={12} strokeWidth={3} />
                  </span>
                )}
              </span>
              <span className="truncate">{name}</span>
            </button>
          );
        })}
      </div>
      {further && (
        <div className="step-in mt-2 flex flex-wrap gap-1">
          {MORE_APPS.map(([id, name, logo]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChange(id)}
              aria-pressed={value === id}
              aria-label={linked?.(id) ? `${name}, connected` : name}
              className="press inline-flex h-11 items-center gap-2 rounded-xl px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink aria-pressed:bg-hover-strong aria-pressed:text-ink"
            >
              {linked?.(id) ? (
                <Icon name="check" size={16} strokeWidth={2.6} />
              ) : (
                <PlatformMark logo={logo ?? name} name={name} size={18} />
              )}
              {name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

const BUTTON =
  'btn-ink inline-flex h-11 max-w-full items-center justify-center gap-2 rounded-xl px-5 text-[16px] font-medium';

/**
 * One press for the chosen app, and one line saying what happens next. What the press copies stays in sight,
 * so it can still be copied by hand in a browser that keeps its clipboard closed.
 */
export function HowToConnect({ app, url }: { app: AiApp; url: string }) {
  const w = wayIn(app, url);
  const [hand, setHand] = useState(false);
  const press = () => {
    // Not waited for: the new tab must open in the same breath as the press, or the browser blocks it.
    if (w.copy)
      void navigator.clipboard?.writeText(w.copy).then(
        () => toast(w.page ? 'Address copied' : 'Copied'),
        () => undefined,
      );
    if (w.page) window.open(w.page, '_blank', 'noopener,noreferrer');
  };
  const editor = app === 'cursor' || app === 'vscode' ? byHand(app, url) : null;
  return (
    <div>
      {w.href ? (
        <a
          href={w.href}
          {...(w.href.startsWith('https:') ? { target: '_blank', rel: 'noreferrer' } : {})}
          className={BUTTON}
        >
          <Icon name="plus" size={16} />
          <span className="truncate">{w.button}</span>
        </a>
      ) : (
        <button type="button" onClick={press} className={BUTTON}>
          <Icon name={w.page ? 'external' : 'copy'} size={16} />
          <span className="truncate">{w.button}</span>
        </button>
      )}
      <p className="mt-3 text-[16px] text-ink-2">
        <StepText text={w.then} />
      </p>
      {w.copy && (
        <div className="mt-3">{w.copy.includes('\n') ? <CodeBlock code={w.copy} /> : <CopyField value={w.copy} />}</div>
      )}
      {editor && (
        <>
          <button
            type="button"
            onClick={() => setHand(!hand)}
            aria-expanded={hand}
            className="press mt-3 inline-flex items-center gap-1 text-[16px] text-muted hover:text-ink"
          >
            Or add it by hand
            <Icon name="chevronDown" size={14} className={`transition-transform ${hand ? 'rotate-180' : ''}`} />
          </button>
          {hand && (
            <div className="fade-in mt-2">
              <CodeBlock code={editor.text} />
              <p className="mt-2 text-sm text-muted">Put it in {editor.file}, then sign in when asked.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
