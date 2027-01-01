import { useSyncExternalStore } from 'react';

const PHONE = '(max-width: 1023.98px)';

function subscribe(onChange: () => void) {
  const m = window.matchMedia(PHONE);
  m.addEventListener('change', onChange);
  return () => m.removeEventListener('change', onChange);
}

export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);
}
