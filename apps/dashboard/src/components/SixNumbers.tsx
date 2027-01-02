import { useEffect, useRef, useState } from 'react';

export type CodeState = 'ready' | 'busy' | 'wrong' | 'right';
const SLOTS = [0, 1, 2, 3, 4, 5];

/**
 * Six sheets of paper for the six numbers from the mail. It is one real field over them, not six: so a phone
 * offers the code from the mail, a paste lands whole, and a screen reader reads one thing. The sixth number
 * sends it. Right: the sheets turn green, one after the other. Wrong: they shake, are wiped, and are ready
 * again.
 */
export function SixNumbers({ state, onFull }: { state: CodeState; onFull: (code: string) => void }) {
  const [code, setCode] = useState('');
  const [on, setOn] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const still = state === 'busy' || state === 'right';
  useEffect(() => {
    if (state !== 'wrong') return;
    // Long enough to see which numbers were wrong, then clean paper.
    const t = setTimeout(() => {
      setCode('');
      field.current?.focus();
    }, 420);
    return () => clearTimeout(t);
  }, [state]);
  const type = (v: string) => {
    const next = v.replace(/\D/g, '').slice(0, 6);
    setCode(next);
    if (next.length === 6 && next !== code) onFull(next);
  };
  return (
    <div className="six" data-state={state} data-on={on || undefined}>
      <input
        ref={field}
        autoFocus
        value={code}
        onChange={(e) => type(e.target.value)}
        onFocus={() => setOn(true)}
        onBlur={() => setOn(false)}
        readOnly={still}
        aria-label="The six numbers from your email"
        aria-invalid={state === 'wrong'}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        // Longer than six, so a pasted "482 913" is not cut before it is read.
        maxLength={12}
        className="bare-input"
      />
      {SLOTS.map((i) => (
        <span key={i} aria-hidden="true" data-now={i === code.length || undefined} style={{ ['--i' as string]: i }}>
          {code[i] ? (
            <b key={code[i]} style={{ animationDelay: `${code.length === 6 ? i * 22 : 0}ms` }}>
              {code[i]}
            </b>
          ) : (
            <i />
          )}
        </span>
      ))}
    </div>
  );
}

/** How long a password is: one square is one letter, and the squares are the only rule there is. */
export function PasswordSquares({ length, least }: { length: number; least: number }) {
  const enough = length >= least;
  return (
    <div className="letters" data-enough={enough || undefined}>
      <div aria-hidden="true">
        {Array.from({ length: least }, (_, i) => (
          <i key={i} data-in={i < length || undefined} style={{ ['--i' as string]: i }} />
        ))}
      </div>
      <p role="status">
        {length === 0
          ? `${least} letters or more. Three words work well.`
          : enough
            ? 'Long enough'
            : `${least - length} more`}
      </p>
    </div>
  );
}
