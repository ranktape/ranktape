import { firstLook, lookAt } from '../grow/first';
import { getProfile, PROFILE_HOW, PROFILE_STALE_MS, type ProductProfile } from '../grow/profile';
import { loopState } from '../grow/loop';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '../config';
import { createSite, db, getSite, kvGet, kvSet, releaseDomain, sitesForTeams, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { getTeam, listMembers, teamsForUser, ROLE_RANK } from '../auth/accounts';
import {
  callerTeamIds,
  principal,
  roleForTeam,
  siteAccess,
  teamAccess,
  type AppEnv,
  type Principal,
} from '../auth/middleware';
import { ensureDefaultAlerts } from '../alerts/alerts';
import { cliCommand, saidToday } from '../lib/cli';
import { sendEmail } from '../lib/email';
import { HttpError, readJson } from '../lib/http';
import { limits, RateLimiter } from '../lib/ratelimit';
import { publish, stats as liveStats } from '../live/live';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { activeProxy } from '../proxy/proxy';
import { deleteIntegration, integrationFor, listIntegrations, saveIntegration } from '../revenue/integrations';
import {
  OWNER_CHOSEN_SECRET,
  PROVIDERS,
  TEST_SECRET_WE_MAKE,
  looksLikeApiKey,
  providerById,
} from '../revenue/providers';
import {
  announceIntegration,
  integrationView,
  makeSecret,
  proveConnection,
  syncRevenueSource,
  webhookUrl,
} from '../revenue/routes';
import { firstVisitAt } from '../api/stats';
import { siteView, snippet } from '../sites/routes';
import {
  cspBlocks,
  domainExists,
  hasProof,
  inspectPage,
  needsProof,
  parseDomain,
  proofRecord,
  type PageFacts,
} from './check';
import { lastTestVisit, TEST_TTL_MS, testVisitProblem, testVisitUrl } from './first-visit';
import { builderAsk, guideFor, stepsText, tagFor } from '@ranktape/shared/src/install-guides';

/** The first of these workspaces where the caller may make changes (admin or owner). */
async function firstAdminTeam(p: Principal, teamIds: string[]): Promise<string | undefined> {
  for (const id of teamIds) if (ROLE_RANK[(await roleForTeam(p, id)) ?? 'viewer'] >= ROLE_RANK.admin) return id;
  return undefined;
}
import { applyChange, OptionsBody, optionsFor, saveOptions, setupKeys } from './options';
import { orElse } from '../lib/fellback';

/**
 * Setting a site up: the domain checker, proving a domain is yours, and one status that the dashboard, the
 * CLI and AI agents all read. Whoever does a step (a person, the CLI, an agent), every open dashboard hears
 * it the same second.
 */

const checkLimit = new RateLimiter(40, 1);
const claimLimit = new RateLimiter(10, 10 / 300);

const TAKEN = (d: string) =>
  `${d} is already on RankTape in another account. If it's yours, add one DNS record to prove it and it moves to you.`;
const PROOF = (d: string) => `${d} needs proof that it's yours: add one DNS record.`;

/** How many more websites the workspace this person would add to still takes, and which it has. */
export async function placesFor(p: Principal): Promise<{ left: number; has: Set<string> }> {
  const ids = await callerTeamIds(p, teamsForUser);
  const teamId = (await firstAdminTeam(p, ids)) ?? ids[0];
  const team = teamId ? await getTeam(teamId) : null;
  if (!team) return { left: 0, has: new Set() };
  const has = new Set(sitesForTeams([team.id]).map((s) => s.domain));
  return { left: Number.MAX_SAFE_INTEGER, has };
}

/** Every way of adding a site comes through here: the dashboard, approving a computer, and AI agents. */
export async function addSiteFor(
  p: Principal,
  input: { domain: string; timezone?: string; currency?: string; teamId?: string; name?: string },
): Promise<Site> {
  const parsed = parseDomain(input.domain);
  if (parsed.problem) throw new HttpError(400, parsed.problem);
  const teamIds = await callerTeamIds(p, teamsForUser);
  const teamId = input.teamId ?? (await firstAdminTeam(p, teamIds)) ?? teamIds[0];
  if (!teamId) throw new HttpError(400, 'Create a workspace first.');
  const role = await roleForTeam(p, teamId);
  if (!role) throw new HttpError(404, 'Workspace not found', 'not_found');
  if (ROLE_RANK[role] < ROLE_RANK.admin) throw new HttpError(403, 'This needs the admin role.', 'forbidden');
  if (p.kind === 'key' && p.key.site_id)
    throw new HttpError(403, 'This key only works for one site. Create a new key to add sites.', 'forbidden');
  const existing = getSite(parsed.domain);
  if (existing && existing.team_id === teamId) return existing;
  if (existing) throw new HttpError(409, TAKEN(parsed.domain), 'taken');
  if (needsProof(parsed.domain)) throw new HttpError(403, PROOF(parsed.domain), 'proof');
  if (!limits.addSite.take(teamId)) throw new HttpError(429, 'Many websites just now. Try again in an hour.');
  let site: Site;
  try {
    site = await createSite({
      domain: parsed.domain,
      name: input.name,
      timezone: input.timezone,
      currency: input.currency,
      teamId,
    });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  // Weekly report, "tracking stopped", new sale and AI-referral alerts to whoever added the site.
  const email = p.kind === 'user' ? { email: p.user.email, id: p.user.id } : null;
  if (email) await ensureDefaultAlerts(site, email.email, email.id);
  // Read the site right away, in front of everything nobody is waiting for: whoever added it is watching the
  // screen.
  lookAt(site, { now: true });
  return site;
}

function facts(p: PageFacts) {
  return {
    online: p.reachable,
    title: p.title,
    description: p.description,
    image: p.image,
    platform: p.platform,
    platformName: p.platformName,
    hosting: p.hosting,
    payments: p.payments,
    currency: p.currency,
    redirectsTo: p.finalHost,
    hasTag: p.hasTag,
  };
}

type DomainState = 'invalid' | 'not_found' | 'free' | 'yours' | 'taken' | 'proof' | 'tried';

export async function checkDomain(p: Principal, input: string) {
  const parsed = parseDomain(input);
  const domain = parsed.domain;
  if (parsed.problem) return { state: 'invalid' as DomainState, domain, reason: parsed.problem };
  const teamIds = await callerTeamIds(p, teamsForUser);
  const existing = getSite(domain);
  const yours = existing && existing.team_id && teamIds.includes(existing.team_id);
  if (!(await domainExists(domain))) {
    if (yours) return { state: 'yours' as DomainState, domain, siteId: existing.id };
    return {
      state: 'not_found' as DomainState,
      domain,
      suggestion: parsed.suggestion,
      reason: parsed.suggestion
        ? `Did you mean ${parsed.suggestion}?`
        : "We can't find this website. Check the spelling.",
    };
  }
  const page = await inspectPage(domain);
  const base = { domain, ...facts(page) };
  if (yours) return { state: 'yours' as DomainState, siteId: existing.id, ...base };
  if (existing) return { state: 'taken' as DomainState, ...base };
  if (needsProof(domain)) return { state: 'proof' as DomainState, ...base };
  return { state: 'free' as DomainState, ...base };
}

/** Where the tag loads from: the customer's own tracking domain once it works, otherwise this server. */
async function trackerOrigin(site: Site): Promise<string> {
  const own = await activeProxy(site.id);
  return own ? `https://${own.hostname}` : config.appOrigin;
}

// what happened, and what's left

interface Step {
  at: number;
  step: string;
  status: string;
  text: string;
  who: string;
}

/**
 * One thing still to do before a site is fully set up: deploying, a payment key only the owner has, one line
 * in the checkout code. Saved, so it's still there after a restart or the next day, and removed as soon as
 * it's really done (the tag shows up live, the payment company connects), whoever did it.
 */
interface Todo {
  /** deploy · pay:<provider> · quiet:<provider> · sale:<provider> · csp · visit · test · lost */
  key: string;
  /** who has to act: the owner, or their AI */
  who: 'owner' | 'ai';
  /** for the owner, in the dashboard */
  text: string;
  /** a line to copy or an https address to open */
  action?: string;
  /** the same thing told to an AI, when it needs different words */
  ai?: string;
  at: number;
}

const stepsKey = (siteId: string) => setupKeys(siteId).steps;
const todoKey = (siteId: string) => setupKeys(siteId).todo;
// Both can be older than our move to this address: they are said as we would say them today.
const stepsFor = async (siteId: string): Promise<Step[]> =>
  ((await kvGet<Step[]>(stepsKey(siteId))) ?? []).map((x) => ({ ...x, text: saidToday(x.text ?? '') }));
const todosFor = async (siteId: string): Promise<Record<string, Todo>> =>
  Object.fromEntries(
    Object.entries((await kvGet<Record<string, Todo>>(todoKey(siteId))) ?? {}).map(([k, t]) => [
      k,
      {
        ...t,
        text: saidToday(t.text ?? ''),
        ...(t.action ? { action: saidToday(t.action) } : {}),
        ...(t.ai ? { ai: saidToday(t.ai) } : {}),
      },
    ]),
  );

export function safeAction(action: string | undefined): string | undefined {
  if (!action) return undefined;
  const a = action.trim();
  if (/^https:\/\/[^\s"'<>`]+$/.test(a) && a.length <= 500) return a;
  const app = `(?:${[config.appUrl, ...config.oldOrigins].map((o) => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
  const ours = new RegExp(
    `^(npx --yes (--prefer-offline )?${app}/cli/ranktape(-[a-f0-9]{6,40})?\\.tgz|npx ranktape|RANKTAPE_URL=${app} npx ranktape)( [a-z0-9][\\w .:/=@-]*)?$`,
    'i',
  );
  return ours.test(a) && a.length <= 300 ? a : undefined;
}

/**
 * Whether the owner's AI has mapped what the site offers, said where it looks first. Without a map, Grow
 * knows only the rivals the site's own pages name and asks nothing per product: the AI is told to map it
 * before that work.
 */
export function mapState(p: ProductProfile | null, now = Date.now()) {
  if (!p)
    return {
      mapped: false,
      next: `Nobody has mapped what this site offers yet. Before work on growth, rivals or what to build next, map it: ${PROFILE_HOW} Then call save_product_profile.`,
    };
  const day = new Date(p.at).toISOString().slice(0, 10);
  const areas = p.areas.map((x) => x.name);
  return now - p.at > PROFILE_STALE_MS
    ? {
        mapped: day,
        areas,
        next: `Mapped on ${day}, over two months ago: read the site again and send the whole map with save_product_profile.`,
      }
    : { mapped: day, areas };
}

const TODO_ORDER = (k: string) =>
  k === 'deploy'
    ? 0
    : k === 'csp'
      ? 1
      : k === 'test'
        ? 2
        : k === 'visit'
          ? 2
          : k.startsWith('pay:')
            ? 3
            : k.startsWith('quiet:')
              ? 4
              : k.startsWith('sale:')
                ? 5
                : 6;

/**
 * How long a payment company may stay silent after it's set up before the owner is asked to prove it with a
 * test.
 */
export const QUIET_MS = 2 * 86_400_000;

export async function setTodos(site: Site, change: { todo?: Omit<Todo, 'at'>; done?: string[] }): Promise<void> {
  const list = await todosFor(site.id);
  let changed = false;
  for (const k of change.done ?? []) if (list[k]) (delete list[k], (changed = true));
  if (change.todo) {
    const t = change.todo;
    list[t.key] = {
      key: t.key.slice(0, 60),
      who: t.who,
      text: t.text.slice(0, 400),
      action: safeAction(t.action),
      ai: t.ai?.slice(0, 1200),
      at: Date.now(),
    };
    changed = true;
  }
  if (!changed) return;
  await kvSet(todoKey(site.id), list);
  publish(site.id, 'setup', { type: 'todo' });
}

/**
 * Where the owner finishes connecting a payment company: one paste in the dashboard, with no terminal and no
 * key.
 */
const paymentSheet = (site: Site, provider: string): string =>
  `${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=settings&tab=payments&pay=${encodeURIComponent(provider)}`;

function finishPaymentTodo(site: Site, provider: string, at: number): Todo {
  const name = providerById(provider)?.name ?? provider;
  const link = paymentSheet(site, provider);
  return {
    key: `pay:${provider}`,
    who: 'owner',
    text: `Finish connecting ${name}. It takes one paste, right here.`,
    action: link,
    ai: `${name} needs one step from the owner. Never ask for a key or secret in chat. Give them this link, where they paste one value from ${name} and it's done: ${link}`,
    at,
  };
}

/** The one status everyone reads. Cheap enough to call often: the page look is cached for a minute. */
export async function setupStatus(site: Site, opts: { fresh?: boolean } = {}) {
  const local = site.domain.endsWith('.local') || site.domain.includes(':');
  // Everything this status is made of, asked together. One after the other, with the app database far from
  // the server, it took over a second on every opening of the Overview.
  const [[last], page, origin, integrations, saved, tag, options, agents, steps, tested] = await Promise.all([
    query<{ last: string; n: number; first: string }>(
      `SELECT toString(max(ts)) AS last, count() AS n, toString(min(ts)) AS first FROM ${EVENTS} WHERE site_id = {site:String} AND ts > now() - INTERVAL 1 DAY`,
      { site: site.id },
    ).catch(orElse([{ last: '', n: 0, first: '' }], "[setup] today's visits", site.domain)),
    local ? null : inspectPage(site.domain, opts),
    trackerOrigin(site),
    listIntegrations(site.id),
    todosFor(site.id),
    snippet(site),
    optionsFor(site.id),
    agentsFor(site),
    stepsFor(site.id),
    lastTestVisit(site.id).catch((e: Error) => {
      console.error('[setup] last test visit', e.message);
      return null;
    }),
  ]);
  const online = liveStats(site.id).online;
  const blocks = cspBlocks(
    page?.csp,
    page?.tagFrom && config.oldOrigins.includes(page.tagFrom) ? page.tagFrom : origin,
  );
  const receiving = (last?.n ?? 0) > 0 || online > 0;
  // A quiet day doesn't mean it isn't installed: only a site that never had a visit gets told to install.
  const ever = receiving || Boolean(await firstVisitAt(site));
  const payments = integrations.filter((i) => providerById(i.provider)).map(integrationView);
  const paymentsOk = payments.some((x) => x.status === 'ok' || x.has_secret);
  const blocked = blocks.script || blocks.connect;

  // What's left. Saved items go away by themselves once they've really happened.
  const finished = Object.keys(saved).filter((k) => {
    if (k === 'deploy' || k === 'install') return ever || Boolean(page?.hasTag);
    const pay = /^pay:(.+)$/.exec(k);
    return pay ? payments.some((x) => x.provider === pay[1] && x.has_secret) : false;
  });
  if (finished.length) await setTodos(site, { done: finished });
  const todo: Todo[] = Object.values(saved)
    .filter((t) => !finished.includes(t.key))
    // Sales match their visits by themselves now, so nobody is asked to change their checkout (older sites
    // have this saved).
    .filter((t) => !t.key.startsWith('sale:'))
    .map((t) => {
      const pay = /^pay:(.+)$/.exec(t.key);
      return pay && t.who === 'owner' ? finishPaymentTodo(site, pay[1]!, t.at) : t;
    });
  const now = Date.now();
  const testUrl = testVisitUrl(site, now);
  // It worked once, but the home page no longer carries the tag (a redesign, a new template, a removed
  // snippet) and nothing arrives, or its security header now shuts the tag out: tracking broke. The owner
  // sees it on the dashboard and their AI gets the fix.
  const tagGone = Boolean(ever && page?.reachable && !page.hasTag && (!receiving || blocked));
  if (tagGone) {
    const where = [blocks.script && 'script-src', blocks.connect && 'connect-src'].filter(Boolean).join(' and ');
    todo.push({
      key: 'lost',
      who: 'ai',
      text: `RankTape's tag isn't on ${site.domain} any more${blocked ? ' and its security header shuts RankTape out' : ''}, so visits stopped arriving. Your AI can put it back.`,
      ai: `The RankTape tag isn't on the live ${site.domain}. If the code already has it, just deploy. If not, add it to the <head> of every page, wherever pages are written (the layout they share, or the build script that generates them, or the next build removes it again): ${tag}${blocked ? ` The site's Content-Security-Policy also blocks it: add ${origin} to ${where} wherever that header is written.` : ''} Then deploy and call get_setup_status with fresh=true to confirm it's back.`,
      at: now,
    });
  } else if (blocked && !receiving) {
    const where = [blocks.script && 'script-src', blocks.connect && 'connect-src'].filter(Boolean).join(' and ');
    todo.push({
      key: 'csp',
      who: 'ai',
      text: `Your website's security header blocks RankTape. It needs to allow ${origin} in ${where}. Your AI can change this.`,
      ai: `The site's Content-Security-Policy blocks the tag. Add ${origin} to ${where} wherever that header is defined (and in any build step that writes it), then redeploy.`,
      at: now,
    });
  } else if (page?.hasTag && !ever && !todo.some((t) => t.key === 'deploy')) {
    todo.push({
      key: 'visit',
      who: 'owner',
      text: 'The tag is live on your website. Send a test visit and your first visit shows up here.',
      action: testUrl,
      ai: `The tag is live on ${site.domain}. Give the owner this link to open once in their own browser (an automated browser or an AI's doesn't count): it opens their site, and the dashboard turns green the moment the visit arrives: ${testUrl} Then call get_setup_status again.`,
      at: now,
    });
  }
  // The owner pressed "Send a test visit" and it arrived, but didn't count: say why, once, until a visit does
  // count.
  const problem = tested && !ever && now - tested.at < TEST_TTL_MS ? testVisitProblem(tested, site.domain) : null;
  if (problem)
    todo.push({ key: 'test', who: tested!.outcome === 'wrong_site' ? 'ai' : 'owner', text: problem, at: tested!.at });
  // Set up two days ago and nothing at all from the payment company since, not even a test. We can't see
  // their side, so the owner proves it once with a test event; the first one that arrives clears this for
  // good.
  for (const p of payments) {
    if (!p.has_secret || p.receiving || p.status === 'error' || !p.waiting_since || now - p.waiting_since < QUIET_MS)
      continue;
    const since = new Date(p.waiting_since).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: site.timezone || 'UTC',
    });
    const link = paymentSheet(site, p.provider);
    // Razorpay has no "send test event" button: a payment in its Test mode is the test.
    const prove = TEST_SECRET_WE_MAKE.has(p.provider)
      ? `Pay once on your site in ${p.name}'s Test mode`
      : 'Send one test event from its Webhooks page';
    todo.push({
      key: `quiet:${p.provider}`,
      who: 'owner',
      text: `Nothing has arrived from ${p.name} since ${since}, not even a test. If you sold anything since then, ${p.name} isn't sending to RankTape. ${prove} to prove it.`,
      action: link,
      ai: `${p.name} is set up on RankTape's side, but nothing has arrived from it since ${since}: no sale and no test event. RankTape can't see ${p.name}'s side, so it isn't proven to work. Ask the owner to check that RankTape's webhook address is in ${p.name}'s Webhooks settings, then: ${prove.toLowerCase()}. This link shows the address and turns green when the test arrives: ${link}`,
      at: p.waiting_since,
    });
  }
  todo.sort((a, b) => TODO_ORDER(a.key) - TODO_ORDER(b.key) || a.at - b.at);

  return {
    site: { id: site.id, domain: site.domain, timezone: site.timezone, currency: site.currency },
    tag,
    tracker_origin: origin,
    tracking: {
      receiving,
      ever,
      online,
      events_24h: last?.n ?? 0,
      last_event_at: last?.n ? last.last : null,
      broken: tagGone,
    },
    page: page
      ? {
          online: page.reachable,
          has_tag: page.hasTag,
          platform: page.platform,
          platform_name: page.platformName,
          payments_seen: page.payments,
          blocked_by_security_header: blocked ? { script: blocks.script, connect: blocks.connect } : null,
        }
      : null,
    payments,
    server_is_public: !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(config.appUrl),
    next: !ever ? 'install' : !paymentsOk ? 'payments' : 'done',
    /**
     * "Send a test visit": the owner opens this once, and the screen hears it the same second
     * (setup/first-visit.ts)
     */
    test_visit: { url: testUrl, last: tested },
    todo,
    /** the same list, worded for an AI that reads this through the CLI or MCP */
    next_steps: todo.map(
      (t) =>
        t.ai ??
        (t.action && t.who === 'owner'
          ? `${t.text} Give the owner this to ${t.action.startsWith('https://') ? 'open' : 'run in their own terminal, in the project folder'}: ${t.action}`
          : t.text),
    ),
    cli: cliCommand(),
    /** what the owner lets their AI do here. The AI can do less, never more */
    options,
    /** the AIs connected to this site (MCP sign-ins and command-line keys), most recent first */
    agents,
    steps,
  };
}

/**
 * Who can work on this site for the owner: AI apps signed in over MCP (Claude, ChatGPT, Cursor…) and
 * command-line keys from approving a computer. When there is one, the dashboard hands it jobs instead of
 * asking the owner to copy them.
 */
export async function agentsFor(site: Site): Promise<Array<{ name: string; via: 'mcp' | 'cli'; at: number }>> {
  if (!site.team_id) return [];
  const now = Date.now();
  const [tokens, keys] = await Promise.all([
    // Asked without the moment in it, so the answer is kept beside the server (db/near.ts): every opening of
    // Home asks this.
    db.all<{ name: string; at: number; ends: number }>(
      'SELECT c.name AS name, t.created_at AS at, t.expires_at AS ends FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.team_id = ? AND t.revoked_at IS NULL ORDER BY t.expires_at DESC LIMIT 500',
      site.team_id,
    ),
    // Only keys something has used: one made for a server script and never used isn't an AI waiting for jobs.
    db.all<{ name: string; at: number }>(
      'SELECT name, last_used_at AS at FROM api_keys WHERE team_id = ? AND revoked_at IS NULL AND last_used_at IS NOT NULL AND (site_id IS NULL OR site_id = ?)',
      site.team_id,
      site.id,
    ),
  ]);
  const apps = new Map<string, number>();
  for (const t of tokens) if (Number(t.ends) > now) apps.set(t.name, Math.max(apps.get(t.name) ?? 0, Number(t.at)));
  return [
    ...[...apps].map(([name, at]) => ({ name, via: 'mcp' as const, at })),
    ...keys.map((k) => ({ name: k.name, via: 'cli' as const, at: Number(k.at) })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
}

/**
 * A step someone (usually an agent) just finished. Kept briefly, so a dashboard opened a moment later still
 * sees it.
 */
async function reportStep(
  site: Site,
  step: { step: string; status: string; text: string; who: string },
): Promise<void> {
  const row = {
    at: Date.now(),
    step: step.step.slice(0, 40),
    status: step.status.slice(0, 12),
    text: step.text.slice(0, 240),
    who: step.who.slice(0, 60),
  };
  await kvSet(stepsKey(site.id), [...(await stepsFor(site.id)), row].slice(-12));
  publish(site.id, 'setup', { type: 'step', ...row });
}

function whoIs(p: Principal): string {
  return p.kind === 'key' ? p.key.name : p.kind === 'oauth' ? p.grant.clientId : p.user.name || p.user.email;
}

export function howToInstall(platform: string | null, tag: string, domain: string): string {
  const g = guideFor(platform);
  if (g.id === 'html') return `Add this to the <head> of every page, in the layout or template all pages share: ${tag}`;
  const steps = stepsText(g, domain);
  if (g.plugin)
    return `${domain} is built with ${g.name}. Guide the owner through these steps, one at a time:\n${steps}\nThe plugin: ${config.appUrl}/downloads/ranktape-wordpress.zip`;
  if (g.builder)
    return `${domain} is built with ${g.name}, whose own AI edits the site. Guide the owner through these steps, one at a time:\n${steps}\nThe request to paste into ${g.name}'s chat:\n${builderAsk(tag)}`;
  return `${domain} is built with ${g.name}. Guide the owner through these steps, one at a time:\n${steps}\nWhat to paste, exactly as written:\n${tagFor(g.id, tag)}`;
}

export const setupRoutes = new Hono<AppEnv>();

/** Is this address usable, and what can we fill in for them? Called while typing. */
setupRoutes.get('/check', async (c) => {
  const p = principal(c);
  const who = p.kind === 'user' ? p.user.id : p.kind === 'key' ? p.key.id : p.grant.userId;
  if (!checkLimit.take(who)) throw new HttpError(429, 'Slow down a little and try again.');
  return c.json(await checkDomain(p, c.req.query('domain') ?? ''));
});

const ClaimBody = z.object({
  domain: z.string().min(1).max(253),
  teamId: z.string().max(60).optional(),
  timezone: z.string().max(80).optional(),
  currency: z.string().max(3).optional(),
});

async function claimTeam(c: Parameters<typeof principal>[0], teamId?: string): Promise<string> {
  const p = principal(c);
  const id = teamId ?? (await firstAdminTeam(p, await callerTeamIds(p, teamsForUser)));
  if (!id) throw new HttpError(400, 'Create a workspace first.');
  await teamAccess(c, id, 'admin');
  return id;
}

/** The DNS record that proves the domain is yours. */
setupRoutes.post('/claim', async (c) => {
  const body = ClaimBody.safeParse(await readJson(c));
  if (!body.success) throw new HttpError(400, 'Enter a website address.');
  const parsed = parseDomain(body.data.domain);
  if (parsed.problem) throw new HttpError(400, parsed.problem);
  const teamId = await claimTeam(c, body.data.teamId);
  return c.json({ domain: parsed.domain, record: proofRecord(teamId, parsed.domain) });
});

/** Checks the record. If it's there, the domain moves to this workspace, starting clean. */
setupRoutes.post('/claim/verify', async (c) => {
  const p = principal(c);
  const body = ClaimBody.safeParse(await readJson(c));
  if (!body.success) throw new HttpError(400, 'Enter a website address.');
  const parsed = parseDomain(body.data.domain);
  if (parsed.problem) throw new HttpError(400, parsed.problem);
  const teamId = await claimTeam(c, body.data.teamId);
  const who = p.kind === 'user' ? p.user.id : teamId;
  if (!claimLimit.take(who)) throw new HttpError(429, 'DNS changes can take a few minutes. Try again shortly.');
  const domain = parsed.domain;
  const site = await claimDomain(p, teamId, domain, body.data);
  return c.json({ site: siteView(site, await roleForTeam(p, teamId)) }, 201);
});

export async function claimDomain(
  p: Principal,
  teamId: string,
  domain: string,
  input: { timezone?: string; currency?: string },
  txt?: Parameters<typeof hasProof>[2],
): Promise<Site> {
  if (!(await hasProof(teamId, domain, txt)))
    throw new HttpError(409, "We don't see the record yet. DNS changes can take a few minutes.", 'no_record');
  const existing = getSite(domain);
  if (existing && existing.team_id === teamId) return existing;
  // Whether there is room for it here is known before anything is taken from the people who have it now.
  if (existing) {
    const previousTeam = existing.team_id;
    await releaseDomain(existing.id, domain);
    // The people who had it must hear about it, in case this wasn't expected.
    if (previousTeam) {
      const owners = (await listMembers(previousTeam))
        .filter((m) => m.role === 'owner' || m.role === 'admin')
        .map((m) => m.email);
      if (owners.length) {
        void sendEmail({
          to: owners,
          subject: `${domain} moved to another RankTape account`,
          title: `${domain} moved to another account`,
          text: `Someone proved they control ${domain} with a DNS record, so new visits now go to their account.\n\nYour past data stays with you, and they can't see it.`,
          note: "Didn't expect this? Check who can change your DNS, and reply to this email.",
        }).catch(orElse(undefined, '[setup] telling the old owners their site moved', domain));
      }
    }
  }
  const site = await createSite({ domain, timezone: input.timezone, currency: input.currency, teamId });
  if (p.kind === 'user') await ensureDefaultAlerts(site, p.user.email, p.user.id);
  return site;
}

const loopHere = async (site: Site, words?: 'cli') =>
  loopState(site, words).catch(orElse(undefined, '[setup] where the loop stands', site.domain));

setupRoutes.get('/:site/setup', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  // A key (the command line) also gets where Grow's loop stands and the next move, in command-line words.
  const key = c.get('principal')?.kind === 'key';
  const [s, loop] = await Promise.all([
    setupStatus(site, { fresh: c.req.query('fresh') === '1' }),
    key ? loopHere(site, 'cli') : undefined,
  ]);
  return c.json(loop ? { ...s, grow_loop: loop } : s);
});

/**
 * The AIs connected to this site, so the dashboard can hand a job to one instead of asking the owner to copy
 * it.
 */
setupRoutes.get('/:site/agents', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ agents: await agentsFor(site) });
});

// Generous limits, cut to size when saved: a long message must never cost the owner a to-do.
const TodoBody = z.object({
  key: z.string().min(1).max(60),
  who: z.enum(['owner', 'ai']),
  text: z.string().min(1).max(2000),
  action: z.string().max(500).optional(),
  ai: z.string().max(4000).optional(),
});
const StepBody = z.object({
  step: z.string().min(1).max(40),
  status: z.enum(['start', 'ok', 'warn', 'fail']).default('ok'),
  text: z.string().min(1).max(1000),
  /** something still to do, shown in the dashboard until it's done */
  todo: TodoBody.optional(),
  /** keys of things that are done now */
  done: z.array(z.string().max(60)).max(20).optional(),
});

/** An agent (or the CLI) saying what it just did, shown live in every open dashboard. */
setupRoutes.post('/:site/setup/log', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = StepBody.safeParse(await readJson(c));
  if (!body.success) throw new HttpError(400, 'Send step, status and text.');
  const { todo, done, ...step } = body.data;
  c.set('aiNote', step.text);
  if (todo || done) await setTodos(site, { todo, done });
  await reportStep(site, { ...step, who: whoIs(principal(c)) });
  return c.json({ ok: true }, 201);
});

/**
 * Changing what the AI may do. Only a person, logged in, can: a key (which is what an AI holds) can't widen
 * its own permissions. Turning deploying on here allows "the usual way"; a command is only allowed by
 * approving it on screen.
 */
setupRoutes.put('/:site/setup/options', async (c) => {
  const p = principal(c);
  if (p.kind !== 'user') throw new HttpError(403, 'Only the owner can change this, in the dashboard.', 'forbidden');
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = OptionsBody.safeParse(await readJson(c));
  if (!body.success) throw new HttpError(400, 'Send the options to change.');
  const current = await optionsFor(site.id);
  const next = applyChange(current, body.data);
  const saved = await saveOptions(site.id, next, p.user.name || p.user.email);
  publish(site.id, 'setup', { type: 'options' });
  return c.json(saved);
});

// what an agent does for each payment company

/**
 * The agent has the owner's payment key on their computer, so the webhook gets created there. That key never
 * comes to us; only the signing secret does.
 */
const AUTOMATIC: Record<string, { env: string; steps: (url: string, events: string[], secret?: string) => string }> = {
  stripe: {
    env: 'STRIPE_SECRET_KEY',
    steps: (url, events) =>
      `curl https://api.stripe.com/v1/webhook_endpoints -u "$STRIPE_SECRET_KEY:" --data-urlencode "url=${url}" -d description=RankTape ${events.map((e) => `-d "enabled_events[]=${e}"`).join(' ')}\nThe answer's "secret" field (whsec_...) is the signing secret.`,
  },
  paddle: {
    env: 'PADDLE_API_KEY',
    steps: (url, events) =>
      `curl https://api.paddle.com/notification-settings -H "Authorization: Bearer $PADDLE_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ description: 'RankTape', type: 'url', destination: url, subscribed_events: events })}'\nUse https://sandbox-api.paddle.com for a sandbox key. The answer's data.endpoint_secret_key is the signing secret.`,
  },
  polar: {
    env: 'POLAR_ACCESS_TOKEN',
    steps: (url, events) =>
      `curl https://api.polar.sh/v1/webhooks/endpoints -H "Authorization: Bearer $POLAR_ACCESS_TOKEN" -H "Content-Type: application/json" -d '${JSON.stringify({ url, format: 'raw', events })}'\nThe token needs the webhooks:write scope. The answer's "secret" field is the signing secret.`,
  },
  dodo: {
    env: 'DODO_PAYMENTS_API_KEY',
    steps: (url, events) =>
      `curl https://live.dodopayments.com/webhooks -H "Authorization: Bearer $DODO_PAYMENTS_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ url, description: 'RankTape', filter_types: events })}'\nThen curl https://live.dodopayments.com/webhooks/<id from that answer>/secret with the same header. Its "secret" field is the signing secret. Use test.dodopayments.com for a test key.`,
  },
  // Lemon Squeezy has the owner choose the secret. Made by hand here it would sit in the chat, so the CLI
  // makes it on the owner's computer, creates the webhook with their key and saves it, without ever printing
  // it.
  lemonsqueezy: {
    env: 'LEMONSQUEEZY_API_KEY',
    steps: () =>
      `Run ${cliCommand()} pay lemonsqueezy in the project, with LEMONSQUEEZY_API_KEY set. It makes the secret, creates the webhook and saves it here, and never prints the secret.`,
  },
};

const BY_HAND: Record<string, string> = {
  razorpay: 'Razorpay → Account & Settings → Webhooks → Add new webhook',
  cashfree: 'Cashfree → Developers → Webhooks → Add webhook endpoint',
  shopify: 'Shopify admin → Settings → Notifications → Webhooks → Create webhook (JSON)',
  woocommerce:
    "In RankTape, the owner types the store's address and presses Approve on the store: RankTape makes the webhooks itself, with no copying",
};

addTools(({ tool, access, principal: p, cloud }) => {
  tool(
    'add_site',
    {
      title: 'Add a website',
      description:
        'Add a website to RankTape. Accepts any form of the address. If it is already on another account, the error says how the owner can prove it with a DNS record. The site then needs the RankTape tag, which the setup status has.',
      write: true,
    },
    {
      domain: z.string().min(3).max(253),
      currency: z.string().length(3).optional().describe('3-letter code revenue is reported in, e.g. INR'),
      timezone: z.string().max(80).optional().describe('IANA zone, e.g. Asia/Kolkata'),
    },
    async (a) => {
      try {
        const site = await addSiteFor(p, { domain: a.domain, currency: a.currency, timezone: a.timezone });
        return { site: site.domain, id: site.id, tag: await snippet(site) };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );

  tool(
    'get_setup_status',
    {
      title: 'Setup status',
      description:
        "Is the site really tracking and which payment companies are connected? Gives the exact tag to add to the site's <head> and where it goes on the platform the site is built with (how_to_install), whether the home page has it, whether a security header (CSP) blocks it and which address to allow, and the next step. When the tag is live and no visit has arrived, test_visit.url is an address for the owner to open once in their own browser: the dashboard turns green the moment it arrives, and test_visit.last says what happened to the last one. For setting up RankTape, and for confirming that each step worked.",
    },
    {
      ...toolArgs.siteArg,
      fresh: z.boolean().optional().describe("Look at the home page again now instead of using the last minute's look"),
    },
    async (a) => {
      const { site } = await access(a.site);
      const [s, look, map, loop] = await Promise.all([
        setupStatus(site, { fresh: a.fresh }),
        firstLook(site),
        getProfile(site.id).catch(orElse(undefined, '[setup] the product map', site.domain)),
        loopHere(site),
      ]);
      const blocked = s.page?.blocked_by_security_header;
      return {
        ...s,
        steps: undefined,
        site_check:
          look.state === 'none' && !look.risks
            ? undefined
            : {
                ...look,
                more: 'get_site_test has every check and the exact change for each fix. risks (when present) are pages real visitors open that are dropping out of Google: fix each group the way its "fix" says, then call mark_deploy to have them opened again.',
              },
        ...(map === undefined ? {} : { product_map: mapState(map) }),
        // Where Grow's loop stands (map, check, fix, measure) and the one next move: what the owner sees
        // first in Grow.
        ...(loop ? { grow_loop: loop } : {}),
        how_to_install: howToInstall(s.page?.platform ?? null, s.tag, site.domain),
        ...(blocked
          ? {
              fix_security_header: `The site's Content-Security-Policy blocks the tag. Add ${s.tracker_origin} to ${[blocked.script && 'script-src', blocked.connect && 'connect-src'].filter(Boolean).join(' and ')}.`,
            }
          : {}),
        ...(s.server_is_public
          ? {}
          : {
              warning:
                "This RankTape server only exists on the owner's own computer, so a real website cannot reach it. Tell the owner it needs a public https address first (on a server: ./setup.sh stats.example.com).",
            }),
      };
    },
  );

  // An AI on its maker's computers is given no place for a secret: what it is told stays in that chat, and
  // ChatGPT's directory refuses an app that asks for one (plugin guidelines 4.2 b). An AI on the owner's
  // computer may pass it on.
  const payArgs = { ...toolArgs.siteArg, provider: z.string().max(30) };
  const paySecret = {
    secret: z.string().min(8).max(500).optional().describe('The webhook signing secret the payment company gave you'),
  };
  tool(
    'connect_payment',
    {
      destroys: true,
      web: true,
      title: 'Connect a payment company',
      description: cloud
        ? `Connect ${PROVIDERS.map((x) => x.id).join(', ')} so each sale is matched to the visit that brought it. Gives the page in RankTape where the owner, signed in, finishes it themselves: no key and no secret is ever typed in a chat.`
        : `Connect ${PROVIDERS.map((x) => x.id).join(', ')} so each sale is matched to the visit that brought it. Without "secret" it gives the webhook address and the exact way to create it on the owner's computer with their own key, which RankTape never needs. With the signing secret it finishes the connection. The dashboard updates the same second.`,
      write: true,
    },
    cloud ? (payArgs as typeof payArgs & typeof paySecret) : { ...payArgs, ...paySecret },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const provider = providerById(a.provider);
      if (!provider) throw new ToolError(`Unknown provider. Use one of: ${PROVIDERS.map((x) => x.id).join(', ')}`);
      if (a.secret && looksLikeApiKey(a.secret))
        throw new ToolError(
          `That looks like an API key, so it wasn't saved. This needs the ${provider.setup.secretLabel} from the webhook in ${provider.name}. Never ask the owner for an API key in chat.`,
        );
      // A secret for a webhook the owner adds by hand (Razorpay, WooCommerce) is made here, kept here, and
      // shown only to the owner, signed in: it never goes back to the AI, so it never sits in a chat.
      const had = await integrationFor(site.id, provider.id);
      const byHand = OWNER_CHOSEN_SECRET.has(provider.id) && !AUTOMATIC[provider.id];
      const generated = !a.secret && byHand && !had?.has_secret ? makeSecret('live') : undefined;
      const testGenerated =
        !a.secret && byHand && TEST_SECRET_WE_MAKE.has(provider.id) && !had?.has_test_secret
          ? makeSecret('test')
          : undefined;
      const integration = await saveIntegration(
        site.id,
        provider.id,
        a.secret
          ? { secret: a.secret, config: { generated: false } }
          : {
              ...(generated ? { secret: generated } : {}),
              ...(testGenerated ? { testSecret: testGenerated } : {}),
              ...(generated || testGenerated ? { config: { generated: true } } : {}),
            },
      );
      await syncRevenueSource(getSite(site.id)!);
      announceIntegration(site.id, provider.id);
      if (cloud)
        return {
          provider: provider.id,
          status: integration.status,
          connected: integration.has_secret,
          owner_finishes_here: paymentSheet(site, provider.id),
          then: `Give the owner this link. RankTape walks them through ${provider.name} there, signed in. Never ask for a key or a secret in this chat.`,
          link_each_sale: provider.setup.refHow,
        };
      const url = webhookUrl(integration);
      const auto = AUTOMATIC[provider.id];
      const done = Boolean(a.secret);
      const proof = integration.has_secret ? await proveConnection(integration) : null;
      return {
        provider: provider.id,
        status: integration.status,
        has_secret: integration.has_secret,
        ...(proof ? { working: proof.ok, ...(proof.problem ? { problem: proof.problem } : {}) } : {}),
        webhook_url: url,
        events: provider.setup.events,
        ...(done
          ? {
              next: `Connected. ${provider.id === 'razorpay' ? 'Razorpay has no test button: one test payment on the site, in Razorpay Test mode, proves it' : `Send a test event from ${provider.name}`}, or wait for the next real payment. ${provider.setup.refHow}`,
            }
          : auto
            ? {
                owner_can_finish_here: paymentSheet(site, provider.id),
                create_webhook: auto.steps(url, provider.setup.events),
                key_env: auto.env,
                then:
                  provider.id === 'lemonsqueezy'
                    ? 'Nothing more to send here.'
                    : 'Call connect_payment again with secret set to the signing secret.',
              }
            : {
                owner_can_finish_here: paymentSheet(site, provider.id),
                create_webhook_by_hand: BY_HAND[provider.id],
                then:
                  provider.id === 'woocommerce'
                    ? `Send the owner this link: ${paymentSheet(site, provider.id)}. They type their store's address and press Approve on their store; WooCommerce gives RankTape a key that never reaches a chat, and RankTape makes the webhooks. Never ask for a key or a secret.`
                    : byHand
                      ? `Send the owner this link: ${paymentSheet(site, provider.id)}. It walks them through ${provider.name}'s form and shows the secret to them, signed in. Never ask for the secret, and never paste one in chat.`
                      : `Ask the owner to add the address there and choose these events: ${provider.setup.events.join(', ')}. Then call connect_payment again with the ${provider.setup.secretLabel}.`,
              }),
        link_each_sale: provider.setup.refHow,
      };
    },
  );

  tool(
    'test_payment',
    {
      web: true,
      title: 'Check a payment connection',
      description:
        "Checks that a connected payment company can really reach RankTape: sends one signed event through the public webhook address, past the signature check, and records nothing. It can't tell whether the webhook exists on the company's side.",
    },
    { ...toolArgs.siteArg, provider: z.string().max(30) },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const i = await integrationFor(site.id, a.provider);
      if (!i) throw new ToolError(`${a.provider} is not connected. Use connect_payment first.`);
      const proof = await proveConnection(i);
      return { provider: a.provider, working: proof.ok, ...(proof.problem ? { problem: proof.problem } : {}) };
    },
  );

  tool(
    'disconnect_payment',
    {
      destroys: true,
      title: 'Disconnect a payment company',
      description: 'Stop receiving payments from a provider. Past payments stay in reports.',
      write: true,
    },
    { ...toolArgs.siteArg, provider: z.string().max(30) },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const i = await integrationFor(site.id, a.provider);
      if (!i) throw new ToolError(`${a.provider} is not connected.`);
      await deleteIntegration(site.id, i.id);
      await syncRevenueSource(getSite(site.id)!);
      announceIntegration(site.id, a.provider);
      return { ok: true };
    },
  );

  tool(
    'report_setup_step',
    {
      title: 'Report a setup step',
      description:
        "Shows one short line about a setup step just done, live in the owner's dashboard. owner_todo holds something only the owner can do (deploy, a payment key): it stays in their dashboard until it's done.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      step: z.string().max(40).describe('Short name: install, payments, deploy…'),
      status: z.enum(['start', 'ok', 'warn', 'fail']).optional(),
      text: z.string().min(1).max(240),
      owner_todo: z
        .object({
          key: z.string().min(1).max(60).describe('deploy, pay:<provider>, sale:<provider>…'),
          text: z.string().min(1).max(300).describe('What the owner has to do, in one plain sentence'),
        })
        .optional(),
      done: z.array(z.string().max(60)).max(20).optional().describe('Keys of things that are finished now'),
    },
    async (a) => {
      const { site } = await access(a.site, 'member');
      if (a.owner_todo || a.done)
        await setTodos(site, { todo: a.owner_todo ? { ...a.owner_todo, who: 'owner' } : undefined, done: a.done });
      await reportStep(site, { step: a.step, status: a.status ?? 'ok', text: a.text, who: whoIs(p) });
      return { ok: true };
    },
  );
});
