import { expect, test } from 'bun:test';
import { WEEK_GO, type WeekGo } from '@ranktape/shared';
import { settingsTabs } from '../settingsTabs';
import { GROW_TABS } from './nav';

test('every answer of the week opens a tab that exists', () => {
  const settings = settingsTabs({ user: { id: 'u' } } as never, { team_id: 't' }).map(([t]) => t as string);
  for (const [id, go] of Object.entries(WEEK_GO) as Array<[string, WeekGo]>) {
    const tab = go.params?.tab;
    if (tab)
      expect({ id, tab: (go.view === 'grow' ? (GROW_TABS as string[]) : settings).includes(tab) }).toEqual({
        id,
        tab: true,
      });
  }
});
