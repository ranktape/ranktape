/**
 * A person's face on the Earth, as they come and go. The rock and the light are the Earth's own
 * (packages/tracker/src/earth/ impact.ts); the face waits for the one and closes into the other (.falls,
 * .lands and .goes in styles.css).
 */
const LANDS_MS = 900;
const GOES_MS = 300;

/** The rock has struck: the face comes out of it. */
export function lands(el: HTMLElement | undefined): void {
  if (!el?.classList.contains('falls')) return;
  el.classList.replace('falls', 'lands');
  setTimeout(() => el.classList.remove('lands'), LANDS_MS);
}

/** A copy of the face closes where it stood: the face itself goes with its person. */
export function goes(el: HTMLElement): void {
  const last = el.cloneNode(true) as HTMLElement;
  last.classList.add('goes');
  el.after(last);
  setTimeout(() => last.remove(), GOES_MS);
}
