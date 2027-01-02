import { isOurCli } from '../auth/ai-apps';
import { db, getSite } from '../db/app';
import { publish } from '../live/live';
import { tell } from '../lib/fellback';

/**
 * What the owner's AI did on their website, in plain words, from both doors: the command line (an API key)
 * and MCP (a connected AI app). Before this, the dashboard only knew about work an AI chose to report as a
 * "run", so an AI that tested the site yesterday still showed "4 days ago". Now every call is written down by
 * itself, so the screen says what really happened and when, and changes the moment it happens.
 *
 * Kept small: one document per site holding the newest rows, written a moment after the last call (an AI
 * makes calls in bursts), and nothing is kept after the website is deleted.
 */

export type ActKind = 'read' | 'test' | 'map' | 'send' | 'run' | 'ship' | 'step' | 'setup';

export interface AiAct {
  /** the last time it happened */
  at: number;
  /** the first time, when the same thing happened several times in a row */
  first: number;
  /** how many times in a row */
  n: number;
  /** "Claude Code", "Claude", "Cursor": the AI, never the computer's name */
  who: string;
  via: 'cli' | 'mcp';
  what: string;
  kind: ActKind;
  /** a few words the server knows for sure ("Score 90"), or the AI's own short note */
  detail?: string;
  ok: boolean;
}

/** How many rows a site keeps. A busy day of an AI's work, not a log of everything ever. */
export const KEEP = 150;
/** The same thing again within this long is one row that counts up, not a new row. */
export const SAME_MS = 3 * 60_000;
/** Written to the database this long after the last call, so a burst of calls is one write. */
const SAVE_AFTER_MS = 2_000;

const DOC = 'activity';

interface Kept {
  rows: AiAct[];
  ready: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
  used: number;
}

const kept = new Map<string, Kept>();

function parse(raw: string | undefined): AiAct[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as { rows?: AiAct[] };
    return Array.isArray(v.rows)
      ? v.rows.filter((r) => r && typeof r.at === 'number' && typeof r.what === 'string')
      : [];
  } catch {
    return [];
  }
}

/** The rows for a site, read from the database once and then kept, so a call costs no extra trip. */
function entry(siteId: string): Kept {
  let e = kept.get(siteId);
  if (e) {
    e.used = Date.now();
    return e;
  }
  const fresh: Kept = { rows: [], ready: Promise.resolve(), timer: null, used: Date.now() };
  fresh.ready = db
    .get<{ value: string }>('SELECT value FROM grow_library WHERE site_id = ? AND doc = ?', siteId, DOC)
    .then((row) => {
      // Rows noted while the read was on its way come after the saved ones.
      fresh.rows = merge(parse(row?.value), fresh.rows);
    })
    .catch((err) => console.error('[activity] read', (err as Error).message));
  kept.set(siteId, fresh);
  if (kept.size > 2000) prune(Date.now());
  return fresh;
}

function prune(now: number): void {
  for (const [id, e] of kept) if (!e.timer && now - e.used > 60 * 60_000) kept.delete(id);
}

/** Saved rows first, then the new ones folded in the same way a live call would be. */
function merge(saved: AiAct[], fresh: AiAct[]): AiAct[] {
  let rows = saved.slice(-KEEP);
  for (const r of fresh) rows = fold(rows, r);
  return rows;
}

/** Add one call: the same thing again soon after counts up the last row instead of adding one. */
export function fold(rows: AiAct[], a: AiAct): AiAct[] {
  const last = rows[rows.length - 1];
  if (
    last &&
    last.what === a.what &&
    last.who === a.who &&
    last.ok === a.ok &&
    last.detail === a.detail &&
    a.at - last.at <= SAME_MS
  ) {
    return [...rows.slice(0, -1), { ...last, at: a.at, n: last.n + a.n }];
  }
  return [...rows, a].slice(-KEEP);
}

async function save(siteId: string): Promise<void> {
  const e = kept.get(siteId);
  if (!e) return;
  e.timer = null;
  // A website deleted meanwhile keeps nothing.
  const site = getSite(siteId);
  if (!site || site.id !== siteId) {
    kept.delete(siteId);
    return;
  }
  try {
    await db.run(
      'INSERT INTO grow_library (site_id, doc, value, at) VALUES (?, ?, ?, ?) ON CONFLICT(site_id, doc) DO UPDATE SET value = excluded.value, at = excluded.at',
      siteId,
      DOC,
      JSON.stringify({ rows: e.rows }),
      Date.now(),
    );
  } catch (err) {
    console.error('[activity] save', (err as Error).message);
  }
}

/**
 * Write one thing the AI did. Never waits and never throws: the AI's own call must not slow down or fail for
 * it.
 */
export function noteAct(siteId: string, act: Omit<AiAct, 'first' | 'n' | 'at'> & { at?: number }): void {
  const at = act.at ?? Date.now();
  const row: AiAct = {
    ...act,
    what: clip(act.what, 80),
    who: clip(act.who, 40) || 'Your AI',
    at,
    first: at,
    n: 1,
    ...(act.detail ? { detail: clip(act.detail, 140) } : {}),
  };
  if (!row.detail) delete row.detail;
  const e = entry(siteId);
  e.rows = fold(e.rows, row);
  publish(siteId, 'ai', row);
  if (e.timer) clearTimeout(e.timer);
  e.timer = setTimeout(() => {
    void e.ready.then(() => save(siteId));
  }, SAVE_AFTER_MS);
}

/** The newest rows, newest last. */
export async function activityOf(siteId: string): Promise<AiAct[]> {
  const e = entry(siteId);
  await e.ready;
  return e.rows;
}

/** A website was deleted: drop what is kept and never write it again. */
export function forgetActivity(siteId?: string): void {
  if (!siteId) {
    for (const e of kept.values()) if (e.timer) clearTimeout(e.timer);
    kept.clear();
    return;
  }
  const e = kept.get(siteId);
  if (e?.timer) clearTimeout(e.timer);
  kept.delete(siteId);
}

/** Words an AI or a stranger sent, made safe to show on one line. */
export function clip(text: string, max: number): string {
  const one = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/** "4 areas · 12 rivals": what a saved market map holds, for the AI's line. */
export function mapNote(p: { areas: Array<{ rivals: Array<{ name: string }> }> }): string {
  const rivals = new Set(p.areas.flatMap((a) => a.rivals.map((r) => r.name.toLowerCase()))).size;
  return `${p.areas.length} ${p.areas.length === 1 ? 'area' : 'areas'} · ${rivals} ${rivals === 1 ? 'rival' : 'rivals'}`;
}

// who is calling

/** The AIs the command line knows how to name (it sends one of these, never anything else). */
const KNOWN_AGENTS = ['Claude Code', 'Cursor', 'Codex', 'Windsurf', 'Gemini CLI', 'GitHub Copilot', 'VS Code'];

/**
 * The AI's name from a command-line key. Keys are named "<computer> · <AI>" when they are approved, and the
 * CLI also says which AI is running it on each call, which wins (the same computer can be used by another AI
 * later).
 */
export function cliAgent(keyName: string, header: string | undefined): string {
  const said = KNOWN_AGENTS.find(
    (a) =>
      a.toLowerCase() ===
      String(header ?? '')
        .trim()
        .toLowerCase(),
  );
  if (said) return said;
  const after = keyName.includes(' · ') ? keyName.slice(keyName.lastIndexOf(' · ') + 3).trim() : '';
  if (isOurCli(after)) return 'Command line';
  if (after) return after;
  return keyName.trim() || 'Command line';
}

const clientNames = new Map<string, { name: string; at: number }>();

/** A connected AI app's own name, as it gave it when it connected ("Claude", "ChatGPT", "Cursor"). */
export async function appName(clientId: string): Promise<string> {
  const hit = clientNames.get(clientId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.name;
  let name = 'Your AI';
  try {
    const row = await db.get<{ name: string }>('SELECT name FROM oauth_clients WHERE client_id = ?', clientId);
    if (row?.name) name = clip(row.name, 40);
  } catch (e) {
    // The plain name stays.
    tell("[activity] the AI app's name", clientId, e);
  }
  clientNames.set(clientId, { name, at: Date.now() });
  if (clientNames.size > 500) clientNames.clear();
  return name;
}

// what it did, in plain words

/** Every MCP tool, as an owner would say what the AI did. A tool not listed uses its own title. */
export const TOOL_WORDS: Record<string, [string, ActKind]> = {
  list_sites: ['Opened your websites', 'read'],
  add_site: ['Added a website', 'setup'],
  get_overview: ['Read your numbers', 'read'],
  get_timeseries: ['Read your trend', 'read'],
  get_breakdown: ['Read a breakdown', 'read'],
  get_insights: ['Read what changed', 'read'],
  watch_release: ['Watched your release', 'read'],
  get_live: ["Looked at who's on now", 'read'],
  get_behavior: ['Read how people behave', 'read'],
  get_stories: ['Read what people came for', 'read'],
  get_journey: ['Read how far the site has come', 'read'],
  get_rulebook: ['Read where the advice comes from', 'read'],
  ask_expert: ['Asked an expert', 'read'],
  get_ai_search: ['Read AI search', 'read'],
  get_ai_answers: ['Read visitors from AI answers', 'read'],
  get_ai_crawls: ['Read what AI read on your pages', 'read'],
  get_sources: ['Read where visitors come from', 'read'],
  get_posts: ['Read which posts sent people', 'read'],
  get_people_attribution: ['Read what brought each person', 'read'],
  get_revenue: ['Read your money', 'read'],
  get_retention: ['Read who comes back', 'read'],
  get_journeys: ['Read journeys', 'read'],
  run_funnel: ['Read a funnel', 'read'],
  list_visits: ['Read visits', 'read'],
  get_visit: ['Read a visit', 'read'],
  get_visitor: ['Read a visitor', 'read'],
  get_goals: ['Read your goals', 'read'],
  list_funnels: ['Read your funnels', 'read'],
  list_links: ['Read your tracked links', 'read'],
  get_link: ['Read a tracked link', 'read'],
  list_notes: ['Read your notes', 'read'],
  list_alerts: ['Read your alerts', 'read'],
  get_pages_overview: ['Read the pages people leave', 'read'],
  why_people_leave: ['Read why people leave a page', 'read'],
  get_page_clicks: ['Read where people click', 'read'],
  get_raw_data: ['Read raw behaviour', 'read'],
  get_setup_status: ['Checked its to-do list', 'read'],
  show_me_how: ['Looked up how to do it', 'read'],
  report_setup_step: ['Reported a step', 'step'],
  get_growth_plan: ['Read your growth plan', 'read'],
  get_page_plan: ['Read your page plan', 'read'],
  get_site_test: ['Read the site test', 'read'],
  check_readiness: ['Checked SEO and AI readiness', 'test'],
  start_site_research: ['Started reading your site', 'run'],
  run_checks: ['Picked up the run', 'run'],
  send_search_results: ['Sent search results', 'send'],
  send_keyword_numbers: ['Sent keyword numbers', 'send'],
  send_page_status: ["Sent Google's page status", 'send'],
  send_search_console_data: ["Sent Google's search numbers", 'send'],
  log_ai_answer: ['Sent an AI answer', 'send'],
  get_unanswered: ['Read what nobody answers', 'read'],
  blind_test: ['Started a blind test', 'test'],
  send_blind_answers: ['Finished a blind test', 'test'],
  follow_keywords: ['Followed searches', 'send'],
  research_keywords: ['Researched keywords', 'run'],
  get_rankings: ['Read your rankings', 'read'],
  get_competitor_keywords: ['Read what your rivals are found for', 'read'],
  make_client_report: ['Made a client report', 'step'],
  save_competitor_keywords: ["Sent a rival's searches", 'send'],
  find_competitor_gaps: ['Read what rivals have', 'read'],
  look_at_rivals: ['Looked at your rivals', 'run'],
  check_checkout: ['Tried buying like an AI', 'test'],
  get_page_brief: ['Wrote a page brief', 'read'],
  check_google_now: ['Checked Google for a search', 'run'],
  see_search: ['Looked at Google and ChatGPT', 'run'],
  open_spots: ['Looked for searches few have a page for', 'read'],
  check_sources: ['Checked sources', 'read'],
  get_my_growth_tasks: ['Read the jobs you gave it', 'read'],
  finish_growth_task: ['Finished a job', 'step'],
  get_product_profile: ['Read your market map', 'read'],
  save_product_profile: ['Mapped your market', 'map'],
  start_agent_run: ['Started work', 'run'],
  log_agent_step: ['Reported a step', 'step'],
  end_agent_run: ['Finished work', 'step'],
  mark_deploy: ['Said a change went live', 'ship'],
  get_campaigns: ['Read how the campaigns are doing', 'read'],
  start_campaign: ['Started a campaign', 'step'],
  check_step: ['Checked a step with the Shield', 'read'],
  check_writing: ['Checked a draft before it went live', 'read'],
  what_to_build: ['Read what is worth building next', 'read'],
  check_tool_page: ['Checked a tool page', 'test'],
  week: ['Read the weekly check', 'read'],
  next: ['Asked what to do today', 'read'],
  check: ['Checked your site', 'test'],
  places: ['Looked for places to show up', 'read'],
  get_link_map: ['Read who links to your rivals', 'read'],
  rewind_website: ['Looked at how a website was built', 'read'],
  draft: ['Read a brief for a page', 'read'],
  interview: ['Read what to ask you', 'read'],
  save_answers: ['Kept what you told it', 'step'],
  sift_searches: ['Read which searches could grow', 'read'],
  get_change_results: ['Read what each change did', 'read'],
  release_now: ['Read how a release is doing', 'read'],
  guide_picture: ['Opened a picture of a step', 'read'],
  get_domain: ['Read how strong your site is', 'read'],
  get_mentions: ['Read who says your name', 'read'],
  get_name_domains: ['Read your name on other domains', 'read'],
  get_name_handles: ['Read your name on platforms', 'read'],
  get_site_copies: ['Read other addresses of your site', 'read'],
  ship: ['Ran Ship Check before a release', 'ship'],
  prove: ['Read what each release did', 'read'],
  seen_it: ['Read which AIs have seen a change', 'read'],
  get_ai_shelf: ['Read who AI answers recommend', 'read'],
  get_ai_searches: ['Read what ChatGPT searched before answering', 'read'],
  watch_ai_question: ['Changed which questions AI is asked', 'setup'],
  get_search_console: ['Read Google search', 'read'],
  why_clicks_changed: ['Read why clicks changed', 'read'],
  connect_search_console: ['Connected Google Search', 'setup'],
  get_found: ['Put the site on Google and Bing', 'setup'],
  pages_in_google: ['Read which pages are in Google', 'read'],
  get_site_audit: ['Read the site check', 'read'],
  run_site_audit: ['Ran the site check', 'test'],
  private_pages: ['Read your private pages', 'read'],
  check_private_page: ['Tried a private page from outside', 'test'],
  create_goal: ['Made a goal', 'setup'],
  create_link: ['Made a tracked link', 'setup'],
  suggest_link: ['Suggested a tracked link', 'read'],
  create_alert: ['Made an alert', 'setup'],
  add_note: ['Added a note', 'setup'],
  connect_payment: ['Connected payments', 'setup'],
  disconnect_payment: ['Disconnected payments', 'setup'],
  test_payment: ['Checked payments', 'test'],
  connect_platform: ['Connected a platform', 'setup'],
  get_connections: ['Read your connections', 'read'],
  get_tracking_domain: ['Read your tracking address', 'read'],
  set_tracking_domain: ['Set your tracking address', 'setup'],
  get_watch_areas: ['Read what we watch', 'read'],
  set_watch_areas: ['Chose what we watch', 'setup'],
};

/** The command line's calls, by address (after /api/sites/<site>). First match wins. */
const ROUTE_WORDS: Array<[string, RegExp, string, ActKind]> = [
  ['POST', /^\/grow\/tests$/, 'Tested the site', 'test'],
  ['POST', /^\/grow\/test$/, 'Tested the site', 'test'],
  ['POST', /^\/grow\/agent\/start$/, 'Started work', 'run'],
  ['POST', /^\/grow\/agent\/[^/]+\/event$/, 'Reported a step', 'step'],
  ['POST', /^\/grow\/agent\/[^/]+\/end$/, 'Finished work', 'step'],
  ['POST', /^\/grow\/agent\/inbox$/, 'Read your messages', 'read'],
  ['POST', /^\/grow\/deploys$/, 'Said a change went live', 'ship'],
  ['GET', /^\/grow\/traffic\/pages$/, 'Read your page plan', 'read'],
  ['GET', /^\/grow\/traffic\/rankings$/, 'Read your rankings', 'read'],
  ['GET', /^\/grow\/traffic\/gaps$/, 'Read what rivals have', 'read'],
  ['GET', /^\/grow\/traffic\/lab$/, 'Researched keywords', 'read'],
  ['GET', /^\/grow\/traffic$/, 'Read your growth plan', 'read'],
  ['POST', /^\/grow\/traffic\/research$/, 'Started reading your site', 'run'],
  ['POST', /^\/grow\/traffic\/search$/, "Sent Google's search numbers", 'send'],
  ['POST', /^\/grow\/traffic\/index$/, "Sent Google's page status", 'send'],
  ['POST', /^\/grow\/traffic\/serp$/, 'Sent search results', 'send'],
  ['POST', /^\/grow\/traffic\/keywords$/, 'Sent keyword numbers', 'send'],
  ['POST', /^\/grow\/traffic\/ai$/, 'Sent an AI answer', 'send'],
  ['POST', /^\/grow\/traffic\/track$/, 'Followed searches', 'send'],
  ['POST', /^\/grow\/traffic\/item$/, 'Finished a job', 'step'],
  ['POST', /^\/grow\/traffic\/brief$/, 'Wrote a page brief', 'read'],
  ['POST', /^\/grow\/traffic\/gaps$/, "Read your rivals' page lists", 'run'],
  ['POST', /^\/grow\/traffic\/lab$/, 'Researched keywords', 'run'],
  ['POST', /^\/grow\/traffic\/cite$/, 'Checked sources', 'read'],
  ['GET', /^\/grow\/run/, 'Checked the run', 'read'],
  ['POST', /^\/grow\/run/, 'Picked up the run', 'run'],
  ['GET', /^\/grow\/profile$/, 'Read your market map', 'read'],
  ['PUT', /^\/grow\/profile$/, 'Mapped your market', 'map'],
  ['GET', /^\/grow\/rivals$/, 'Read your rivals', 'read'],
  ['POST', /^\/grow\/rivals$/, 'Looked at your rivals', 'run'],
  ['*', /^\/grow\/checkout$/, 'Tried buying like an AI', 'test'],
  ['GET', /^\/grow\/sitemap$/, 'Read your pages', 'read'],
  ['POST', /^\/grow\/sitemap\/check$/, 'Checked your pages', 'test'],
  ['GET', /^\/grow$/, 'Opened Grow', 'read'],
  ['GET', /^\/setup$/, 'Checked its to-do list', 'read'],
  ['POST', /^\/setup\/log$/, 'Reported a step', 'step'],
  ['*', /^\/integrations/, 'Set up payments', 'setup'],
  ['POST', /^\/ai\/test$/, 'Tested AI reads', 'test'],
  ['POST', /^\/private\/check$/, 'Tried a private page from outside', 'test'],
  ['GET', /^\/watch\//, 'Read how people use a page', 'read'],
  ['*', /^\/widget$/, 'Set up the Earth', 'setup'],
];

/** Calls that say nothing about the AI's work: the dashboard's own helpers, and asking what is connected. */
const QUIET = /^\/(agents|live\/stream|grow\/activity)(\/|$)/;

export function routeWords(method: string, path: string): [string, ActKind] | null {
  if (QUIET.test(path)) return null;
  for (const [m, re, what, kind] of ROUTE_WORDS) if ((m === '*' || m === method) && re.test(path)) return [what, kind];
  return method === 'GET' ? ['Read your numbers', 'read'] : ['Changed a setting', 'setup'];
}
