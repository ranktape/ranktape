import { Fragment, type ReactNode } from 'react';

/** Google's letters in Google's own colours: blue, red, yellow, blue, green, red. */
const LETTERS: Array<[string, 'b' | 'r' | 'y' | 'g']> = [
  ['G', 'b'],
  ['o', 'r'],
  ['o', 'y'],
  ['g', 'b'],
  ['l', 'g'],
  ['e', 'r'],
];

/**
 * The word Google exactly as Google colours it, letter by letter, crisp (no blend toward the ink, no
 * gradient). In the dark theme the letters use Google's own lighter tones, so they stay as readable as the
 * text around them.
 */
export function GoogleWord() {
  return (
    <span className="brand-google">
      {LETTERS.map(([ch, c], i) => (
        <span key={i} className={`g-${c}`} style={{ '--i': i } as React.CSSProperties}>
          {ch}
        </span>
      ))}
    </span>
  );
}

/** Every "Google" in a line of text, in its colours. */
export function withGoogle(text: string): ReactNode {
  const parts = text.split(/(Google)/);
  if (parts.length === 1) return text;
  return parts.map((p, i) => (p === 'Google' ? <GoogleWord key={i} /> : <Fragment key={i}>{p}</Fragment>));
}
