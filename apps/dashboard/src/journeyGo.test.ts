import { describe, expect, test } from 'bun:test';
import { GO, stageFill } from './journeyGo';
import { GROW_TABS } from './pages/grow/nav';
import { settingsTabs } from './pages/settingsTabs';

describe('the journey track', () => {
  test('a stage fills as its own days pass, and day 0 already shows the start', () => {
    const week = { id: 'week' as const, fromDay: 7 };
    expect(stageFill({ id: 'day', fromDay: 0 }, 0)).toBe(0.04);
    expect(stageFill({ id: 'day', fromDay: 0 }, 7)).toBe(1);
    expect(stageFill(week, 3)).toBe(0);
    expect(stageFill(week, 7)).toBe(0.04);
    expect(stageFill(week, 18.5)).toBe(0.5);
    expect(stageFill(week, 30)).toBe(1);
    expect(stageFill({ id: 'year', fromDay: 365 }, 547.5)).toBe(0.5);
  });

  // The screens themselves are checked by the type check: navigate() takes only a real view (router.ts).
  test('every next step opens a tab that exists', () => {
    const settings = settingsTabs({ user: { id: 'u' } } as never, { team_id: 't' }).map(([t]) => t as string);
    const revenue = ['overview', 'payments', 'connect'];
    for (const [id, go] of Object.entries(GO)) {
      if (!go.tab) continue;
      const tabs = go.view === 'grow' ? (GROW_TABS as string[]) : go.view === 'settings' ? settings : revenue;
      expect({ id, tab: tabs.includes(go.tab) }).toEqual({ id, tab: true });
    }
  });
});
