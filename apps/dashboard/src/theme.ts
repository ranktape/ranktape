import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'dark' | 'light' | 'system';

const KEY = 'omh_theme_v2';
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
  paintBar(now);
  listeners.forEach((l) => l());
}

const BAR = { dark: '#181818', light: '#f5f5f3' } as const;
const SKY = '#0c1c3f';
let underSky = false;
const paintBar = (now: 'dark' | 'light') =>
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', underSky ? SKY : BAR[now]);
paintBar(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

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

export function useTheme(): 'dark' | 'light' {
  return useSyncExternalStore(subscribe, () =>
    document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
  );
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, themeChoice);
}
