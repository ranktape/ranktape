/**
 * What goes along when a website moves from one RankTape to another, and what stays. Every table that belongs
 * to a website stands here; move.test.ts fails on a new one that nobody decided about.
 */

export interface House {
  table: string;
  /** the time in it */
  at: string;
  day?: true;
  /** keeps the newest of two alike, so the same row twice is one */
  newest?: true;
  /** belongs to visits: it comes along with their hour, or stays out with it */
  visits?: true;
  /** how many rows travel together */
  piece: number;
}
/**
 * Visits and everything counted from them. The visits themselves stand last: the hours they bring say what
 * was here before.
 */
export const HOUSE_GOES: readonly House[] = [
  { table: 'signals', at: 'ts', visits: true, piece: 20_000 },
  { table: 'clicks', at: 'ts', visits: true, piece: 20_000 },
  { table: 'bot_hits', at: 'ts', piece: 20_000 },
  { table: 'link_clicks', at: 'ts', piece: 20_000 },
  { table: 'arrivals', at: 'ts', piece: 20_000 },
  // What robots left is kept with them, so a decision can still be taken back.
  { table: 'set_aside', at: 'ts', piece: 10_000 },
  { table: 'gsc', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'gsc_ai', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'gsc_ai_places', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'outside', at: 'date', day: true, newest: true, piece: 20_000 },
  { table: 'page_facts', at: 'at', newest: true, piece: 2_000 },
  // Locked boxes: whoever holds the key opens them on the other side just the same.
  { table: 'recordings', at: 'ts', visits: true, piece: 400 },
  { table: 'events', at: 'ts', visits: true, piece: 20_000 },
];
export const HOUSE_STAYS: Readonly<Record<string, string>> = {
  gsc_reads: 'the book of what this server asked Google',
  hit_numbers: 'only keeps one hit from being counted twice, for an hour',
  ingest_ledger: "this server's own book of what came in",
};

/** Rows of the accounts database, by site_id. */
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
/** Rows that get a new number by themselves, so nothing in them says that they came before. */
export const ROWS_NUMBERED: readonly string[] = ['page_moves', 'agent_events'];
/** Rows that follow one another by their number. */
export const ROWS_IN_ORDER: readonly string[] = ['deploys', 'predictions', 'grow_tests', 'agent_notes'];
/**
 * Of the growth library, what the owner wrote or chose. The rest is read or bought again, by the other
 * server's own account.
 */
export const LIBRARY_GOES: readonly string[] = ['profile', 'tracked', 'gaps', 'skip', 'done', 'told', 'states'];

export const ROWS_STAY: Readonly<Record<string, string>> = {
  integrations: 'its secrets are locked with this server’s own key: connect once again over there',
  alerts: 'two servers would write every mail twice',
  alert_events: 'belongs to the alerts',
  jobs: 'work of this server',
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

/**
 * Settings that only mean something on the server they were made on (settings.ts takes nothing else, whoever
 * sends it).
 */
export const SETTINGS_STAY: readonly string[] = ['movedFrom', 'public', 'share', 'posthog'];
