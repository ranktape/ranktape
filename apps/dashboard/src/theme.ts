import { useSyncExternalStore } from 'react';

/**
 * Light/dark is a choice the person makes (stored per browser); "system" follows the OS. White paper is the
 * default.
 */
export type ThemeChoice = 'dark' | 'light' | 'system';

const KEY = 'rt_theme_v2';
const listeners = new Set<() => void>();

function themeChoice(): ThemeChoice {
  const t = localStorage.getItem(KEY);
  return t === 'dark' || t === 'system' ? t : 'light';
}

function resolve(choice: ThemeChoice): 'dark' | 'light' {
  if (choice === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return choice;
}

function apply(): void {
  const now = resolve(themeChoice());
  document.documentElement.setAttribute('data-theme', now);
  // On a phone's home screen the bar above the app takes the page's colour.
  paintBar(now);
  listeners.forEach((l) => l());
}

const BAR = { dark: '#181818', light: '#f5f5f3' } as const;
/** The same blue as `--space-top` in styles.css. */
const SKY = '#0c1c3f';
let underSky = false;
const paintBar = (now: 'dark' | 'light') =>
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', underSky ? SKY : BAR[now]);
// The first paint's theme was set by index.html: bring the bar in step with it.
paintBar(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

/** While the Live page is open its sky runs up behind the phone's own bar. Returns what gives the bar back. */
export function skyBar(): () => void {
  const paint = (on: boolean) => {
    underSky = on;
    paintBar(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  };
  paint(true);
  return () => paint(false);
}

export function setTheme(choice: ThemeChoice): void {
  localStorage.setItem(KEY, choice);
  apply();
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (themeChoice() === 'system') apply();
});

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The theme on screen right now ("dark" or "light"); re-renders when it changes. */
export function useTheme(): 'dark' | 'light' {
  return useSyncExternalStore(subscribe, () =>
    document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
  );
}

/** The stored choice, for the theme picker. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, themeChoice);
}
