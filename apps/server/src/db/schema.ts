/**
 * The app database's schema, as numbered steps. A database gets every step it hasn't had yet, in order, once
 * (db/sql.ts). Never edit a step that has shipped: add a new one.
 *
 * Conventions: times are BIGINT milliseconds since 1970, yes/no columns are INTEGER 1/0, JSON is TEXT (the
 * app parses it), emails are citext (compared without regard to case).
 */
/** Row security on for every table, and nothing for Supabase's web API roles. Safe to run again. */
export const LOCK_DOWN = `
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
  END IF;
END $$;
`;

export const MIGRATIONS: Array<{ id: string; sql: string }> = [
  {
    id: '001_initial',
    sql: `
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA extensions;

-- ---- accounts ----------------------------------------------------------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email extensions.citext NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  email_verified_at BIGINT,
  google_sub TEXT UNIQUE,
  created_at BIGINT NOT NULL,
  last_login_at BIGINT
);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE memberships (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  email extensions.citext NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  accepted_at BIGINT
);
CREATE INDEX invites_team ON invites (team_id);
CREATE INDEX invites_email ON invites (email);

CREATE TABLE auth_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE INDEX auth_sessions_user ON auth_sessions (user_id);
CREATE INDEX auth_sessions_expires ON auth_sessions (expires_at);

CREATE TABLE auth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT,
  email TEXT,
  data TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT
);
CREATE INDEX auth_tokens_user ON auth_tokens (user_id);
CREATE INDEX auth_tokens_expires ON auth_tokens (expires_at);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'read',
  site_id TEXT,
  created_by TEXT,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX api_keys_team ON api_keys (team_id);
CREATE INDEX api_keys_site ON api_keys (site_id);

CREATE TABLE oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'dcr',
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  secret_hash TEXT,
  auth_method TEXT NOT NULL DEFAULT 'none',
  fetched_at BIGINT
);

CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  family TEXT
);
CREATE INDEX oauth_codes_expires ON oauth_codes (expires_at);

CREATE TABLE oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  family TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX oauth_tokens_family ON oauth_tokens (family);
CREATE INDEX oauth_tokens_team ON oauth_tokens (team_id);
CREATE INDEX oauth_tokens_expires ON oauth_tokens (expires_at);

-- ---- sites -------------------------------------------------------------------------------------
CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at BIGINT NOT NULL,
  team_id TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  public_key TEXT,
  share_token TEXT,
  deleted_at BIGINT
);
CREATE INDEX sites_team ON sites (team_id);
CREATE UNIQUE INDEX sites_public_key ON sites (public_key);

CREATE TABLE salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);

CREATE TABLE kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE icons (
  domain TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT '',
  data BYTEA,
  fetched_at BIGINT NOT NULL
);

-- ---- analytics settings ------------------------------------------------------------------------
CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  match TEXT NOT NULL,
  value DOUBLE PRECISION,
  created_by TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX goals_site ON goals (site_id);

CREATE TABLE funnels (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  steps TEXT NOT NULL,
  "window" TEXT NOT NULL DEFAULT 'session',
  created_by TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX funnels_site ON funnels (site_id);

CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  filters TEXT NOT NULL,
  created_by TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX segments_site ON segments (site_id);

CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note',
  ref TEXT,
  created_by TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX notes_site ON notes (site_id, ts);

CREATE TABLE identities (
  site_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (site_id, visitor_id)
);
CREATE INDEX identities_user ON identities (site_id, user_id);

CREATE TABLE profiles (
  site_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  traits TEXT NOT NULL DEFAULT '{}',
  email_hash TEXT,
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  PRIMARY KEY (site_id, user_id)
);
CREATE INDEX profiles_email ON profiles (site_id, email_hash);
CREATE INDEX profiles_seen ON profiles (site_id, last_seen);

-- ---- links -------------------------------------------------------------------------------------
CREATE TABLE links (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  placement TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  utm_content TEXT NOT NULL DEFAULT '',
  utm_term TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '[]',
  variants TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  expires_at BIGINT,
  archived_at BIGINT
);
CREATE INDEX links_site ON links (site_id, created_at);

-- ---- revenue -----------------------------------------------------------------------------------
CREATE TABLE integrations (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  secret_enc TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'waiting',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  last_event_at BIGINT,
  last_error TEXT,
  last_error_at BIGINT,
  events_received BIGINT NOT NULL DEFAULT 0,
  test_events BIGINT NOT NULL DEFAULT 0,
  UNIQUE (site_id, provider)
);

CREATE TABLE payments (
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  tx_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL,
  currency TEXT NOT NULL,
  amount_site DOUBLE PRECISION NOT NULL,
  at BIGINT NOT NULL,
  customer_id TEXT,
  visitor_id TEXT,
  session_id TEXT,
  channel TEXT,
  source TEXT,
  attributed TEXT NOT NULL,
  touch TEXT,
  original_tx TEXT,
  PRIMARY KEY (site_id, provider, tx_id)
);
CREATE INDEX payments_site_at ON payments (site_id, at);
CREATE INDEX payments_customer ON payments (site_id, provider, customer_id);
CREATE INDEX payments_original ON payments (site_id, provider, original_tx);

CREATE TABLE customers (
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  email_hash TEXT,
  visitor_id TEXT,
  first_attrs TEXT NOT NULL DEFAULT '{}',
  first_paid_at BIGINT,
  last_paid_at BIGINT,
  total DOUBLE PRECISION NOT NULL DEFAULT 0,
  refunds DOUBLE PRECISION NOT NULL DEFAULT 0,
  payments BIGINT NOT NULL DEFAULT 0,
  subscription_id TEXT,
  PRIMARY KEY (site_id, provider, customer_id)
);
CREATE INDEX customers_email ON customers (site_id, email_hash);
CREATE INDEX customers_first_paid ON customers (site_id, first_paid_at);

CREATE TABLE fx_rates (
  day TEXT PRIMARY KEY,
  rates TEXT NOT NULL,
  fetched_at BIGINT NOT NULL
);

-- ---- alerts and audits -------------------------------------------------------------------------
CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  channels TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at BIGINT NOT NULL,
  last_run_at BIGINT,
  last_fired_at BIGINT,
  state TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX alerts_site ON alerts (site_id);

CREATE TABLE alert_events (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  delivered TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX alert_events_site ON alert_events (site_id, at);
CREATE INDEX alert_events_alert ON alert_events (alert_id);

CREATE TABLE audits (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  status TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',
  started_at BIGINT NOT NULL,
  finished_at BIGINT,
  pages_crawled BIGINT NOT NULL DEFAULT 0,
  pages_limit BIGINT NOT NULL,
  score BIGINT,
  summary TEXT NOT NULL DEFAULT '{}',
  error TEXT
);
CREATE INDEX audits_site ON audits (site_id, started_at);

CREATE TABLE audit_pages (
  audit_id TEXT NOT NULL,
  url TEXT NOT NULL,
  status BIGINT NOT NULL,
  final_url TEXT,
  ms BIGINT,
  bytes BIGINT,
  title TEXT,
  description TEXT,
  words BIGINT,
  in_sitemap INTEGER NOT NULL DEFAULT 0,
  pageviews BIGINT NOT NULL DEFAULT 0,
  revenue DOUBLE PRECISION NOT NULL DEFAULT 0,
  issues TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (audit_id, url)
);

-- ---- tracking domain ---------------------------------------------------------------------------
CREATE TABLE proxy_domains (
  site_id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'dns',
  provider TEXT NOT NULL DEFAULT 'dns',
  provider_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  since BIGINT NOT NULL,
  checked_at BIGINT NOT NULL DEFAULT 0,
  nudged_at BIGINT NOT NULL DEFAULT 0,
  fails BIGINT NOT NULL DEFAULT 0,
  active_at BIGINT NOT NULL DEFAULT 0,
  last_hit_at BIGINT NOT NULL DEFAULT 0,
  hits_day TEXT NOT NULL DEFAULT '',
  hits_today BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE proxy_orphans (
  provider_id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- ---- search engines ----------------------------------------------------------------------------
CREATE TABLE indexnow (
  site_id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  verified_at BIGINT,
  last_submit_at BIGINT,
  last_status TEXT
);

CREATE TABLE site_urls (
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  first_seen BIGINT NOT NULL,
  submitted_at BIGINT,
  PRIMARY KEY (site_id, path)
);

-- ---- grow (the AI agent) -----------------------------------------------------------------------
CREATE TABLE grow_setup (
  site_id TEXT PRIMARY KEY,
  goals TEXT NOT NULL DEFAULT '[]',
  updated_at BIGINT NOT NULL
);

CREATE TABLE grow_tests (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  site_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  score BIGINT NOT NULL,
  local INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  run_id TEXT,
  report TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (site_id, report_id)
);
CREATE INDEX grow_tests_site ON grow_tests (site_id, created_at, seq);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  started_at BIGINT NOT NULL,
  last_at BIGINT NOT NULL,
  ended_at BIGINT,
  score_start BIGINT,
  score_end BIGINT
);
CREATE INDEX agent_runs_site ON agent_runs (site_id, started_at);

CREATE TABLE agent_events (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  run_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  at BIGINT NOT NULL
);
CREATE INDEX agent_events_run ON agent_events (run_id, id);
CREATE INDEX agent_events_site ON agent_events (site_id);

CREATE TABLE agent_notes (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  site_id TEXT NOT NULL,
  run_id TEXT,
  author TEXT NOT NULL,
  rule TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  at BIGINT NOT NULL,
  read_at BIGINT
);
CREATE INDEX agent_notes_site ON agent_notes (site_id, at, seq);

CREATE TABLE deploys (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  site_id TEXT NOT NULL,
  source TEXT NOT NULL,
  sha TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT '',
  at BIGINT NOT NULL
);
CREATE INDEX deploys_site ON deploys (site_id, at, seq);

CREATE TABLE site_prints (
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  print TEXT NOT NULL,
  first_seen BIGINT NOT NULL,
  PRIMARY KEY (site_id, path, print)
);

CREATE TABLE grow_doors (
  site_id TEXT PRIMARY KEY,
  result TEXT NOT NULL,
  at BIGINT NOT NULL
);

CREATE TABLE grow_sitemap (
  site_id TEXT PRIMARY KEY,
  result TEXT NOT NULL,
  finished_at BIGINT NOT NULL
);

CREATE TABLE cli_devices (
  device_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  site_id TEXT,
  user_id TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  plan TEXT NOT NULL DEFAULT '',
  options TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT ''
);
CREATE INDEX cli_devices_expires ON cli_devices (expires_at);
CREATE INDEX cli_devices_site ON cli_devices (site_id);
`,
  },
  {
    // Supabase also serves the "public" schema over its own web API to anyone holding the project's public
    // key. Only this server should reach these tables: row security on (with no rules, that API sees nothing;
    // the server owns the tables and is not affected), and that API's roles get no access.
    id: '002_server_only',
    sql: LOCK_DOWN,
  },
  {
    // Public posts that link to a site (found by the post finder), and when each platform was last searched.
    id: '004_social_posts',
    sql: `
CREATE TABLE IF NOT EXISTS social_posts (
  site_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  community TEXT NOT NULL DEFAULT '',
  parent_id TEXT NOT NULL DEFAULT '',
  targets TEXT NOT NULL DEFAULT '[]',
  posted_at BIGINT NOT NULL,
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  score BIGINT,
  comments BIGINT,
  PRIMARY KEY (site_id, platform, external_id)
);
CREATE INDEX IF NOT EXISTS social_posts_site ON social_posts (site_id, platform, posted_at);

CREATE TABLE IF NOT EXISTS social_lookups (
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  checked_at BIGINT NOT NULL DEFAULT 0,
  next_at BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  found BIGINT NOT NULL DEFAULT 0,
  fails BIGINT NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_id, provider)
);
`,
  },
  {
    // Matching sales to visits without any change to the customer's checkout code.
    id: '005_payment_match',
    sql: `
-- An id from the address of a page a buyer saw while paying (a return page like ?payment_id=pay_1, a checkout page
-- like ?_ptxn=txn_1) and the visit it belongs to. Only the id is kept, never the rest of the address. Kept a week.
CREATE TABLE IF NOT EXISTS payment_returns (
  site_id TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  touch TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, ref_id)
);
CREATE INDEX IF NOT EXISTS payment_returns_at ON payment_returns (at);

-- Payments not matched to a visit yet, and what can still match them: a return page that comes in later, or another
-- try once the analytics database answers again. ids is "|id1|id2|". Never a raw email or IP. Kept three days.
CREATE TABLE IF NOT EXISTS payment_unmatched (
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  tx_id TEXT NOT NULL,
  ids TEXT NOT NULL DEFAULT '',
  facts TEXT NOT NULL DEFAULT '{}',
  at BIGINT NOT NULL,
  retry_at BIGINT,
  tries BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (site_id, provider, tx_id)
);
CREATE INDEX IF NOT EXISTS payment_unmatched_retry ON payment_unmatched (retry_at);
CREATE INDEX IF NOT EXISTS payment_unmatched_created ON payment_unmatched (created_at);
`,
  },
  {
    id: '006_grow_library',
    sql: `
-- What Grow knows about a site: Google's numbers fed by the owner's AI, page checks, search results, AI answers, jobs
-- and links. One small JSON document per kind, per site.
CREATE TABLE IF NOT EXISTS grow_library (
  site_id TEXT NOT NULL,
  doc TEXT NOT NULL,
  value TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, doc)
);
`,
  },
  {
    id: '007_server_keys',
    sql: `
-- Keys this server itself uses, set by its owner on a screen. Encrypted, like the customers' own.
CREATE TABLE IF NOT EXISTS server_keys (
  name TEXT PRIMARY KEY,
  value_enc TEXT NOT NULL,
  at BIGINT NOT NULL
);
`,
  },
  {
    id: '009_admin',
    sql: `
-- A paused account can't sign in, and its AIs and computers stop working, until it is turned back on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at BIGINT;
-- Where each sign-in came from: "Chrome on macOS in Mumbai".
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS city TEXT;
`,
  },
  {
    // The guard: what each page people visit is right now (fine, gone, sent to the home page, hidden from
    // search), when it was last fine, when it went wrong, and whether the owner said that was on purpose.
    id: '010_page_watch',
    sql: `
CREATE TABLE IF NOT EXISTS page_watch (
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  state TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  visits INTEGER NOT NULL DEFAULT 0,
  ok_at BIGINT,
  bad_since BIGINT,
  dismissed_at BIGINT,
  checked_at BIGINT NOT NULL,
  PRIMARY KEY (site_id, path)
);
`,
  },
  {
    // "Since you last looked": when each person last looked at each website, and the window they were told
    // about when they last came back (api/away.ts).
    id: '011_site_looks',
    sql: `
CREATE TABLE IF NOT EXISTS site_looks (
  user_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  active_at BIGINT NOT NULL,
  since_at BIGINT,
  back_at BIGINT,
  PRIMARY KEY (user_id, site_id)
);
`,
  },
  {
    // The few numbers the list of tests shows (each part's score, how many fixes and pages), kept beside the
    // report. The list used to read every whole report, up to sixty of them, each time the Grow tab opened
    // (grow/store.ts).
    id: '012_grow_test_summary',
    sql: `
ALTER TABLE grow_tests ADD COLUMN IF NOT EXISTS summary TEXT;
`,
  },
  {
    // Phones and computers a person switched notifications on for. Each belongs to one sign-in and ends with
    // it.
    id: '013_push_devices',
    sql: `
CREATE TABLE IF NOT EXISTS push_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  last_ok_at BIGINT,
  fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id);
CREATE INDEX IF NOT EXISTS push_devices_session ON push_devices (session);
`,
  },
  {
    // Private pages (private/private.ts): who opened an address only the owner should open, by place and
    // device (never an IP address), and what a stranger got the last time we tried each address from outside.
    id: '014_private_pages',
    sql: `
CREATE TABLE IF NOT EXISTS private_people (
  site_id TEXT NOT NULL,
  who TEXT NOT NULL,
  area TEXT NOT NULL,
  first_at BIGINT NOT NULL,
  last_at BIGINT NOT NULL,
  visits INTEGER NOT NULL DEFAULT 1,
  opened INTEGER NOT NULL DEFAULT 0,
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  last_path TEXT NOT NULL DEFAULT '',
  fresh INTEGER NOT NULL DEFAULT 0,
  told INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, who)
);
CREATE INDEX IF NOT EXISTS private_people_last ON private_people (site_id, last_at);
CREATE TABLE IF NOT EXISTS private_checks (
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  at BIGINT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (site_id, path)
);
`,
  },
  {
    // Paid data (DataForSEO first): every purchase is held against the caps before it is made, then settled
    // at what it really cost; and one shared pool of answers, so a question many customers ask is bought once
    // (spend/spend.ts).
    id: '017_spend',
    sql: `
CREATE TABLE IF NOT EXISTS spend (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  supplier TEXT NOT NULL,
  site_id TEXT,
  what TEXT NOT NULL,
  micros BIGINT NOT NULL,
  status TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS spend_day ON spend (day, supplier);
CREATE INDEX IF NOT EXISTS spend_month ON spend (month);
CREATE INDEX IF NOT EXISTS spend_site ON spend (site_id, month);
CREATE TABLE IF NOT EXISTS bought_answers (
  supplier TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  at BIGINT NOT NULL,
  until BIGINT NOT NULL,
  PRIMARY KEY (supplier, key)
);
CREATE INDEX IF NOT EXISTS bought_answers_until ON bought_answers (until);
`,
  },
  {
    // Who says the site's name, with the exact link and the sentence that says it (mentions/), and the names
    // it is searched by: the owner's own, or the one we read from the site, with how common the word is. A
    // table left by the old 𝕏 mentions (removed 2 Nov) has other columns: it goes first. This runs once,
    // before any new mention exists.
    id: '018_mentions',
    sql: `
DROP TABLE IF EXISTS mentions;
CREATE TABLE IF NOT EXISTS mentions (
  site_id TEXT NOT NULL,
  url TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',
  name TEXT NOT NULL,
  strength TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  posted_at BIGINT NOT NULL DEFAULT 0,
  found_at BIGINT NOT NULL,
  hidden BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (site_id, url)
);
CREATE INDEX IF NOT EXISTS mentions_site_posted ON mentions (site_id, posted_at);
CREATE TABLE IF NOT EXISTS mention_names (
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  owner BOOLEAN NOT NULL DEFAULT false,
  hits INTEGER NOT NULL DEFAULT -1,
  PRIMARY KEY (site_id, name)
);
`,
  },
  {
    // Copies of a site: addresses that sent hits with the site's own script (refused from the numbers), and
    // whether we proved it by opening the page (copies/copies.ts).
    id: '019_copies',
    sql: `
CREATE TABLE IF NOT EXISTS site_copies (
  site_id TEXT NOT NULL,
  host TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '',
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  hits BIGINT NOT NULL DEFAULT 0,
  people INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  checked_at BIGINT NOT NULL DEFAULT 0,
  told_at BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, host)
);
CREATE INDEX IF NOT EXISTS site_copies_due ON site_copies (status, checked_at);
`,
  },
  {
    // The site's name on other domains (mentions/domains.ts). What a domain is doesn't depend on who asks, so
    // each answer is kept once for everyone; a site keeps only what its owner said about one ("mine", or "not
    // related").
    id: '020_domains',
    sql: `
CREATE TABLE IF NOT EXISTS domain_checks (
  domain TEXT PRIMARY KEY,
  registered TEXT NOT NULL,
  created_at BIGINT,
  registrar TEXT NOT NULL DEFAULT '',
  ns TEXT NOT NULL DEFAULT '',
  record BOOLEAN NOT NULL DEFAULT false,
  http INTEGER NOT NULL DEFAULT 0,
  final_host TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  sale BOOLEAN NOT NULL DEFAULT false,
  scripts TEXT NOT NULL DEFAULT '',
  checked_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS domain_checks_checked ON domain_checks (checked_at);
CREATE TABLE IF NOT EXISTS site_domains (
  site_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  mark TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, domain)
);
`,
  },
  {
    // Your name on platforms (mentions/handles.ts): one answer per platform and name, shared by every site,
    // and each site's own marks.
    id: '021_handles',
    sql: `
CREATE TABLE IF NOT EXISTS handle_checks (
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '',
  created_at BIGINT,
  checked_at BIGINT NOT NULL,
  PRIMARY KEY (platform, name)
);
CREATE INDEX IF NOT EXISTS handle_checks_name ON handle_checks (name);
CREATE TABLE IF NOT EXISTS site_handles (
  site_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  mark TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, platform, name)
);
`,
  },
  {
    // Signed-in users, sealed (ingest/identity.ts): a box only the owner's key opens, the roles, and a flag
    // for rows this version wrote. The readable details column stays until no older version can run; it is
    // emptied as rows are locked.
    id: '022_sealed_identity',
    sql: `
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS box TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS roles TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS sealed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE identities ADD COLUMN IF NOT EXISTS sealed BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS profiles_unsealed ON profiles (site_id) WHERE NOT sealed;
CREATE INDEX IF NOT EXISTS identities_unsealed ON identities (site_id) WHERE NOT sealed;
`,
  },
  {
    // The job queue (ops/queue.ts): work that may wait, shared by every server and kept over a restart. A
    // worker takes a job with FOR UPDATE SKIP LOCKED and holds a lease while it runs; the id is chosen by the
    // sender, so sending a job twice while it waits or runs adds nothing.
    id: '023_jobs',
    sql: `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  site_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'waiting',
  run_at BIGINT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  max_tries INTEGER NOT NULL DEFAULT 3,
  lease_until BIGINT,
  worker TEXT,
  error TEXT NOT NULL DEFAULT '',
  progress TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (run_at) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS jobs_leases ON jobs (lease_until) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS jobs_kept ON jobs (updated_at) WHERE state IN ('done', 'failed');
CREATE INDEX IF NOT EXISTS jobs_site ON jobs (site_id);
`,
  },
  {
    // The AI answer watch (aiwatch/): buyer questions asked of ChatGPT, Gemini and Google AI Mode. A question
    // is one row for everyone who watches it (the shared pool): asked once a day, or once a week when its
    // answer stopped moving. What each AI answered is kept once per question per day; what that answer did
    // with each website (named, the pick, its place, who else) is kept per site.
    id: '024_ai_watch',
    sql: `
CREATE TABLE IF NOT EXISTS ai_questions (
  id TEXT PRIMARY KEY,
  engine TEXT NOT NULL,
  question TEXT NOT NULL,
  location INTEGER NOT NULL,
  language TEXT NOT NULL,
  every_days INTEGER NOT NULL DEFAULT 1,
  same_runs INTEGER NOT NULL DEFAULT 0,
  names_key TEXT NOT NULL DEFAULT '',
  next_at BIGINT NOT NULL,
  last_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_questions_due ON ai_questions (next_at);
CREATE TABLE IF NOT EXISTS ai_watch (
  site_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  added_at BIGINT NOT NULL,
  PRIMARY KEY (site_id, question_id)
);
CREATE INDEX IF NOT EXISTS ai_watch_question ON ai_watch (question_id);
CREATE TABLE IF NOT EXISTS ai_answers (
  question_id TEXT NOT NULL,
  day TEXT NOT NULL,
  markdown TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  brands TEXT NOT NULL DEFAULT '[]',
  model TEXT NOT NULL DEFAULT '',
  at BIGINT NOT NULL,
  PRIMARY KEY (question_id, day)
);
CREATE TABLE IF NOT EXISTS ai_readings (
  site_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  day TEXT NOT NULL,
  named BOOLEAN NOT NULL,
  recommended BOOLEAN NOT NULL,
  position INTEGER,
  others TEXT NOT NULL DEFAULT '[]',
  sources TEXT NOT NULL DEFAULT '[]',
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, question_id, day)
);
CREATE INDEX IF NOT EXISTS ai_readings_site ON ai_readings (site_id, at);
`,
  },
  {
    // The rulebook, kept honest (brain/rulebook.ts): what last week's reading of each claim's page found.
    id: '025_rulebook',
    sql: `
CREATE TABLE IF NOT EXISTS rule_checks (
  claim_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  checked_at BIGINT NOT NULL,
  changed_at BIGINT
);
`,
  },
  {
    // Releases (grow/deploys.ts) say which pages they changed, for the Seen-It Clock (grow/seen.ts). Postgres
    // itself refuses to change or remove one; the only way out is the whole website being deleted
    // (sites/purge.ts removes a site's rows after it is marked deleted, and a site row already gone frees its
    // rows too).
    id: '027_release_trials',
    sql: `
ALTER TABLE deploys ADD COLUMN IF NOT EXISTS pages TEXT NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  site_id TEXT NOT NULL,
  deploy_id TEXT NOT NULL UNIQUE,
  measure TEXT NOT NULL,
  direction TEXT NOT NULL,
  size INTEGER NOT NULL,
  page TEXT NOT NULL,
  days INTEGER NOT NULL,
  author TEXT NOT NULL,
  at BIGINT NOT NULL,
  prev TEXT NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (site_id, prev)
);
CREATE INDEX IF NOT EXISTS predictions_site ON predictions (site_id, seq);
CREATE OR REPLACE FUNCTION predictions_locked() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM sites WHERE id = OLD.site_id AND deleted_at IS NULL) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'a prediction is locked: it can never be changed or removed';
END;
$$;
DROP TRIGGER IF EXISTS predictions_locked ON predictions;
CREATE TRIGGER predictions_locked BEFORE UPDATE OR DELETE ON predictions FOR EACH ROW EXECUTE FUNCTION predictions_locked();
`,
  },
  {
    // The brain (notice/): each site's night, and what it noticed, with each finding's receipt.
    id: '029_notice',
    sql: `
CREATE TABLE IF NOT EXISTS notice_days (
  site_id TEXT NOT NULL,
  day TEXT NOT NULL,
  ran_at BIGINT NOT NULL,
  fired INTEGER NOT NULL DEFAULT 0,
  shown INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  bar REAL NOT NULL DEFAULT 0,
  per_month REAL NOT NULL DEFAULT 0,
  skipped TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (site_id, day)
);
CREATE INDEX IF NOT EXISTS notice_days_day ON notice_days (day);
CREATE TABLE IF NOT EXISTS notice_findings (
  site_id TEXT NOT NULL,
  id TEXT NOT NULL,
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  level TEXT NOT NULL,
  insight TEXT NOT NULL,
  receipt TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, id)
);
CREATE INDEX IF NOT EXISTS notice_findings_site ON notice_findings (site_id, day);
`,
  },
  {
    // Keywords waiting for Google Ads' numbers (grow/bought.ts): one row per keyword and site that wants it,
    // so a task of 1,000 keywords is shared by every site that asked, and each site gets its own back. most:
    // the biggest task it may go in; a task DataForSEO refused is split in two, so one bad keyword can't hold
    // back the rest.
    id: '032_bought_wants',
    sql: `
CREATE TABLE IF NOT EXISTS bought_wants (
  location INTEGER NOT NULL,
  language TEXT NOT NULL,
  keyword TEXT NOT NULL,
  site_id TEXT NOT NULL,
  at BIGINT NOT NULL,
  most INTEGER NOT NULL DEFAULT 1000,
  PRIMARY KEY (location, language, keyword, site_id)
);
CREATE INDEX IF NOT EXISTS bought_wants_at ON bought_wants (location, language, most, at);
CREATE INDEX IF NOT EXISTS bought_wants_site ON bought_wants (site_id);
`,
  },
  {
    // Vercel (vercel/): each site's Vercel project, found by the project id a webhook names (one lookup per
    // delivery, indexed). owner_id is the Vercel team, or the person for a personal account, that installed
    // it. install_hash is the installation's id hashed, so "removed on Vercel" finds its sites; the id itself
    // is kept only encrypted, in integrations. deploys.ref is a platform's own id for a release: the same
    // Vercel deployment told twice is one release, even when two deliveries arrive at the same moment (the
    // unique index decides).
    id: '040_vercel',
    sql: `
CREATE TABLE IF NOT EXISTS vercel_links (
  site_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  install_hash TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS vercel_links_project ON vercel_links (project_id);
CREATE INDEX IF NOT EXISTS vercel_links_install ON vercel_links (install_hash);
ALTER TABLE deploys ADD COLUMN IF NOT EXISTS ref TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS deploys_ref ON deploys (site_id, ref) WHERE ref <> '';
`,
  },
  {
    // Pinned trackers (ingest/pins.ts): each build of rt.js that was served, by the first 16 hex of its
    // sha256, with its fingerprint, so /js/rt-<id>.js keeps answering with exactly those bytes after later
    // deploys. 041 is kept for the Razorpay sign-in, still being built.
    id: '042_tracker_builds',
    sql: `
CREATE TABLE IF NOT EXISTS tracker_builds (
  id TEXT PRIMARY KEY,
  integrity TEXT NOT NULL,
  body TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS tracker_builds_at ON tracker_builds (at);
`,
  },
  {
    // The weekly accuracy job for the name finder (mentions/accuracy.ts): each platform's last week on the
    // labelled names. A platform under 95% right is shown only as a link (mentions/hidden.ts).
    id: '043_source_accuracy',
    sql: `
CREATE TABLE IF NOT EXISTS source_accuracy (
  source TEXT PRIMARY KEY,
  asked INTEGER NOT NULL,
  clear INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  wrong TEXT NOT NULL DEFAULT '[]',
  measured_at BIGINT NOT NULL
);
`,
  },
  {
    // The idea check (journey/idea.ts): the owner's own answer to each of the six questions, one row per site
    // and question. An empty answer removes the row.
    id: '044_idea_answers',
    sql: `
CREATE TABLE IF NOT EXISTS idea_answers (
  site_id TEXT NOT NULL,
  q TEXT NOT NULL,
  answer TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (site_id, q)
);
`,
  },
  {
    // Campaigns (grow/campaigns.ts): a goal, a target, its days and its blocks (JSON: [{kind, value}], at
    // most 6). At most 20 a site; deleted with the site.
    id: '045_campaigns',
    sql: `
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  measure TEXT NOT NULL,
  target BIGINT NOT NULL,
  starts TEXT NOT NULL,
  ends TEXT NOT NULL,
  bricks TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS campaigns_site ON campaigns (site_id, starts);
`,
  },
  {
    // The fan-out atlas (atlas/atlas.ts): the searches ChatGPT ran and the pages they brought back, kept with
    // the answer (one row per question per day, shared by every site that watches it); and for each site's
    // reading, whether its pages were found and cited. NULL: the engine doesn't say (Gemini, AI Mode), never
    // "no".
    id: '028_fanout_atlas',
    sql: `
ALTER TABLE ai_answers ADD COLUMN IF NOT EXISTS searches TEXT;
ALTER TABLE ai_answers ADD COLUMN IF NOT EXISTS retrieved TEXT;
ALTER TABLE ai_readings ADD COLUMN IF NOT EXISTS found BOOLEAN;
ALTER TABLE ai_readings ADD COLUMN IF NOT EXISTS picked BOOLEAN;
`,
  },
  {
    // Recording keys kept with passkeys (rec/keys.ts, packages/shared/src/passkey.ts). passkey_keys: a
    // person's public half, made in their browser from a passkey's secret, and the input it was made with;
    // never the secret. key_shares: a site's code locked to one of those public halves. Gone with the site,
    // the person, or their place in the workspace.
    id: '046_passkey_keys',
    sql: `
CREATE TABLE IF NOT EXISTS passkey_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  salt TEXT NOT NULL,
  public_key TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS passkey_keys_credential ON passkey_keys (user_id, credential_id);
CREATE TABLE IF NOT EXISTS key_shares (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  lock_key TEXT NOT NULL,
  box TEXT NOT NULL,
  shared_by TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS key_shares_one ON key_shares (site_id, key_id, lock_key);
CREATE INDEX IF NOT EXISTS key_shares_user ON key_shares (user_id);
`,
  },
  {
    id: '047_waitlist',
    sql: `
CREATE TABLE IF NOT EXISTS server_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at BIGINT NOT NULL
);
`,
  },
  {
    // Signing in (auth/code.ts, auth/passkeys.ts, auth/browsers.ts) and the first weeks' letters.
    // auth_tokens: ask_hash and code_hash are fingerprints, tries counts wrong numbers typed. passkeys: the
    // public half only. known_browsers: a fingerprint of a random name each browser is given, to tell a new
    // one from an old one. letters_sent: each letter once per person (and site). mail_days: how many mails
    // went out, per UTC day.
    id: '048_sign_in',
    sql: `
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS ask_hash TEXT;
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_hash TEXT;
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS tries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS auth_tokens_ask ON auth_tokens (ask_hash) WHERE ask_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT,
  synced BOOLEAN NOT NULL DEFAULT false,
  name TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  used_at BIGINT
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
CREATE TABLE IF NOT EXISTS known_browsers (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser TEXT NOT NULL,
  first_at BIGINT NOT NULL,
  seen_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, browser)
);
`,
  },
  {
    // Which browser a sign-in is in (auth/browsers.ts), so signing in again there ends the one before.
    id: '050_session_browser',
    sql: `ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS browser TEXT;`,
  },
  {
    // The map each website doesn't have to make (getfound/map.ts), and every move of a page into or out of
    // Google.
    id: '051_site_maps',
    sql: `
CREATE TABLE IF NOT EXISTS site_maps (
  site_id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL DEFAULT '',
  pages TEXT NOT NULL DEFAULT '[]',
  count INTEGER NOT NULL DEFAULT 0,
  print TEXT NOT NULL DEFAULT '',
  built_at BIGINT,
  changed_at BIGINT,
  stale_at BIGINT,
  tag TEXT,
  proven_at BIGINT,
  sent_at BIGINT,
  read_at BIGINT,
  trouble TEXT,
  tried_at BIGINT,
  asked_day TEXT NOT NULL DEFAULT '',
  asked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS site_maps_built ON site_maps (built_at);
CREATE INDEX IF NOT EXISTS site_maps_stale ON site_maps (built_at) WHERE stale_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS page_moves (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id TEXT NOT NULL,
  path TEXT NOT NULL,
  was TEXT NOT NULL,
  stage TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  seen_before BIGINT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_moves_site ON page_moves (site_id, at DESC);
`,
  },
  {
    // What parts the pages Google kept from the ones it put aside, on this site (getfound/gate.ts): worked
    // out once a round, read by the screen and the owner's AI.
    id: '052_page_gate',
    sql: 'ALTER TABLE site_maps ADD COLUMN IF NOT EXISTS gate TEXT;',
  },
  {
    // A site's other addresses (copies/copies.ts): what a spare one tells Google about itself, and how many
    // people came to it from a search or an AI answer.
    id: '053_other_addresses',
    sql: "ALTER TABLE site_copies ADD COLUMN IF NOT EXISTS tells TEXT NOT NULL DEFAULT ''; ALTER TABLE site_copies ADD COLUMN IF NOT EXISTS found BIGINT NOT NULL DEFAULT 0;",
  },
  {
    // The report a client gets: one a period for each site, its numbers frozen when it was made, what a
    // person wrote on it, and what the client pressed. `token` is the whole key to the link: long, random,
    // one report.
    id: '054_client_reports',
    sql: `
CREATE TABLE IF NOT EXISTS client_reports (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  period TEXT NOT NULL,
  facts TEXT NOT NULL,
  words TEXT NOT NULL,
  replies TEXT NOT NULL,
  made_at BIGINT NOT NULL,
  made_by TEXT NOT NULL DEFAULT '',
  sent_at BIGINT,
  opens INTEGER NOT NULL DEFAULT 0,
  first_open_at BIGINT,
  last_open_at BIGINT,
  read_at BIGINT,
  UNIQUE (site_id, period)
);
`,
  },
  {
    // Which repository a site is built from (connect/github.ts), by GitHub's own two numbers: a signed
    // release message carries both, and finds its site with them.
    id: '055_github_links',
    sql: `
CREATE TABLE IF NOT EXISTS github_links (
  site_id TEXT PRIMARY KEY,
  installation TEXT NOT NULL,
  repository TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS github_links_repo ON github_links (installation, repository);
`,
  },
  {
    // When a name was last seen free (mentions/domains.ts), so a name that is taken now is known to be newly
    // taken.
    id: '056_name_was_free',
    sql: `
ALTER TABLE domain_checks ADD COLUMN IF NOT EXISTS free_at BIGINT;
UPDATE domain_checks SET free_at = checked_at WHERE registered = 'no' AND free_at IS NULL;
`,
  },
  {
    id: '057_plan_sizes',
    sql: `
ALTER TABLE spend ADD COLUMN IF NOT EXISTS team_id TEXT;
ALTER TABLE spend ADD COLUMN IF NOT EXISTS paid BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS spend_team ON spend (team_id, month);
CREATE TABLE IF NOT EXISTS meters (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  what TEXT NOT NULL,
  n BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, month, what)
);
`,
  },
  {
    // What stood on Google's page one, for everybody together (grow/pageone.ts): a quarter, what the search
    // asked for ("calculator"), and how many page ones, or results of one kind. Counts only: no search, site
    // or person.
    id: '058_page_one',
    sql: `
CREATE TABLE IF NOT EXISTS page_one (
  quarter TEXT NOT NULL,
  sign TEXT NOT NULL,
  what TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (quarter, sign, what)
);
`,
  },
  {
    id: '059_free_days',
    sql: `
ALTER TABLE spend ADD COLUMN IF NOT EXISTS free BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS spend_free ON spend (team_id, day) WHERE free;
`,
  },
  {
    // Blind tests (aiwatch/blind.ts): one row for each time a page's words were set among others' for a
    // question. While open, data holds which letter is whose; once done, what each page got in each round.
    id: '061_blind',
    sql: `
CREATE TABLE IF NOT EXISTS blind_tests (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  question TEXT NOT NULL,
  page TEXT NOT NULL,
  how TEXT NOT NULL,
  state TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  done_at BIGINT
);
CREATE INDEX IF NOT EXISTS blind_tests_site ON blind_tests (site_id, done_at);
`,
  },
  {
    // Robots found by looking at all visits together (robots/keepout.ts): one row for each, however many
    // names it used. Its visits are out of the numbers, whole, in ClickHouse's set_aside, until "these are
    // people" puts them back.
    id: '062_robots',
    sql: `
CREATE TABLE IF NOT EXISTS robots (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  shape TEXT NOT NULL,
  state TEXT NOT NULL,
  make TEXT NOT NULL DEFAULT '',
  visits INTEGER NOT NULL,
  pages TEXT NOT NULL DEFAULT '[]',
  countries TEXT NOT NULL DEFAULT '[]',
  look TEXT NOT NULL DEFAULT '{}',
  sids TEXT NOT NULL DEFAULT '[]',
  odds DOUBLE PRECISION NOT NULL,
  first_at BIGINT NOT NULL,
  last_at BIGINT NOT NULL,
  found_at BIGINT NOT NULL,
  decided_at BIGINT,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS robots_site ON robots (site_id, last_at);
CREATE TABLE IF NOT EXISTS robot_looks (
  site_id TEXT PRIMARY KEY,
  looked_at BIGINT NOT NULL
);
`,
  },
  {
    // A computer starts on Pro (every screen), a phone on Simple (the few numbers that matter). The two
    // columns are when somebody chose the other one there. `tour_at` is when they were asked about the short
    // tour, so nobody is asked twice, on any device.
    id: '064_simple_or_pro',
    sql: `
ALTER TABLE users ADD COLUMN IF NOT EXISTS simple_on_pc_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pro_on_phone_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tour_at BIGINT;
`,
  },
  {
    id: '065_one_person',
    sql: `
CREATE INDEX IF NOT EXISTS known_browsers_browser ON known_browsers (browser);
`,
  },
  {
    // born: the website's id where a prediction was locked, when that was another server (move/unpack.ts).
    // Its hash is made with that id, so the receipt handed out back then still proves the same thing here.
    id: '066_born',
    sql: `
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS born TEXT NOT NULL DEFAULT '';
`,
  },
];
