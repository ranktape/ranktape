import type { Me, Site } from '../api';

/** The screens inside Settings. The row at the top on big screens and the one menu on phones both read this. */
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
  | 'account';

/**
 * What people open often is always in sight. The rest is in two bunches named for what an owner wants to do,
 * so the row is eight words, not fourteen: each unfolds in place, the way Grow's bunches do.
 */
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
  // The server's own switches are in .env, not here.
  return SETTINGS_BUNCHES.flatMap((b) => b.tabs).filter(([t]) => t !== 'account' || me?.user);
}
