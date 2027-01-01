import { useTheme } from '../theme';

export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function useDarkMode(): boolean {
  return useTheme() === 'dark';
}
