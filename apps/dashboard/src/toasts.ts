/** Short messages at the foot of the page ("Saved"), from anywhere in the app. */
export interface Said {
  text: string;
  tone: 'good' | 'bad' | 'info';
}

let place: ((s: Said) => void) | null = null;
const waiting: Said[] = [];

/** Say something. */
export function say(s: Said): void {
  if (place) place(s);
  else waiting.push(s);
}

/** The place on the page that shows them (ui.tsx `Toaster`). Returns the stop. */
export function showThem(show: (s: Said) => void): () => void {
  place = show;
  for (const s of waiting.splice(0)) show(s);
  return () => {
    if (place === show) place = null;
  };
}
