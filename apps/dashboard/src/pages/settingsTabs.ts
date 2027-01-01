import type { Me, Site } from '../api';

export type SettingsTab =
  | 'site'
  | 'install'
  | 'payments'
  | 'tools'
  | 'ai'
  | 'alerts'
  | 'areas'
  | 'private'
  | 'recordings'
  | 'notice'
  | 'widget'
  | 'team'
  | 'billing'
  | 'account';

export const SETTINGS_BUNCHES: Array<{ title?: string; icon?: string; tabs: Array<[SettingsTab, string, string]> }> = [
  {
    tabs: [
      ['site', 'Website', 'globe'],
      ['install', 'Install', 'code'],
      ['alerts', 'Alerts', 'alerts'],
      ['team', 'Team', 'team'],
      ['account', 'Account', 'user'],
    ],
  },
  {
    title: 'Connections',
    icon: 'grid',
    tabs: [
      ['payments', 'Payments', 'card'],
      ['ai', 'Connect AI', 'ai'],
      ['tools', 'Other tools', 'grid'],
      ['widget', 'Live widget', 'widget'],
    ],
  },
  {
    title: 'Privacy',
    icon: 'lock',
    tabs: [
      ['areas', 'What we watch', 'eye'],
      ['private', 'Private pages', 'lock'],
      ['recordings', 'Recordings', 'play'],
      ['notice', 'Privacy notice', 'note'],
    ],
  },
];

export function settingsTabs(
  me: Me | null | undefined,
  site: Pick<Site, 'team_id'>,
): Array<[SettingsTab, string, string]> {
  return SETTINGS_BUNCHES.flatMap((b) => b.tabs).filter(
    ([t]) => (t !== 'account' || me?.user) && (t !== 'billing' || site.team_id),
  );
}
