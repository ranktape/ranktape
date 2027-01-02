import { useSyncExternalStore } from 'react';

/** Phones and small tablets: the same line the layout's `lg:` breakpoint draws (1024px). */
const PHONE = '(max-width: 1023.98px)';

function subscribe(onChange: () => void) {
  const m = window.matchMedia(PHONE);
  m.addEventListener('change', onChange);
  return () => m.removeEventListener('change', onChange);
}

/** True on phones and small tablets, and it follows the screen when it turns or resizes. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);
}
