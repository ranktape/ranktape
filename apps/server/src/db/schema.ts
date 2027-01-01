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
  plan TEXT NOT NULL DEFAULT 'trial',
  billing_status TEXT NOT NULL DEFAULT 'trialing',
  trial_ends_at BIGINT,
  current_period_end BIGINT,
  billing_provider TEXT,
  billing_customer_id TEXT,
  billing_subscription_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX teams_subscription ON teams (billing_subscription_id);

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

CREATE TABLE usage (
  team_id TEXT NOT NULL,
  month TEXT NOT NULL,
  events BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, month)
);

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
    id: '002_server_only',
    sql: LOCK_DOWN,
  },
  {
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
    id: '008_ops_audit',
    sql: `
-- What the owner did on the Ops screen (extend a trial, sign someone out), shown on each person and kept for good.
CREATE TABLE IF NOT EXISTS ops_audit (
  id BIGSERIAL PRIMARY KEY,
  at BIGINT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ops_audit_target ON ops_audit (target, at);
`,
  },
  {
    id: '009_admin',
    sql: `
-- The admin's own sign-ins (/admin): apart from customers' sessions, shorter, and tied to one browser.
CREATE TABLE IF NOT EXISTS admin_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  csrf TEXT NOT NULL,
  ua_hash TEXT NOT NULL,
  ip TEXT,
  ua TEXT,
  country TEXT,
  city TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  reauth_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS admin_sessions_user ON admin_sessions (user_id, created_at);

-- What people do in RankTape (sign-ins and failed ones, sites, AIs, plans), so the admin can follow any account.
CREATE TABLE IF NOT EXISTS activity (
  id BIGSERIAL PRIMARY KEY,
  at BIGINT NOT NULL,
  kind TEXT NOT NULL,
  user_id TEXT,
  team_id TEXT,
  email TEXT,
  ip TEXT,
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS activity_user ON activity (user_id, at);
CREATE INDEX IF NOT EXISTS activity_team ON activity (team_id, at);
CREATE INDEX IF NOT EXISTS activity_at ON activity (at);
CREATE INDEX IF NOT EXISTS activity_kind ON activity (kind, at);

-- Each day a person used the dashboard: one row per person per day (UTC).
CREATE TABLE IF NOT EXISTS user_days (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  first_at BIGINT NOT NULL,
  last_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS user_days_day ON user_days (day);

-- Notes the admin keeps about a person.
CREATE TABLE IF NOT EXISTS admin_notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_notes_user ON admin_notes (user_id, at);

-- A paused account can't sign in, and its AIs and computers stop working, until the admin turns it back on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_why TEXT;
-- Where each sign-in came from, so the admin sees "Chrome on macOS in Mumbai".
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS city TEXT;
`,
  },
  {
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
    id: '012_grow_test_summary',
    sql: `
ALTER TABLE grow_tests ADD COLUMN IF NOT EXISTS summary TEXT;
`,
  },
  {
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
    id: '015_daily_pdf',
    sql: `
INSERT INTO alerts (id, site_id, kind, name, config, channels, enabled, created_by, created_at, state)
SELECT x.id, x.site_id, 'pdf_report', 'Daily PDF', '{"hour":8}', x.channels, 1, NULL, x.at, '{}'
FROM (
  SELECT 'p' || substr(md5(s.id || 'pdf'), 1, 9) AS id, s.id AS site_id,
         (extract(epoch from now()) * 1000)::bigint AS at,
         (SELECT COALESCE(jsonb_agg(DISTINCT c)::text, '[]')
            FROM alerts r, jsonb_array_elements(r.channels::jsonb) c
           WHERE r.site_id = s.id AND r.kind = 'report' AND c->>'type' = 'email') AS channels
  FROM sites s JOIN teams t ON t.id = s.team_id
  WHERE t.plan <> 'trial'
    AND (t.billing_status = 'active' OR (t.billing_status = 'canceled' AND t.current_period_end > (extract(epoch from now()) * 1000)))
    AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.site_id = s.id AND a.kind = 'pdf_report')
) x
WHERE x.channels <> '[]';
`,
  },
  {
    id: '016_love',
    sql: `
CREATE TABLE IF NOT EXISTS love_answers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  paying INTEGER NOT NULL DEFAULT 0,
  days_used INTEGER NOT NULL DEFAULT 0,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS love_answers_at ON love_answers (at);
CREATE INDEX IF NOT EXISTS love_answers_user ON love_answers (user_id, at);
CREATE TABLE IF NOT EXISTS love_asks (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  next_at BIGINT NOT NULL,
  skips INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_screens (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  view TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, view)
);
CREATE INDEX IF NOT EXISTS user_screens_day ON user_screens (day);
`,
  },
  {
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
    id: '038_first_steps',
    sql: `
ALTER TABLE activity ADD COLUMN IF NOT EXISTS site_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS activity_site_once ON activity (site_id, kind) WHERE site_id IS NOT NULL;
`,
  },
  {
    id: '039_user_feel',
    sql: `
CREATE TABLE IF NOT EXISTS user_feel (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  last_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, day, kind)
);
CREATE INDEX IF NOT EXISTS user_feel_day ON user_feel (day);
`,
  },
  {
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
    id: '028_fanout_atlas',
    sql: `
ALTER TABLE ai_answers ADD COLUMN IF NOT EXISTS searches TEXT;
ALTER TABLE ai_answers ADD COLUMN IF NOT EXISTS retrieved TEXT;
ALTER TABLE ai_readings ADD COLUMN IF NOT EXISTS found BOOLEAN;
ALTER TABLE ai_readings ADD COLUMN IF NOT EXISTS picked BOOLEAN;
`,
  },
  {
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
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
  link TEXT NOT NULL,
  asked_at BIGINT NOT NULL,
  confirmed_at BIGINT,
  page TEXT NOT NULL DEFAULT '',
  came_from TEXT NOT NULL DEFAULT '',
  mails INTEGER NOT NULL DEFAULT 0,
  mailed_at BIGINT,
  failed INTEGER NOT NULL DEFAULT 0,
  used_at BIGINT,
  used_by TEXT,
  told_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_link ON waitlist (link);
CREATE INDEX IF NOT EXISTS waitlist_asked ON waitlist (asked_at);
CREATE TABLE IF NOT EXISTS server_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at BIGINT NOT NULL
);
`,
  },
  {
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
CREATE TABLE IF NOT EXISTS letters_sent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  letter TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT '',
  at BIGINT NOT NULL,
  PRIMARY KEY (user_id, letter, about)
);
CREATE TABLE IF NOT EXISTS mail_days (
  day TEXT PRIMARY KEY,
  sent INTEGER NOT NULL
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS letters_off_at BIGINT;
`,
  },
  {
    id: '049_mail_heard',
    sql: `
CREATE TABLE IF NOT EXISTS mail_heard (
  mail TEXT NOT NULL,
  who TEXT NOT NULL,
  state TEXT NOT NULL,
  rank INTEGER NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  sent_at BIGINT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (mail, who)
);
CREATE INDEX IF NOT EXISTS mail_heard_who ON mail_heard (who, sent_at DESC);
CREATE INDEX IF NOT EXISTS mail_heard_at ON mail_heard (sent_at);
`,
  },
  {
    id: '050_session_browser',
    sql: `ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS browser TEXT;`,
  },
  {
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
    id: '052_page_gate',
    sql: 'ALTER TABLE site_maps ADD COLUMN IF NOT EXISTS gate TEXT;',
  },
  {
    id: '053_other_addresses',
    sql: "ALTER TABLE site_copies ADD COLUMN IF NOT EXISTS tells TEXT NOT NULL DEFAULT ''; ALTER TABLE site_copies ADD COLUMN IF NOT EXISTS found BIGINT NOT NULL DEFAULT 0;",
  },
  {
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
    id: '056_name_was_free',
    sql: `
ALTER TABLE domain_checks ADD COLUMN IF NOT EXISTS free_at BIGINT;
UPDATE domain_checks SET free_at = checked_at WHERE registered = 'no' AND free_at IS NULL;
`,
  },
  {
    id: '057_plan_sizes',
    sql: `
ALTER TABLE teams ADD COLUMN IF NOT EXISTS plan_events BIGINT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_every TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_next TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_currency TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS over_at BIGINT;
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
    id: '060_tried',
    sql: `
CREATE TABLE IF NOT EXISTS tried (
  website TEXT PRIMARY KEY,
  team_id TEXT,
  who TEXT,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS tried_team ON tried (team_id);
`,
  },
  {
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
    id: '063_two_plans',
    sql: `
ALTER TABLE teams ADD COLUMN IF NOT EXISTS plan_extras TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS plan_gift TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS trial_started_at BIGINT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS kept_sites TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_event_at BIGINT;
CREATE TABLE IF NOT EXISTS trials (
  team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  started_at BIGINT NOT NULL,
  ends_at BIGINT NOT NULL,
  websites TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS billing_heard (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  type TEXT NOT NULL,
  team_id TEXT,
  subscription_id TEXT,
  said TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS billing_heard_team ON billing_heard (team_id, at);
UPDATE teams SET plan_gift = '{"questions":1,"rivals":1,"keywords":1,"recordings":1,"aiCalls":1,"looks":1}'
 WHERE plan = 'growth' AND plan_events = 400000 AND billing_subscription_id IS NOT NULL AND plan_gift IS NULL;
UPDATE teams SET plan_gift = '{"questions":3,"rivals":2,"keywords":1,"recordings":1,"aiCalls":1,"looks":2}'
 WHERE plan = 'growth' AND plan_events = 1000000 AND billing_subscription_id IS NOT NULL AND plan_gift IS NULL;
`,
  },
  {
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
CREATE TABLE IF NOT EXISTS person_signs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  sign TEXT NOT NULL,
  seen_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, kind, sign)
);
CREATE INDEX IF NOT EXISTS person_signs_sign ON person_signs (kind, sign);
CREATE TABLE IF NOT EXISTS person_apart (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (user_id, other_id)
);
CREATE INDEX IF NOT EXISTS person_apart_other ON person_apart (other_id);
CREATE INDEX IF NOT EXISTS known_browsers_browser ON known_browsers (browser);
ALTER TABLE teams ADD COLUMN IF NOT EXISTS hobby_sites INTEGER;
UPDATE teams SET hobby_sites = 2 WHERE plan IN ('hobby', 'trial') AND (SELECT count(*) FROM sites s WHERE s.team_id = teams.id) >= 2;
`,
  },
  {
    id: '066_born',
    sql: `
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS born TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: '067_starts_with',
    sql: `
ALTER TABLE teams ADD COLUMN IF NOT EXISTS starts_with TEXT;
`,
  },
];
