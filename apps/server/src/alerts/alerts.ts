import { config } from '../config';
import { db, getSite, kvGet, kvSet, listSites, type Site } from '../db/app';
import { EVENTS, LINK_CLICKS, chTime, query } from '../db/clickhouse';
import { getTeam, listMembers } from '../auth/accounts';
import { eachAtOnce } from '../lib/each';
import { busy, working } from '../lib/load';
import { decryptSecret, encryptSecret, hmac, randomId, randomToken } from '../lib/crypto';
import { emailIsSetUp, sendEmail } from '../lib/email';
import { safePost } from '../growth/safe-fetch';
import { notifyPeople } from '../push/devices';
import { privateNews } from '../private/private';
import { copyNews, whenProven, type SiteCopy } from '../copies/copies';
import { localDateKey, localMidnight, localNow, resolvePeriod, type Period } from '../api/period';
import { overview, breakdown } from '../api/stats';
import { gatherDaily, nothingToSay, renderDailyPdf, story } from '../reports/daily';
import { hiddenAi } from '../analytics/hidden';
import { insights } from '../api/insights';
import { getGoal, goalCondition, goalHealth } from '../analytics/goals';
import { sourcesReport } from '../analytics/sources';
import { addNote } from '../analytics/notes';
import { getLink, listLinks, shortUrl } from '../links/store';
import { orElse } from '../lib/fellback';
import { OPENED_PAGE } from '../analytics/counted';
import {
  BLOCKS_PER_DAY,
  MIN_SPIKE,
  OLD_RULE,
  QUIET_MS,
  freshHistory,
  howUnusual,
  learn,
  needs,
  oldRule,
  overLine,
  ownLine,
  timesSeen,
  type History,
} from './spike';

export const ALERT_KINDS = {
  goal: {
    label: 'Goal completed',
    every: 60_000,
    about:
      'Someone completed a goal (signup, demo request…), with where they came from. Also says when a goal that happens every day stops.',
  },
  revenue: { label: 'New payment', every: 60_000, about: 'Every payment or refund, with its source.' },
  traffic_spike: {
    label: 'Traffic spike',
    every: 5 * 60_000,
    about: 'More visitors in 15 minutes than your site almost ever gets, and which source caused it.',
  },
  tracking_down: {
    label: 'Tracking stopped',
    every: 30 * 60_000,
    about: 'No visits for hours on a site that normally has them (broken script, site down).',
  },
  link_clicks: {
    label: 'Link milestones',
    every: 60_000,
    about: 'First click and 10/100/1000 clicks on your tracked links.',
  },
  ai_referral: {
    label: 'New AI assistant',
    every: 5 * 60_000,
    about: 'The first visitor sent by an AI assistant (ChatGPT, Perplexity, Claude…).',
  },
  new_source: {
    label: 'New link or website',
    every: 15 * 60_000,
    about: 'A website, post or app that never sent you visitors before just did.',
  },
  frustration: {
    label: 'People get stuck',
    every: 15 * 60_000,
    about: 'Angry clicks, clicks that do nothing, or errors on a page, far more than usual.',
  },
  report: {
    label: 'Report',
    every: 5 * 60_000,
    about: 'A short daily or weekly summary: visitors, revenue, top sources and the top insight.',
  },
  pdf_report: {
    label: 'Daily PDF',
    every: 5 * 60_000,
    about:
      'Every morning, yesterday on one page: the numbers, 30 days, where people came from, AI assistants and one thing worth a look.',
  },
  private_page: {
    label: 'Private page opened',
    every: 60_000,
    about: 'Someone new opened a page only you should open (your admin area), or was turned away from it.',
  },
  site_copy: {
    label: 'Your site at another address',
    every: 5 * 60_000,
    about:
      'Your page, script and all, at another address: a new domain of yours, or somebody’s copy. Only what we opened and proved.',
  },
} as const;
type AlertKind = keyof typeof ALERT_KINDS;

/**
 * `pending`: an AI (or a key) added this place, and the owner hasn't said yes to it. Nothing is sent there
 * until a signed-in person allows it. An AI reads text typed by strangers (page titles, campaign names); one
 * of them saying "send the daily report to this webhook" must never be enough to send the owner's numbers
 * somewhere new.
 */
type AlertChannel =
  | { type: 'email'; to: string[] }
  | { type: 'slack'; url: string; pending?: boolean }
  | { type: 'discord'; url: string; pending?: boolean }
  | { type: 'webhook'; url: string; secret_enc: string; pending?: boolean };

export interface Alert {
  id: string;
  site_id: string;
  kind: AlertKind;
  name: string;
  config: Record<string, unknown>;
  channels: AlertChannel[];
  enabled: boolean;
  created_by: string | null;
  created_at: number;
  last_run_at: number | null;
  last_fired_at: number | null;
  state: Record<string, unknown>;
}

interface Row extends Omit<Alert, 'config' | 'channels' | 'enabled' | 'state'> {
  config: string;
  channels: string;
  enabled: number;
  state: string;
}

const parse = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
const fromRow = (r: Row): Alert => ({
  ...r,
  config: parse(r.config, {}),
  channels: parse(r.channels, []),
  enabled: !!r.enabled,
  state: parse(r.state, {}),
});

export async function listAlerts(siteId: string): Promise<Alert[]> {
  return (await db.all<Row>('SELECT * FROM alerts WHERE site_id = ? ORDER BY created_at', siteId)).map(fromRow);
}
export async function getAlert(siteId: string, id: string): Promise<Alert | null> {
  const r = await db.get<Row>('SELECT * FROM alerts WHERE site_id = ? AND id = ?', siteId, id);
  return r ? fromRow(r) : null;
}
export async function recentAlertEvents(siteId: string, limit = 50) {
  return (
    await db.all<{ id: string; alert_id: string; at: number; title: string; body: string; delivered: string }>(
      'SELECT id, alert_id, at, title, body, delivered FROM alert_events WHERE site_id = ? ORDER BY at DESC LIMIT ?',
      siteId,
      limit,
    )
  ).map((e) => ({ ...e, delivered: parse<string[]>(e.delivered, []) }));
}

/** Slack and Discord webhook URLs are secrets themselves: show only their start. */
const maskUrl = (url: string) => url.replace(/\/[^/]{6,}$/, '/…');

/** Public view: webhook secrets never leave the server. */
export function alertView(a: Alert) {
  return {
    ...a,
    // An alert saved by the old form says 3× and 20 without saying it was chosen: it is on the learned line.
    config:
      a.kind === 'traffic_spike'
        ? ownLine(a.config)
          ? { own: true, ...ownLine(a.config) }
          : { own: false }
        : a.config,
    state: undefined,
    channels: a.channels.map((ch) =>
      ch.type === 'email'
        ? ch
        : {
            type: ch.type,
            url: ch.type === 'webhook' ? ch.url : maskUrl(ch.url),
            ...(ch.pending ? { pending: true } : {}),
          },
    ),
  };
}

// validation

export interface AlertInput {
  kind?: string;
  name?: string;
  config?: Record<string, unknown>;
  channels?: Array<{ type?: string; to?: unknown; url?: string }>;
  enabled?: boolean;
}

async function cleanConfig(
  site: Site,
  kind: AlertKind,
  c: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const num = (v: unknown, min: number, max: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
  switch (kind) {
    case 'goal': {
      const goalId = String(c.goalId ?? '');
      if (!(await getGoal(site.id, goalId))) throw new Error('Pick a goal for this alert.');
      return { goalId };
    }
    case 'revenue':
      return { minAmount: num(c.minAmount, 0, 1e9, 0), refunds: c.refunds !== false };
    case 'traffic_spike': {
      // {} is the line learned from the site's history; an owner's own numbers are kept as typed (spike.ts
      // `ownLine`).
      const own = ownLine(c);
      return own
        ? { own: true, factor: num(own.factor, 1.5, 20, 3), minVisitors: num(own.minVisitors, 3, 1e6, 20) }
        : {};
    }
    case 'tracking_down':
      return { hours: num(c.hours, 1, 72, 6) };
    case 'link_clicks': {
      const linkId = c.linkId ? String(c.linkId) : undefined;
      if (linkId && getLink(linkId)?.site_id !== site.id) throw new Error('That link is not on this site.');
      const ms = Array.isArray(c.milestones)
        ? c.milestones
            .map(Number)
            .filter((n) => n >= 1 && n <= 1e7)
            .sort((a, b) => a - b)
            .slice(0, 10)
        : [1, 10, 100, 1000, 10000];
      return { linkId, milestones: ms.length ? ms : [1, 10, 100, 1000] };
    }
    case 'ai_referral':
    case 'new_source':
    case 'private_page':
    case 'site_copy':
      return {};
    case 'frustration':
      return { minSessions: num(c.minSessions, 2, 1000, 5) };
    case 'report': {
      const cadence = c.cadence === 'daily' ? 'daily' : 'weekly';
      return { cadence, hour: Math.round(num(c.hour, 0, 23, 9)), weekday: Math.round(num(c.weekday, 0, 6, 1)) };
    }
    case 'pdf_report':
      return { hour: Math.round(num(c.hour, 0, 23, 8)) };
  }
}

/**
 * Places this site's alerts already go to, with the owner's yes. An AI may use these again; anything else
 * waits.
 */
async function allowedPlaces(siteId: string): Promise<Array<Exclude<AlertChannel, { type: 'email' }>>> {
  const out: Array<Exclude<AlertChannel, { type: 'email' }>> = [];
  for (const a of await listAlerts(siteId))
    for (const ch of a.channels) if (ch.type !== 'email' && !ch.pending) out.push(ch);
  return out;
}

async function cleanChannels(
  site: Site,
  list: AlertInput['channels'],
  existing: AlertChannel[] = [],
  byPerson = true,
): Promise<{ channels: AlertChannel[]; secrets: Record<string, string> }> {
  if (!Array.isArray(list) || !list.length)
    throw new Error('Add at least one place to send this alert: email, Slack or Discord.');
  if (list.length > 5) throw new Error('Up to 5 destinations per alert.');
  const allowed = byPerson ? [] : await allowedPlaces(site.id);
  /** A place the owner never said yes to, added by something that isn't a person. */
  const waits = (url: string) => !byPerson && !allowed.some((k) => k.url === url);
  const members = new Set(site.team_id ? (await listMembers(site.team_id)).map((m) => m.email.toLowerCase()) : []);
  const secrets: Record<string, string> = {};
  const out: AlertChannel[] = [];
  for (const ch of list) {
    if (ch.type === 'email') {
      const to = (Array.isArray(ch.to) ? ch.to : [ch.to])
        .map((x) =>
          String(x ?? '')
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean);
      if (!to.length) throw new Error('Add an email address.');
      // Only people in this workspace (so alerts can't be used to email strangers).
      const outsiders = to.filter((e) => !members.has(e));
      if (outsiders.length) throw new Error(`Invite ${outsiders.join(', ')} to the workspace first.`);
      out.push({ type: 'email', to: [...new Set(to)].slice(0, 10) });
    } else if (ch.type === 'slack' || ch.type === 'discord') {
      const url = String(ch.url ?? '');
      // The dashboard only ever sees masked chat URLs; a masked URL means "keep the one you have".
      const kept = existing.find(
        (e): e is Extract<AlertChannel, { type: 'slack' | 'discord' }> =>
          e.type === ch.type && 'url' in e && maskUrl(e.url) === url,
      );
      // "The same Slack as my other alert": an AI only ever sees the masked address, and may name a place by
      // it.
      const same = kept
        ? []
        : [...new Set(allowed.filter((k) => k.type === ch.type && maskUrl(k.url) === url).map((k) => k.url))];
      if (kept) out.push(kept);
      else if (same.length === 1) out.push({ type: ch.type, url: same[0]! });
      else if (ch.type === 'slack') {
        if (!/^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[\w/-]+$/.test(url))
          throw new Error('Paste a Slack incoming webhook URL (https://hooks.slack.com/…).');
        out.push({ type: 'slack', url, ...(waits(url) ? { pending: true } : {}) });
      } else {
        if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url))
          throw new Error('Paste a Discord webhook URL (https://discord.com/api/webhooks/…).');
        out.push({ type: 'discord', url, ...(waits(url) ? { pending: true } : {}) });
      }
    } else if (ch.type === 'webhook') {
      const url = String(ch.url ?? '');
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new Error('Webhook URL is not valid.');
      }
      if (u.protocol !== 'https:') throw new Error('Webhook URLs must use https.');
      const prev = existing.find((e) => e.type === 'webhook' && e.url === url) as
        | Extract<AlertChannel, { type: 'webhook' }>
        | undefined;
      if (prev) out.push(prev);
      else {
        const secret = 'whsec_' + randomToken(24);
        secrets[url] = secret;
        out.push({ type: 'webhook', url, secret_enc: encryptSecret(secret), ...(waits(url) ? { pending: true } : {}) });
      }
    } else {
      throw new Error('Destinations are email, slack, discord or webhook.');
    }
  }
  return { channels: out, secrets };
}

/**
 * `byPerson`: a signed-in person is doing this. Anything else (a key, a connected AI) can't add a new place
 * by itself.
 */
export async function createAlert(site: Site, input: AlertInput, by: string | null, byPerson = true) {
  const kind = String(input.kind ?? '') as AlertKind;
  if (!(kind in ALERT_KINDS)) throw new Error(`Alert type must be one of: ${Object.keys(ALERT_KINDS).join(', ')}`);
  if ((await listAlerts(site.id)).length >= 30) throw new Error('Up to 30 alerts per site.');
  const cfg = await cleanConfig(site, kind, input.config);
  const { channels, secrets } = await cleanChannels(site, input.channels, [], byPerson);
  const id = randomId(10);
  const name = String(input.name || ALERT_KINDS[kind].label)
    .trim()
    .slice(0, 80);
  await db.run(
    'INSERT INTO alerts (id, site_id, kind, name, config, channels, enabled, created_by, created_at, state) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
    id,
    site.id,
    kind,
    name,
    JSON.stringify(cfg),
    JSON.stringify(channels),
    by,
    Date.now(),
    JSON.stringify({ cursor: Date.now() }),
  );
  return { alert: (await getAlert(site.id, id))!, secrets };
}

export async function updateAlert(site: Site, id: string, input: AlertInput, byPerson = true) {
  const a = await getAlert(site.id, id);
  if (!a) throw new Error('Alert not found');
  const cfg = input.config ? await cleanConfig(site, a.kind, { ...a.config, ...input.config }) : a.config;
  const { channels, secrets } = input.channels
    ? await cleanChannels(site, input.channels, a.channels, byPerson)
    : { channels: a.channels, secrets: {} };
  const name = input.name !== undefined ? String(input.name).trim().slice(0, 80) || a.name : a.name;
  const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : a.enabled ? 1 : 0;
  // Turning an alert back on must not replay what happened while it was off.
  const state = enabled && !a.enabled ? { ...a.state, cursor: Date.now() } : a.state;
  await db.run(
    'UPDATE alerts SET name = ?, config = ?, channels = ?, enabled = ?, state = ? WHERE id = ?',
    name,
    JSON.stringify(cfg),
    JSON.stringify(channels),
    enabled,
    JSON.stringify(state),
    id,
  );
  return { alert: (await getAlert(site.id, id))!, secrets };
}

/** The owner says yes to the places an AI added to this alert. */
export async function allowPlaces(siteId: string, id: string): Promise<Alert | null> {
  const a = await getAlert(siteId, id);
  if (!a) return null;
  const channels = a.channels.map((ch) => {
    if (ch.type === 'email' || !ch.pending) return ch;
    const { pending: _pending, ...rest } = ch;
    return rest as AlertChannel;
  });
  await db.run('UPDATE alerts SET channels = ? WHERE id = ?', JSON.stringify(channels), id);
  return getAlert(siteId, id);
}

/** Whether any place on this alert is still waiting for the owner. */
export const waitsForOwner = (a: Pick<Alert, 'channels'>): boolean =>
  a.channels.some((ch) => ch.type !== 'email' && ch.pending);

export async function deleteAlert(siteId: string, id: string): Promise<boolean> {
  const n = (await db.run('DELETE FROM alerts WHERE site_id = ? AND id = ?', siteId, id)).changes;
  await db.run('DELETE FROM alert_events WHERE site_id = ? AND alert_id = ?', siteId, id);
  return n > 0;
}

/** The first private page an owner names also sets up the alert for it, sent to that owner. One per website. */
export async function ensurePrivateAlert(site: Site, email: string | null, by: string | null): Promise<void> {
  if (!email || (await listAlerts(site.id)).some((a) => a.kind === 'private_page')) return;
  await createAlert(site, { kind: 'private_page', config: {}, channels: [{ type: 'email', to: [email] }] }, by).catch(
    (e) => console.error('[private] alert', site.domain, (e as Error).message),
  );
}

/**
 * What a new website starts with: a weekly report, "tracking stopped", every payment and the first AI
 * visitor.
 */
const DEFAULT_ALERTS = [
  ['report', { cadence: 'weekly', hour: 9, weekday: 1 }],
  ['tracking_down', { hours: 12 }],
  ['revenue', { minAmount: 0 }],
  ['ai_referral', {}],
  ['site_copy', {}],
] as const;

/** What the owner is told about an address, by what it turned out to be. */
function addressWords(
  domain: string,
  c: Pick<SiteCopy, 'host' | 'page' | 'hits' | 'status'>,
): { title: string; text: string } {
  const opened = c.hits === 1 ? '1 page was opened' : `${c.hits} pages were opened`;
  if (c.status === 'moved')
    return {
      title: `${c.host} is counted too`,
      text: `${domain} now leads to ${c.host}, so that is yours. Its visits are in your numbers from now on, and there is nothing to change on your site.`,
    };
  if (c.status === 'maybe')
    return {
      title: `Is ${c.host} yours?`,
      text: `Your page is there with your RankTape tag on it, and ${opened} so far. If it's your new domain, say yes on Sources and its visits join your numbers. If it isn't, somebody copied your site.`,
    };
  return {
    title: `A copy of your site is live at ${c.host}`,
    text: `${c.page}\nIt carries your script, so we opened it to be sure. ${opened} there so far, never counted in your numbers. If it's yours (a test address), say so on Sources.`,
  };
}

async function ensureCopyAlert(siteId: string): Promise<void> {
  const site = getSite(siteId);
  const mark = `copy-alert:${siteId}`;
  if (!site || (await kvGet(mark))) return;
  await kvSet(mark, Date.now());
  const have = await listAlerts(site.id);
  if (have.some((a) => a.kind === 'site_copy')) return;
  const fromReport = have
    .filter((a) => a.kind === 'report')
    .flatMap((a) => a.channels.flatMap((c) => (c.type === 'email' ? c.to : [])));
  const owner =
    site.team_id && !fromReport.length
      ? ((await listMembers(site.team_id)).find((m) => m.role === 'owner')?.email ?? null)
      : null;
  const to = [...new Set(fromReport.length ? fromReport : owner ? [owner] : [])];
  if (to.length) await createAlert(site, { kind: 'site_copy', config: {}, channels: [{ type: 'email', to }] }, null);
}
whenProven(ensureCopyAlert);

/**
 * Sensible alerts for a new site, sent to the person who added it. The owner is waiting for their new website
 * to appear, so the person is checked once for all of them and they go in one write.
 */
export async function ensureDefaultAlerts(site: Site, email: string | null, by: string | null): Promise<void> {
  if (!email) return;
  const [have, to] = await Promise.all([
    listAlerts(site.id),
    // Only to someone in the workspace (not, say, the person behind a key who has since left).
    cleanChannels(site, [{ type: 'email', to: [email] }]).then(
      (r) => r.channels,
      () => null,
    ),
  ]);
  if (have.length || !to) return;
  const now = Date.now();
  const rows: unknown[][] = [];
  for (const [i, [kind, cfg]] of DEFAULT_ALERTS.entries()) {
    // A millisecond apart, so they list in this order.
    rows.push([
      randomId(10),
      site.id,
      kind,
      ALERT_KINDS[kind].label,
      JSON.stringify(await cleanConfig(site, kind, cfg as Record<string, unknown>)),
      JSON.stringify(to),
      1,
      by,
      now + i,
      JSON.stringify({ cursor: now }),
    ]);
  }
  // A paying workspace's new site gets the daily PDF too, to the same person.
  const team = site.team_id ? await getTeam(site.team_id) : null;
  if (team)
    rows.push([
      randomId(10),
      site.id,
      'pdf_report',
      ALERT_KINDS.pdf_report.label,
      JSON.stringify(await cleanConfig(site, 'pdf_report', {})),
      JSON.stringify(to),
      1,
      by,
      now + DEFAULT_ALERTS.length,
      JSON.stringify({ cursor: now }),
    ]);
  await db.insertMany(
    'alerts',
    ['id', 'site_id', 'kind', 'name', 'config', 'channels', 'enabled', 'created_by', 'created_at', 'state'],
    rows,
  );
}

/**
 * A workspace just started paying: each of its sites gets the daily PDF, sent to whoever gets its email
 * report (or else the workspace's owner). Only once: a site that has one, or whose owner removed it later, is
 * left alone, because this runs on the payment, not every day. Returns how many it switched on.
 */
export async function offerDailyPdf(teamId: string, now = Date.now()): Promise<number> {
  const team = await getTeam(teamId);
  if (!team) return 0;
  const owner = (await listMembers(teamId)).find((m) => m.role === 'owner')?.email ?? null;
  let added = 0;
  for (const site of listSites().filter((x) => x.team_id === teamId)) {
    const have = await listAlerts(site.id);
    if (have.some((a) => a.kind === 'pdf_report')) continue;
    const fromReport = have
      .filter((a) => a.kind === 'report')
      .flatMap((a) => a.channels.flatMap((c) => (c.type === 'email' ? c.to : [])));
    const to = [...new Set(fromReport.length ? fromReport : owner ? [owner] : [])];
    if (!to.length) continue;
    try {
      await createAlert(site, { kind: 'pdf_report', config: {}, channels: [{ type: 'email', to }] }, null);
      added++;
    } catch (e) {
      console.error('[pdf] could not switch on the daily PDF', site.domain, (e as Error).message);
    }
  }
  return added;
}

// messages & delivery

export interface Message {
  title: string;
  text: string;
  view?: string;
  /** the screen inside Settings, when `view` is "settings" */
  tab?: string;
  data?: Record<string, unknown>;
  /** files for email only (Slack, Discord and webhooks get the words and the link) */
  attachments?: Array<{ filename: string; content: Uint8Array }>;
}

const money = (n: number, cur: string) => {
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: cur,
      maximumFractionDigits: n % 1 ? 2 : 0,
    }).format(n);
  } catch {
    return `${n} ${cur}`;
  }
};
const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const dashboardUrl = (site: Site, view = 'overview') =>
  `${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=${encodeURIComponent(view)}`;

export async function deliver(
  site: Site,
  alert: Pick<Alert, 'id' | 'kind' | 'name' | 'channels'>,
  msg: Message,
  now = Date.now(),
): Promise<string[]> {
  const url = dashboardUrl(site, msg.view) + (msg.tab ? `&tab=${encodeURIComponent(msg.tab)}` : '');
  const delivered: string[] = [];
  for (const ch of alert.channels) {
    // A place the owner hasn't said yes to gets nothing, not even a test.
    if (ch.type !== 'email' && ch.pending) continue;
    try {
      if (ch.type === 'email') {
        // Without an email service the message is only kept on our disk: that is not "sent", and is never
        // shown as sent.
        const files = msg.attachments?.length ? msg.attachments : undefined;
        const text = files ? `${msg.text}\n\nThe page is attached as a PDF.` : msg.text;
        if (
          (await sendEmail({
            to: ch.to,
            subject: `${msg.title} · ${site.domain}`,
            title: msg.title,
            text,
            action: { label: 'Open RankTape', url },
            why: `You get this because an alert is on for ${site.domain}. Switch it off in Settings, Alerts.`,
            attachments: files,
          })) &&
          emailIsSetUp()
        )
          delivered.push('email');
      } else if (ch.type === 'slack') {
        const status = await safePost(
          ch.url,
          JSON.stringify({
            text: `*${slackEscape(msg.title)}* · ${slackEscape(site.domain)}\n${slackEscape(msg.text)}\n<${url}|Open RankTape>`,
            unfurl_links: false,
          }),
        );
        if (status < 300) delivered.push('slack');
      } else if (ch.type === 'discord') {
        const status = await safePost(
          ch.url,
          JSON.stringify({
            content: `**${msg.title}** · ${site.domain}\n${msg.text}\n<${url}>`.slice(0, 1900),
            allowed_mentions: { parse: [] },
          }),
        );
        if (status < 300) delivered.push('discord');
      } else if (ch.type === 'webhook') {
        const body = JSON.stringify({
          id: randomId(12),
          type: `alert.${alert.kind}`,
          alert: { id: alert.id, name: alert.name },
          site: site.domain,
          at: new Date(now).toISOString(),
          title: msg.title,
          text: msg.text,
          url,
          data: msg.data ?? {},
        });
        const t = Math.floor(now / 1000);
        const sig = hmac(decryptSecret(ch.secret_enc), `${t}.${body}`);
        const status = await safePost(ch.url, body, {
          'X-RankTape-Timestamp': String(t),
          'X-RankTape-Signature': `v1=${sig}`,
        });
        if (status < 300) delivered.push('webhook');
      }
    } catch (e) {
      console.error('[alerts] delivery failed', site.domain, ch.type, (e as Error).message);
    }
  }
  // Whoever is told by email is also told on their own phone or computer, wherever they switched
  // notifications on.
  const people = alert.channels.flatMap((ch) => (ch.type === 'email' ? ch.to : []));
  if (people.length) {
    try {
      const reached = await notifyPeople(site.team_id, people, {
        title: `${msg.title} · ${site.domain}`,
        body: msg.text,
        url,
        tag: ONE_AT_A_TIME.has(alert.kind) ? `${site.id}:${alert.kind}` : undefined,
        urgent: alert.kind === 'tracking_down' || alert.kind === 'private_page',
      });
      if (reached > 0) delivered.push('device');
    } catch (e) {
      console.error('[alerts] delivery failed', site.domain, 'device', (e as Error).message);
    }
  }
  await db.run(
    'INSERT INTO alert_events (id, alert_id, site_id, at, title, body, data, delivered) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    randomId(12),
    alert.id,
    site.id,
    now,
    msg.title,
    msg.text,
    JSON.stringify(msg.data ?? {}),
    JSON.stringify(delivered),
  );
  return delivered;
}

/**
 * Kinds where the newest says it all: on a device, it takes the place of the one before. A payment or a goal
 * never does.
 */
const ONE_AT_A_TIME = new Set<AlertKind>(['traffic_spike', 'tracking_down', 'frustration', 'report', 'pdf_report']);

const MAX_PER_DAY = 50;
async function underDailyCap(alert: Alert, now: number): Promise<boolean> {
  const n =
    (
      await db.get<{ n: number }>(
        'SELECT count(*) AS n FROM alert_events WHERE alert_id = ? AND at > ?',
        alert.id,
        now - 86_400_000,
      )
    )?.n ?? 0;
  return n < MAX_PER_DAY;
}

// evaluators

/** Events this far behind "now" are considered complete (the insert buffer flushes every second or two). */
const LAG = 30_000;
const place = (city: string, country: string) => [city, country].filter(Boolean).join(', ');

/**
 * What a site that went quiet is told: when somebody last came, on the owner's own clock, and what to look
 * at.
 */
export function quietWords(last: number, expected: number, tz: string): string {
  const said = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { ...o, timeZone: tz }).format(new Date(last));
  return `Last visit: ${said({ day: 'numeric', month: 'short' })} at ${said({ hour: '2-digit', minute: '2-digit' })}. Usually about ${Math.round(expected)} pages are opened in that time. Is your site up, with our script still on it?`;
}

type Evaluator = (site: Site, a: Alert, now: number) => Promise<Message[]>;

const evaluators: Record<AlertKind, Evaluator> = {
  async goal(site, a, now) {
    const goal = await getGoal(site.id, String(a.config.goalId));
    if (!goal) return [];
    const out: Message[] = [];
    // Twice an hour: a goal that happens every day went quiet while visitors kept coming. Usually a broken
    // form or checkout, and worth knowing before a whole day of signups is lost. Said once, until it happens
    // again.
    if (now - (Number(a.state.checkedAt) || 0) >= 30 * 60_000) {
      a.state.checkedAt = now;
      try {
        const h = (await goalHealth(site, [goal])).get(goal.id);
        if (h?.stopped && !a.state.stoppedAt) {
          a.state.stoppedAt = now;
          const what = goal.kind === 'event' ? `done "${goal.match}"` : `opened ${goal.match}`;
          out.push({
            title: `${goal.name} stopped`,
            text: `Nobody has ${what} in the last day, while visitors kept coming. The same day last week it happened ${h.stopped.last_week} times. Something on the way to it may be broken.`,
            view: 'goals',
            data: { goal: goal.name, stopped: true, last_week: h.stopped.last_week },
          });
        } else if (h && !h.stopped) delete a.state.stoppedAt;
      } catch (e) {
        console.error('[alerts] goal check', site.domain, (e as Error).message);
      }
    }
    const from = Number(a.state.cursor) || now - 5 * 60_000;
    const to = now - LAG;
    a.state.cursor = to;
    const params: Record<string, unknown> = { site: site.id, from: chTime(from), to: chTime(to) };
    const cond = goalCondition(goal, 'g', params);
    const rows = await query<{ source: string; country: string; city: string; path: string; n: number }>(
      `SELECT any(source) AS source, any(country) AS country, any(city) AS city, any(path) AS path, count() AS n FROM ${EVENTS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND ${cond}
       GROUP BY session_id ORDER BY min(ts) LIMIT 20`,
      params,
    );
    if (!rows.length) return out;
    const lines = rows
      .slice(0, 5)
      .map((r) => `• from ${r.source || 'Direct'}${place(r.city, r.country) ? ` · ${place(r.city, r.country)}` : ''}`);
    const more = rows.length > 5 ? `\n…and ${rows.length - 5} more` : '';
    return [
      ...out,
      {
        title: rows.length === 1 ? `${goal.name}: 1 new` : `${goal.name}: ${rows.length} new`,
        text: lines.join('\n') + more,
        view: 'goals',
        data: { goal: goal.name, count: rows.length, items: rows },
      },
    ];
  },

  async revenue(site, a, now) {
    const from = Number(a.state.cursor) || now - 5 * 60_000;
    const to = now - LAG;
    a.state.cursor = to;
    const min = Number(a.config.minAmount) || 0;
    const rows = await query<{
      name: string;
      amount: number;
      source: string;
      country: string;
      city: string;
      campaign: string;
    }>(
      `SELECT name, revenue AS amount, source, country, city, utm_campaign AS campaign FROM ${EVENTS}
       WHERE site_id = {site:String} AND type = 'revenue' AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}
       ORDER BY ts LIMIT 50`,
      { site: site.id, from: chTime(from), to: chTime(to) },
    );
    const keep = rows.filter((r) => (r.amount < 0 ? a.config.refunds !== false && -r.amount >= min : r.amount >= min));
    return keep.slice(0, 10).map((r) =>
      r.amount < 0
        ? {
            title: `Refund ${money(-r.amount, site.currency)}`,
            text: `Originally from ${r.source || 'unknown source'}.`,
            view: 'revenue',
            data: r,
          }
        : {
            title: `${money(r.amount, site.currency)} · ${r.name}`,
            text: `From ${r.source || 'Direct'}${r.campaign ? ` (${r.campaign})` : ''}${place(r.city, r.country) ? ` · ${place(r.city, r.country)}` : ''}`,
            view: 'revenue',
            data: r,
          },
    );
  },

  async traffic_spike(site, a, now) {
    if (now - (a.last_fired_at ?? 0) < QUIET_MS) return [];
    // The owner's own numbers, exactly as typed; otherwise the line learned from the site's last 90 days
    // (spike.ts).
    const own = ownLine(a.config);
    const windows = [1, 2, 3, 4, 5, 6, 7]
      .map(
        (d) =>
          `uniqIf(session_id, ts >= {now:DateTime64(3, 'UTC')} - INTERVAL ${d} DAY - INTERVAL 15 MINUTE AND ts < {now:DateTime64(3, 'UTC')} - INTERVAL ${d} DAY) AS d${d}`,
      )
      .join(', ');
    const params = { site: site.id, now: chTime(now) };
    const [r] = await query<Record<string, number>>(
      `SELECT uniqIf(session_id, ts >= {now:DateTime64(3, 'UTC')} - INTERVAL 15 MINUTE) AS cur, ${windows}
       FROM ${EVENTS} WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= {now:DateTime64(3, 'UTC')} - INTERVAL 7 DAY - INTERVAL 15 MINUTE AND ts < {now:DateTime64(3, 'UTC')}`,
      params,
    );
    if (!r) return [];
    const base = [1, 2, 3, 4, 5, 6, 7].reduce((s, d) => s + Number(r[`d${d}`] ?? 0), 0) / 7;
    const cur = Number(r.cur ?? 0);
    // Nothing under the smallest line can fire, so most checks end here without reading the history.
    if (cur < (own ? own.minVisitors : MIN_SPIKE)) return [];
    if (own && !oldRule(cur, base, own.factor, own.minVisitors)) return [];
    const history = await freshHistory(site.id, a.state.history as History | undefined, now);
    a.state.history = history;
    const learned = learn(history);
    if (
      !own &&
      !(learned.bar === null ? oldRule(cur, base, OLD_RULE.factor, OLD_RULE.minVisitors) : overLine(learned, cur))
    )
      return [];
    const top = await query<{ source: string; channel: string; page: string; n: number }>(
      `SELECT source, any(channel) AS channel, topK(1)(entry_path)[1] AS page, uniq(session_id) AS n FROM ${EVENTS}
       WHERE site_id = {site:String} AND ${OPENED_PAGE} AND ts >= {now:DateTime64(3, 'UTC')} - INTERVAL 15 MINUTE AND ts < {now:DateTime64(3, 'UTC')}
       GROUP BY source ORDER BY n DESC LIMIT 3`,
      params,
    );
    const lead = top[0];
    const times = base >= 1 ? `${Math.round((cur / base) * 10) / 10}× normal` : 'far above normal';
    // The note is a nice-to-have: the alert goes out without it.
    await addNote(
      site,
      { text: `Traffic spike: ${cur} visits in 15 min${lead ? ` from ${lead.source || 'Direct'}` : ''}`, kind: 'auto' },
      null,
    ).catch(orElse(null, '[alerts] the spike note', site.domain));
    const words = [
      learned.scores.length ? howUnusual(learned, cur) : '',
      lead ? `Most came from ${lead.source || 'Direct'} (${lead.n} of ${cur}).` : '',
    ].filter(Boolean);
    return [
      {
        title: `Traffic spike: ${cur} visits in 15 minutes${own ? ` (${times})` : ''}`,
        text: [words.join(' '), ...top.map((t) => `• ${t.source || 'Direct'} → ${t.page || '/'}: ${t.n}`)]
          .filter(Boolean)
          .join('\n'),
        view: 'live',
        data: {
          current: cur,
          baseline: Math.round(base * 10) / 10,
          sources: top,
          rule: own ? 'own' : learned.bar === null ? 'old' : 'learned',
          line: own ? null : needs(learned),
          seen: learned.scores.length ? timesSeen(learned, cur) : null,
          days: Math.round(learned.scores.length / BLOCKS_PER_DAY),
        },
      },
    ];
  },

  async tracking_down(site, a) {
    const hours = Number(a.config.hours ?? 6);
    const [r] = await query<{ recent: number; week: number; last_ms: number | string }>(
      `SELECT countIf(ts >= now64(3) - INTERVAL {h:UInt32} HOUR) AS recent, count() AS week, toUnixTimestamp64Milli(max(ts)) AS last_ms FROM ${EVENTS}
       WHERE site_id = {site:String} AND type = 'pageview' AND ts >= now64(3) - INTERVAL 7 DAY`,
      { site: site.id, h: hours },
    );
    if (!r) return [];
    const expected = (r.week / (7 * 24)) * hours;
    if (r.recent === 0 && expected >= 5 && !a.state.down) {
      a.state.down = true;
      return [
        {
          title: `No visits for ${hours} hours`,
          text: quietWords(Number(r.last_ms), expected, site.timezone),
          view: 'settings',
          data: { expected },
        },
      ];
    }
    if (r.recent > 0 && a.state.down) {
      a.state.down = false;
      return [
        {
          title: 'Tracking is working again',
          text: `Visits are arriving again (${r.recent} pageviews in the last ${hours} hours).`,
          view: 'overview',
        },
      ];
    }
    return [];
  },

  async link_clicks(site, a) {
    const ids = a.config.linkId
      ? [String(a.config.linkId)]
      : listLinks(site.id)
          .filter((l) => Date.now() - l.created_at < 90 * 86_400_000)
          .map((l) => l.id);
    if (!ids.length) return [];
    const rows = await query<{ link_id: string; clicks: number }>(
      `SELECT link_id, countIf(bot = 0) AS clicks FROM ${LINK_CLICKS} WHERE site_id = {site:String} AND link_id IN {ids:Array(String)} GROUP BY link_id`,
      { site: site.id, ids },
    );
    const reached = (a.state.reached ?? {}) as Record<string, number>;
    const milestones = (a.config.milestones as number[]) ?? [1, 10, 100, 1000];
    const out: Message[] = [];
    for (const r of rows) {
      const hit = milestones.filter((m) => r.clicks >= m).pop();
      if (!hit || (reached[r.link_id] ?? 0) >= hit) continue;
      reached[r.link_id] = hit;
      const link = getLink(r.link_id);
      if (!link) continue;
      out.push({
        title:
          hit === 1 ? `First click on "${link.label}"` : `"${link.label}" reached ${hit.toLocaleString('en')} clicks`,
        text: `${r.clicks.toLocaleString('en')} clicks so far · ${shortUrl(link)}`,
        view: 'links',
        data: { link: link.id, clicks: r.clicks, milestone: hit },
      });
    }
    a.state.reached = reached;
    return out;
  },

  async ai_referral(site, a, now) {
    const seen = new Set((a.state.seen as string[] | undefined) ?? []);
    const rows = await query<{ engine: string; page: string; first: string }>(
      `SELECT ai_engine AS engine, argMin(entry_path, ts) AS page, toString(min(ts)) AS first FROM ${EVENTS}
       WHERE site_id = {site:String} AND channel = 'ai_search' AND ai_engine != '' AND type = 'pageview'
         AND ts >= ${a.state.seeded ? `{from:DateTime64(3, 'UTC')}` : `now64(3) - INTERVAL 90 DAY`}
       GROUP BY ai_engine`,
      { site: site.id, from: chTime(Number(a.state.cursor) || now - 3_600_000) },
    );
    a.state.cursor = now - LAG;
    const fresh = rows.filter((r) => !seen.has(r.engine));
    for (const r of rows) seen.add(r.engine);
    a.state.seen = [...seen];
    if (!a.state.seeded) {
      // First run: remember engines that already sent visitors, without announcing them.
      a.state.seeded = true;
      return [];
    }
    return fresh.map((r) => ({
      title: `First visitor from ${r.engine}`,
      text: `${r.engine} sent a visitor to ${r.page || '/'}. AI assistants are starting to recommend your site.`,
      view: 'ai',
      data: r,
    }));
  },

  async new_source(site, a, now) {
    const since = Number(a.state.cursor) || 0;
    const until = now - LAG;
    a.state.cursor = until;
    // First run starts from now: everything older is not news.
    if (!since) return [];
    const { rows } = await sourcesReport(site, new Date(since), new Date(until), 100);
    return rows
      .filter((r) => r.new && r.kind !== 'direct')
      .slice(0, 5)
      .map((r) => {
        const place = r.tracked?.label || (r.url ? r.url.replace(/^https:\/\//, '') : r.campaign || r.source);
        return {
          title: `New: ${place}`,
          text: `${r.source} sent ${r.visitors} ${r.visitors === 1 ? 'visitor' : 'visitors'}${r.landing ? ` to ${r.landing}` : ''} for the first time.${r.url ? `\n${r.url}` : ''}`,
          view: 'sources',
          data: { source: r.source, url: r.url, visitors: r.visitors },
        };
      });
  },

  /** Another address running this site's tag, proved by opening it (copies/copies.ts). Each is said once. */
  async site_copy(site) {
    return (await copyNews(site.id)).map((c) => ({
      ...addressWords(site.domain, c),
      view: 'sources',
      data: { host: c.host, page: c.page, hits: c.hits, what: c.status },
    }));
  },

  /**
   * Someone new in a private area (private/private.ts). Each is said once; nothing here reads the visits
   * database.
   */
  async private_page(site) {
    return (await privateNews(site)).map((n) => ({
      title: n.title,
      text: n.text,
      view: 'settings',
      tab: 'private',
      data: n.data,
    }));
  },

  async frustration(site, a, now) {
    const min = Number(a.config.minSessions ?? 5);
    const rows = await query<{ path: string; cur: number; base: number; rage: number; dead: number; errs: number }>(
      `SELECT path, uniqIf(session_id, ts >= now64(3) - INTERVAL 1 HOUR) AS cur, uniqIf(session_id, ts < now64(3) - INTERVAL 1 HOUR) / 167 AS base,
              sumIf(rage_clicks, ts >= now64(3) - INTERVAL 1 HOUR) AS rage, sumIf(dead_clicks, ts >= now64(3) - INTERVAL 1 HOUR) AS dead,
              sumIf(errors, ts >= now64(3) - INTERVAL 1 HOUR) AS errs
       FROM ${EVENTS}
       WHERE site_id = {site:String} AND type = 'engagement' AND (rage_clicks > 0 OR dead_clicks > 0 OR errors > 0) AND ts >= now64(3) - INTERVAL 7 DAY
       GROUP BY path HAVING cur >= {min:UInt32} AND cur >= 3 * greatest(base, 0.5)
       ORDER BY cur DESC LIMIT 3`,
      { site: site.id, min },
    );
    const fired = (a.state.pages ?? {}) as Record<string, number>;
    const out: Message[] = [];
    for (const r of rows) {
      if (now - (fired[r.path] ?? 0) < 6 * 3_600_000) continue;
      fired[r.path] = now;
      const what = [
        r.rage ? `${r.rage} angry clicks` : '',
        r.dead ? `${r.dead} clicks that did nothing` : '',
        r.errs ? `${r.errs} errors` : '',
      ]
        .filter(Boolean)
        .join(', ');
      out.push({
        title: `Visitors are struggling on ${r.path}`,
        text: `${r.cur} visits in the last hour hit problems (${what}). Usually about ${Math.round(r.base * 10) / 10} per hour.`,
        view: 'behavior',
        data: r,
      });
    }
    a.state.pages = fired;
    return out;
  },

  async report(site, a, now) {
    const cadence = a.config.cadence === 'daily' ? 'daily' : 'weekly';
    const hour = Number(a.config.hour ?? 9);
    const weekday = Number(a.config.weekday ?? 1);
    const local = localNow(new Date(now), site.timezone);
    if (local.h < hour) return [];
    if (cadence === 'weekly' && local.weekday !== weekday) return [];
    const key = localDateKey(new Date(now), site.timezone);
    if (a.state.lastKey === key) return [];
    a.state.lastKey = key;
    const p = cadence === 'daily' ? resolvePeriod('yesterday', site.timezone, new Date(now)) : lastFullWeek(site, now);
    const [o, sources, ins] = await Promise.all([
      overview(site, p, {}),
      breakdown(site, p, {}, 'source', 5),
      insights(site, p, {}).catch(
        orElse([] as Awaited<ReturnType<typeof insights>>, '[alerts] the findings for the digest', site.domain),
      ),
    ]);
    const c = o.current;
    const pv = o.previous;
    const delta = (x: number, y: number) => (y ? ` (${x >= y ? '+' : ''}${Math.round(((x - y) / y) * 100)}%)` : '');
    const lines = [
      `Visitors: ${c.visitors.toLocaleString('en')}${delta(c.visitors, pv.visitors)}`,
      `Revenue: ${money(c.revenue, site.currency)}${delta(c.revenue, pv.revenue)} · Conversion ${c.conversion_rate}%`,
      '',
      'Top sources:',
      ...sources.map(
        (s) =>
          `• ${s.name || 'Direct'}: ${s.visitors} visitors${s.revenue ? `, ${money(s.revenue, site.currency)}` : ''}`,
      ),
    ];
    const top = ins[0];
    if (top) lines.push('', `Worth a look: ${top.title}`, top.fix ? `Try: ${top.fix}` : top.detail);
    if (!c.visitors && !c.revenue) return [];
    // Once a week, over four weeks (a week is too short to tell): the visits AI sent that are counted as
    // Direct.
    if (cadence === 'weekly') {
      const four: Period = { ...p, from: new Date(p.to.getTime() - 28 * 86_400_000) };
      const h = await hiddenAi(site, four).catch(
        orElse(null, '[alerts] the hidden AI visits for the digest', site.domain),
      );
      if (h?.state === 'found' && h.estimate)
        lines.push(
          '',
          `AI sent about ${h.estimate.likely.toLocaleString('en')} more visits in the last 4 weeks than any tool can name (likely ${h.estimate.low.toLocaleString('en')} to ${h.estimate.high.toLocaleString('en')}). They are counted as Direct.`,
        );
    }
    lines.push(...(cadence === 'daily' ? await oneThing(site, now) : await thisWeek(site, now)));
    return [
      {
        title: cadence === 'daily' ? 'Yesterday at a glance' : 'Your week at a glance',
        text: lines.join('\n'),
        view: 'overview',
        data: { current: c, previous: pv },
      },
    ];
  },

  // Yesterday on one A4 page, for paying customers. A team that stops paying stops getting it.
  async pdf_report(site, a, now) {
    const team = site.team_id ? await getTeam(site.team_id) : null;
    if (!team) return [];
    const local = localNow(new Date(now), site.timezone);
    if (local.h < Number(a.config.hour ?? 8)) return [];
    const key = localDateKey(new Date(now), site.timezone);
    if (a.state.lastKey === key) return [];
    const d = await gatherDaily(site, dashboardUrl(site, 'overview'), now);
    // Only once the page is made: a failure here is tried again on the next pass, not skipped for the day.
    a.state.lastKey = key;
    if (nothingToSay(d)) return [];
    const pdf = await renderDailyPdf(d);
    return [
      {
        title: 'Yesterday, on one page',
        text: [story(d), ...(await oneThing(site, now))].join('\n'),
        view: 'overview',
        data: { day: dayBefore(site, now), visitors: d.now.visitors, revenue: d.now.revenue },
        attachments: [{ filename: `${site.domain} ${dayBefore(site, now)}.pdf`, content: pdf }],
      },
    ];
  },
};

/**
 * What the night crew left for this morning (night/night.ts), as lines of a mail. Loaded late: Grow is big,
 * and most checks never need it.
 */
const oneThing = async (site: Site, now: number): Promise<string[]> => {
  const { mailLines } = await import('../night/night');
  return mailLines(site.id, localDateKey(new Date(now), site.timezone)).catch(
    orElse([] as string[], '[alerts] the one thing for the morning mail', site.domain),
  );
};

/** This week's one job, and what came of the last one (brain/mine.ts). Loaded late for the same reason. */
const thisWeek = async (site: Site, now: number): Promise<string[]> => {
  const { weekLines } = await import('../brain/mine');
  return weekLines(site, now).catch(orElse([] as string[], "[alerts] the week's job for the weekly mail", site.domain));
};

/** The local day a report is for: yesterday, as YYYY-MM-DD. */
const dayBefore = (site: Site, now: number) => {
  const t = localNow(new Date(now), site.timezone);
  return localDateKey(
    new Date(localMidnight(t.y, t.m, t.d - 1, site.timezone).getTime() + 12 * 3_600_000),
    site.timezone,
  );
};

/** The 7 complete local days before today, compared with the 7 before those. */
function lastFullWeek(site: Site, now: number): Period {
  const t = localNow(new Date(now), site.timezone);
  const to = localMidnight(t.y, t.m, t.d, site.timezone);
  const from = localMidnight(t.y, t.m, t.d - 7, site.timezone);
  const prevFrom = localMidnight(t.y, t.m, t.d - 14, site.timezone);
  return { key: 'custom', from, to, prevFrom, prevTo: from, interval: 'day', tz: site.timezone };
}

// the loop

let running = false;

/** Alert checks running together. */
const AT_ONCE = 8;

export async function runAlerts(now = Date.now(), only?: (a: Alert) => boolean): Promise<number> {
  if (running) return 0;
  running = true;
  const done = working('alerts and reports');
  let sent = 0;
  try {
    const rows = (await db.all<Row>('SELECT * FROM alerts WHERE enabled = 1')).map(fromRow);
    const due = rows.filter((a) => {
      if (only && !only(a)) return false;
      const kind = ALERT_KINDS[a.kind];
      return !!kind && !(a.last_run_at && now - a.last_run_at < kind.every - 5_000 && !only);
    });
    // A few at a time: each check waits on the databases, so one by one a pass over thousands of sites took
    // most of an hour and alerts arrived late. The daily cap is per alert, so checks running together can't
    // share it.
    await eachAtOnce(
      due,
      AT_ONCE,
      async (a) => {
        const site = getSite(a.site_id);
        if (!site) return;
        let msgs: Message[] = [];
        try {
          msgs = await evaluators[a.kind](site, a, now);
        } catch (e) {
          console.error('[alerts]', a.kind, site.domain, (e as Error).message);
          await db.run('UPDATE alerts SET last_run_at = ? WHERE id = ?', now, a.id);
          return;
        }
        for (const m of msgs) {
          if (!(await underDailyCap(a, now))) break;
          await deliver(site, a, m, now);
          a.last_fired_at = now;
          sent++;
        }
        await db.run(
          'UPDATE alerts SET last_run_at = ?, last_fired_at = ?, state = ? WHERE id = ?',
          now,
          a.last_fired_at,
          JSON.stringify(a.state),
          a.id,
        );
      },
      'alerts',
    );
  } finally {
    running = false;
    done();
  }
  return sent;
}

export function startAlerts(): () => void {
  // A busy minute is skipped: visits come first, and the next minute checks everything that was due.
  const t = setInterval(
    () => busy() || void runAlerts().catch((e) => console.error('[alerts] loop', (e as Error).message)),
    60_000,
  );
  return () => clearInterval(t);
}

/** Send a sample message to check the destinations work. */
export async function testAlert(site: Site, a: Alert): Promise<string[]> {
  // The daily PDF's test is the real page for yesterday, so the owner sees exactly what will come.
  if (a.kind === 'pdf_report') {
    const now = Date.now();
    const d = await gatherDaily(site, dashboardUrl(site, 'overview'), now);
    const pdf = await renderDailyPdf(d);
    return deliver(site, a, {
      title: 'Test: Yesterday, on one page',
      text: [story(d), ...(await oneThing(site, now))].join('\n'),
      view: 'overview',
      data: { test: true },
      attachments: [{ filename: `${site.domain} ${dayBefore(site, now)}.pdf`, content: pdf }],
    });
  }
  return deliver(site, a, {
    title: `Test: ${a.name}`,
    text: `This is how "${ALERT_KINDS[a.kind].label}" alerts for ${site.domain} will look. ${ALERT_KINDS[a.kind].about}`,
    view: 'settings',
    data: { test: true },
  });
}
