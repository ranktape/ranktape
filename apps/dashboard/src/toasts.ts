export interface Said {
  text: string;
  tone: 'good' | 'bad' | 'info';
}

let place: ((s: Said) => void) | null = null;
const waiting: Said[] = [];

export function say(s: Said): void {
  if (place) place(s);
  else waiting.push(s);
}

export function showThem(show: (s: Said) => void): () => void {
  place = show;
  for (const s of waiting.splice(0)) show(s);
  return () => {
    if (place === show) place = null;
  };
}
