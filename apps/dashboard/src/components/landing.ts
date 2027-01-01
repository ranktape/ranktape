const LANDS_MS = 900;
const GOES_MS = 300;

export function lands(el: HTMLElement | undefined): void {
  if (!el?.classList.contains('falls')) return;
  el.classList.replace('falls', 'lands');
  setTimeout(() => el.classList.remove('lands'), LANDS_MS);
}

export function goes(el: HTMLElement): void {
  const last = el.cloneNode(true) as HTMLElement;
  last.classList.add('goes');
  el.after(last);
  setTimeout(() => last.remove(), GOES_MS);
}
