import { Fragment, type ReactNode } from 'react';

const LETTERS: Array<[string, 'b' | 'r' | 'y' | 'g']> = [
  ['G', 'b'],
  ['o', 'r'],
  ['o', 'y'],
  ['g', 'b'],
  ['l', 'g'],
  ['e', 'r'],
];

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

export function withGoogle(text: string): ReactNode {
  const parts = text.split(/(Google)/);
  if (parts.length === 1) return text;
  return parts.map((p, i) => (p === 'Google' ? <GoogleWord key={i} /> : <Fragment key={i}>{p}</Fragment>));
}
