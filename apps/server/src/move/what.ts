export interface House {
  table: string;
  at: string;
  day?: true;
  newest?: true;
  visits?: true;
  piece: number;
}
export const HOUSE_GOES: readonly House[] = [
  { table: 'signals', at: 'ts', visits: true, piece: 20_000 },
  { table: 'clicks', at: 'ts', visits: true, piece: 20_000 },
  { table: 'bot_hits', at: 'ts', piece: 20_000 },
  { table: 'link_clicks', at: 'ts', piece: 20_000 },
  { table: 'arrivals', at: 'ts', piece: 20_000 },
  { table: 'set_aside', at: 'ts', piece: 10_000 },
  { table: 'gsc', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'gsc_ai', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'gsc_ai_places', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'outside', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'page_facts', at: 'at', newest: true, piece: 2_000 },
  { table: 'recordings', at: 'ts', visits: true, piece: 400 },
  { table: 'events', at: 'ts', visits: true, piece: 20_000 },
];
export const HOUSE_STAYS: Readonly<Record<string, string>> = {
  gsc_reads: 'the book of what this server asked Google',
  hit_numbers: 'only keeps one hit from being counted twice, for an hour',
  ingest_ledger: "this server's own book of what came in",
  waiting: "past Hobby's limits, and not part of the numbers",
};

export const ROWS_GO: readonly string[] = [
  'links',
  'goals',
  'funnels',
  'notes',
  'segments',
  'campaigns',
  'identities',
  'profiles',
  'payments',
  'customers',
  'payment_returns',
  'payment_unmatched',
  'site_urls',
  'site_prints',
  'page_moves',
  'page_watch',
  'deploys',
  'predictions',
  'notice_days',
  'notice_findings',
  'grow_setup',
  'grow_tests',
  'grow_library',
  'agent_runs',
  'agent_events',
  'agent_notes',
  'social_posts',
  'mentions',
  'mention_names',
  'site_domains',
  'site_handles',
  'private_people',
  'robots',
  'idea_answers',
];
export const ROWS_NUMBERED: readonly string[] = ['page_moves', 'agent_events'];
export const ROWS_IN_ORDER: readonly string[] = ['deploys', 'predictions', 'grow_tests', 'agent_notes'];
export const LIBRARY_GOES: readonly string[] = ['profile', 'tracked', 'gaps', 'skip', 'done', 'told', 'states'];

export const ROWS_STAY: Readonly<Record<string, string>> = {
  integrations: 'its secrets are locked with this server’s own key: connect once again over there',
  alerts: 'two servers would write every mail twice',
  alert_events: 'belongs to the alerts',
  jobs: 'work of this server',
  activity: 'who signed in here',
  cli_devices: 'sign-ins of this server',
  key_shares: 'a passkey works on the address it was made for: the key itself goes by its recovery words',
  indexnow: 'made again in a second',
  site_maps: 'an address of this server',
  vercel_links: 'a connection of this server',
  github_links: 'a connection of this server',
  client_reports: 'their links lead here',
  blind_tests: 'made again when asked',
  bought_wants: 'waits for a purchase here',
  ai_watch: 'the questions go along as words, and are asked within the other plan',
  ai_readings: 'read out of bought answers',
  grow_sitemap: 'read again the same day',
  grow_doors: 'read again the same day',
  audits: 'made again when asked',
  social_lookups: 'when this server asked last',
  site_copies: 'found again by itself',
  private_checks: 'asked again the same day',
  site_looks: 'who opened what here',
  robot_looks: 'when this server looked last',
};

export const SETTINGS_STAY: readonly string[] = ['movedFrom', 'public', 'share', 'posthog'];
