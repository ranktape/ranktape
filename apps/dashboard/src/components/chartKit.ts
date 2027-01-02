import { useTheme } from '../theme';

/** What several charts share, apart from the chart library itself. */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function useDarkMode(): boolean {
  return useTheme() === 'dark';
}
