import { eachAtOnce } from '../lib/each';
import { db, getSite, type Site } from '../db/app';
import { recordDeployOnce, type Deploy } from '../grow/deploys';
import { sha256Hex } from '../lib/crypto';
import { busy } from '../lib/load';
import { publish } from '../live/live';
import { integrationFor, saveIntegration, setIntegrationStatus } from '../revenue/integrations';
import { VercelGone, ask, forgetToken, linkOf, ownerOf, signatureOk, vercelOn, type VercelLink } from './client';
import { config } from '../config';
import { drainDue, ensureDrain, removeDrain, type DrainState } from './drain';

export {
  VERCEL_REDIRECT,
  VERCEL_WEBHOOK,
  exchangeCode,
  forgetToken,
  installUrl,
  vercelNet,
  vercelOn,
  type VercelLink,
} from './client';

/**
 * Vercel, connected with one press: the owner installs our integration on Vercel's own page, we find their
 * project by the site's domain, and from then on every production release arrives by itself (a webhook, plus
 * a daily read for any webhook missed).
 *
 * What is kept: the installation's id (icfg_…), encrypted, in the site's integrations row. With our client
 * secret it buys a token that lasts an hour (Vercel's "short-lived access tokens"); that token stays in this
 * server's memory and is never written down, logged or answered to anyone. The token Vercel hands over at
 * install is thrown away unused, as Vercel asks of new integrations.
 */

const DAY = 86_400_000;
/** How far back the first read looks for releases. */
const FIRST_READ_DAYS = 30;
/**
 * Each read looks again this far behind the last one: a deployment is listed by when it was made, and a build
 * that was still running last time (Vercel stops builds at 45 minutes) is READY now. Releases already here
 * are skipped by id.
 */
const OVERLAP_MS = 2 * 3_600_000;

interface VercelProject {
  id: string;
  name: string;
  /** the domains Vercel checked the owner controls */
  domains: string[];
}

/** Every project the installation may see (Vercel shows only the owner's own), each with its verified domains. */
export async function listProjects(link: VercelLink): Promise<VercelProject[]> {
  const r = await ask<{ projects?: Array<{ id?: unknown; name?: unknown }> }>(link, '/v9/projects', { limit: '100' });
  if (r.status >= 300) throw new Error(`Vercel didn't list the projects (${r.status}).`);
  const projects = (r.body.projects ?? [])
    .flatMap((p) =>
      typeof p.id === 'string' && typeof p.name === 'string'
        ? [{ id: p.id, name: p.name, domains: [] as string[] }]
        : [],
    )
    .slice(0, 100);
  // A few at a time: a team with many projects is read in seconds, without a burst at Vercel.
  let next = 0;
  const worker = async () => {
    while (next < projects.length) {
      const p = projects[next++]!;
      const d = await ask<{ domains?: Array<{ name?: unknown; verified?: unknown }> }>(
        link,
        `/v9/projects/${encodeURIComponent(p.id)}/domains`,
        { verified: 'true', limit: '100' },
      );
      if (d.status >= 300) throw new Error(`Vercel didn't list the domains of ${p.name} (${d.status}).`);
      p.domains = (d.body.domains ?? []).flatMap((x) =>
        x.verified === true && typeof x.name === 'string' ? [x.name.toLowerCase().replace(/\.$/, '')] : [],
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, projects.length) }, worker));
  return projects;
}

const bare = (domain: string): string =>
  domain
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');

/** The projects serving this site: a verified domain of theirs is the site's own name, with or without www. */
function matchProjects(domain: string, projects: VercelProject[]): VercelProject[] {
  const d = bare(domain);
  return projects.filter((p) => p.domains.some((x) => x === d || x === `www.${d}`));
}

const nameOf = (p: VercelProject, domain: string): string => {
  const shown = p.domains.find((x) => bare(x) === bare(domain)) ?? p.domains[0];
  return shown ? `${p.name} · ${shown}` : p.name;
};

const say = (siteId: string, extra: Record<string, unknown> = {}) =>
  publish(siteId, 'grow', { type: 'connect', id: 'vercel', ...extra });

/**
 * AI reads from Vercel's logs, asked for once the project is known (vercel/drain.ts). Never in the owner's
 * way.
 */
function drainSoon(siteId: string): void {
  void ensureDrain(siteId)
    .then((d) => d && say(siteId))
    .catch((e) => console.error('[vercel] drain', siteId, (e as Error).message));
}

async function setLink(
  siteId: string,
  projectId: string,
  owner: string,
  installation: string,
  now = Date.now(),
): Promise<void> {
  await db.run(
    'INSERT INTO vercel_links (site_id, project_id, owner_id, install_hash, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (site_id) DO UPDATE SET project_id = excluded.project_id, owner_id = excluded.owner_id, install_hash = excluded.install_hash, at = excluded.at',
    siteId,
    projectId,
    owner,
    sha256Hex(installation),
    now,
  );
}

/**
 * Back from Vercel: keep the installation (encrypted), and pick the project by the site's domain. One match
 * is connected at once; several, or none, leave a choice between this installation's own projects.
 */
export async function saveConnection(
  site: Site,
  link: VercelLink,
  projects: VercelProject[],
  by: string | null,
): Promise<{ project: VercelProject | null }> {
  const matches = matchProjects(site.domain, projects);
  const one = matches.length === 1 ? matches[0]! : null;
  const offered = (matches.length > 1 ? matches : projects).slice(0, 100);
  const i = await saveIntegration(site.id, 'vercel', {
    secret: JSON.stringify({ installation: link.installation }),
    config: {
      via: 'vercel',
      team: link.teamId,
      user: link.userId,
      property: one?.id ?? null,
      propertyName: one ? nameOf(one, site.domain) : null,
      choices: offered.map((p) => ({ id: p.id, name: nameOf(p, site.domain) })),
      connectedBy: by,
      initialSyncDone: false,
      lastSyncAt: 0,
      seenUntil: 0,
    },
  });
  await setIntegrationStatus(i.id, 'ok');
  if (one) {
    await setLink(site.id, one.id, ownerOf(link), link.installation);
    drainSoon(site.id);
  } else await db.run('DELETE FROM vercel_links WHERE site_id = ?', site.id);
  say(site.id);
  return { project: one };
}

/**
 * The owner picked their project. Only one this installation was offered, and Vercel must still show it to
 * the installation: a project of another team, or one taken away since, is refused.
 */
export async function chooseProject(site: Site, projectId: string): Promise<void> {
  const i = await integrationFor(site.id, 'vercel');
  const pick = ((i?.config.choices as Array<{ id: string; name: string }> | undefined) ?? []).find(
    (c) => c.id === projectId,
  );
  if (!i || i.config.via !== 'vercel' || !pick) throw new Error('Pick one from the list.');
  const link = await linkOf(i);
  if (!link) throw new Error('Connect Vercel again.');
  const r = await ask<{ id?: unknown }>(link, `/v9/projects/${encodeURIComponent(projectId)}`);
  if (r.status >= 300 || r.body.id !== projectId)
    throw new Error("Vercel doesn't show that project to this connection. Connect again and allow it.");
  await saveIntegration(site.id, 'vercel', {
    config: { property: projectId, propertyName: pick.name, initialSyncDone: false, lastSyncAt: 0, seenUntil: 0 },
  });
  await setLink(site.id, projectId, ownerOf(link), link.installation);
  drainSoon(site.id);
  say(site.id);
}

/**
 * Forget the connection. Releases already recorded stay: they are the site's history, and verdicts rest on
 * them.
 */
export async function disconnectVercel(siteId: string): Promise<void> {
  await removeDrain(siteId);
  const i = await integrationFor(siteId, 'vercel');
  await db.run('DELETE FROM vercel_links WHERE site_id = ?', siteId);
  if (i) await db.run('DELETE FROM integrations WHERE id = ?', i.id);
  say(siteId);
}

/** Stopped on Vercel's side: say so on the tile, and stop matching its webhooks. */
async function stopped(siteId: string, why: string): Promise<void> {
  const i = await integrationFor(siteId, 'vercel');
  await db.run('DELETE FROM vercel_links WHERE site_id = ?', siteId);
  if (i) await setIntegrationStatus(i.id, 'error', why);
  say(siteId);
}

// releases

/** A Vercel deployment's commit, from whichever git host made it (the keys Vercel's own `sha` filter reads). */
function commitOf(meta: unknown, gitSource?: unknown): { sha: string; message: string } {
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
  const g = (gitSource && typeof gitSource === 'object' ? gitSource : {}) as Record<string, unknown>;
  const pick = (...keys: unknown[]) => String(keys.find((k) => typeof k === 'string' && k) ?? '');
  return {
    sha: pick(
      m.githubCommitSha,
      m.gitlabCommitSha,
      m.bitbucketCommitSha,
      m.gitCommitSha,
      m.cursorOriginCommitSha,
      g.sha,
    ).slice(0, 64),
    message: pick(m.githubCommitMessage, m.gitlabCommitMessage, m.bitbucketCommitMessage, m.gitCommitMessage)
      .split('\n')[0]!
      .slice(0, 300),
  };
}

interface VercelDeployment {
  id: string;
  url: string;
  meta?: unknown;
  gitSource?: unknown;
  /** when it went live (ms) */
  at: number;
}

/** One production deployment, as a release of the site. Null when it was already recorded, or is a redeploy. */
async function noteRelease(siteId: string, d: VercelDeployment, now = Date.now()): Promise<Deploy | null> {
  const { sha, message } = commitOf(d.meta, d.gitSource);
  const url = d.url ? (/^https?:\/\//.test(d.url) ? d.url : `https://${d.url}`) : '';
  return recordDeployOnce(siteId, { source: 'vercel', sha, message, url, ref: `vercel:${d.id}` }, d.at, now);
}

// webhooks

type WebhookResult = { status: 200 | 400 | 403 | 503; saved: number; note: string };

interface Hook {
  type?: unknown;
  createdAt?: unknown;
  payload?: {
    target?: unknown;
    deployment?: { id?: unknown; url?: unknown; meta?: unknown };
    project?: { id?: unknown };
    projectId?: unknown;
    team?: { id?: unknown } | null;
    user?: { id?: unknown } | null;
    configuration?: { id?: unknown };
    plan?: unknown;
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * One delivery from Vercel. Nothing is read, let alone saved, before its signature is checked. A production
 * deployment that is live (deployment.succeeded with target production, or deployment.promoted) becomes a
 * release of each site linked to its project, when the delivery names the same team (or person) that
 * installed the link.
 */
export async function handleWebhook(
  raw: string,
  signature: string | undefined | null,
  now = Date.now(),
): Promise<WebhookResult> {
  const secret = config.vercel.clientSecret;
  if (!secret) return { status: 503, saved: 0, note: 'not switched on' };
  if (!signatureOk(raw, signature, secret)) return { status: 403, saved: 0, note: 'bad signature' };
  let hook: Hook;
  try {
    hook = JSON.parse(raw) as Hook;
  } catch {
    return { status: 400, saved: 0, note: 'not JSON' };
  }
  const type = str(hook.type);
  const p = hook.payload ?? {};
  if (type === 'integration-configuration.removed') {
    const id = str(p.configuration?.id);
    if (!id) return { status: 200, saved: 0, note: 'no configuration' };
    const rows = await db.all<{ site_id: string }>(
      'SELECT site_id FROM vercel_links WHERE install_hash = ?',
      sha256Hex(id),
    );
    for (const r of rows)
      await stopped(r.site_id, 'Vercel was disconnected on Vercel. Connect again to keep releases coming.');
    return { status: 200, saved: 0, note: `removed ${rows.length}` };
  }
  const projectId = str(p.project?.id) || str(p.projectId);
  if (type === 'project.removed') {
    const rows = projectId
      ? await db.all<{ site_id: string }>('SELECT site_id FROM vercel_links WHERE project_id = ?', projectId)
      : [];
    for (const r of rows)
      await stopped(r.site_id, 'This project was removed on Vercel. Connect again and pick the new one.');
    return { status: 200, saved: 0, note: `project removed ${rows.length}` };
  }
  const live = (type === 'deployment.succeeded' && str(p.target) === 'production') || type === 'deployment.promoted';
  const id = str(p.deployment?.id);
  if (!live || !id || !projectId) return { status: 200, saved: 0, note: `ignored ${type || 'unknown'}` };
  const owner = str(p.team?.id) || str(p.user?.id);
  const links = await db.all<{ site_id: string; owner_id: string }>(
    'SELECT site_id, owner_id FROM vercel_links WHERE project_id = ?',
    projectId,
  );
  const at = typeof hook.createdAt === 'number' && hook.createdAt > 0 ? hook.createdAt : now;
  let saved = 0;
  for (const l of links) {
    if (l.owner_id !== owner) {
      console.error('[vercel] a release for a project linked by another Vercel owner was not recorded', l.site_id);
      continue;
    }
    if (!getSite(l.site_id)) continue;
    if (await noteRelease(l.site_id, { id, url: str(p.deployment?.url), meta: p.deployment?.meta, at }, now)) saved++;
    // The team moved to Pro since its drain was refused: ask again now, not in a week.
    if (/^(pro|enterprise)$/i.test(str(p.plan))) {
      const d = (await integrationFor(l.site_id, 'vercel'))?.config.drain as DrainState | undefined;
      if (d?.state === 'pro' && now - d.at > 3_600_000) drainSoon(l.site_id);
    }
  }
  return { status: 200, saved, note: `${type} for ${links.length} site(s)` };
}

// the daily read: releases a webhook missed

interface ApiDeployment {
  uid?: unknown;
  id?: unknown;
  url?: unknown;
  created?: unknown;
  ready?: unknown;
  state?: unknown;
  readyState?: unknown;
  target?: unknown;
  meta?: unknown;
  gitSource?: unknown;
}

/**
 * Read the project's production deployments since the last read (30 days back the first time) and record any
 * release not seen yet. One call to Vercel per site per day, the newest 100 at most. Returns how many new
 * releases it found.
 */
export async function catchUp(site: Site, now = Date.now()): Promise<number> {
  const i = await integrationFor(site.id, 'vercel');
  const project = i?.config.property as string | null | undefined;
  if (!i || i.config.via !== 'vercel' || !project) return 0;
  const link = await linkOf(i);
  if (!link) return 0;
  const seen = Number(i.config.seenUntil ?? 0) || 0;
  const since = seen ? seen - OVERLAP_MS : now - FIRST_READ_DAYS * DAY;
  let r: { status: number; body: { deployments?: ApiDeployment[] } };
  try {
    r = await ask(link, '/v6/deployments', {
      projectId: project,
      target: 'production',
      state: 'READY',
      since: String(since),
      limit: '100',
    });
  } catch (e) {
    if (e instanceof VercelGone) {
      forgetToken(link.installation);
      await stopped(site.id, 'Vercel was disconnected on Vercel. Connect again to keep releases coming.');
      return 0;
    }
    throw e;
  }
  if (r.status === 404) {
    await stopped(site.id, "Vercel doesn't show this project any more. Connect again and pick it.");
    return 0;
  }
  if (r.status >= 300) throw new Error(`Vercel didn't list the releases (${r.status}).`);
  const list = (r.body.deployments ?? [])
    .map((d) => ({
      id: str(d.uid) || str(d.id),
      url: str(d.url),
      meta: d.meta,
      gitSource: d.gitSource,
      created: Number(d.created) || 0,
      at: Number(d.ready) || Number(d.created) || 0,
      ok: (str(d.readyState) || str(d.state)) === 'READY' && str(d.target) === 'production',
    }))
    .filter((d) => d.id && d.at && d.ok)
    .sort((a, b) => a.at - b.at);
  let found = 0;
  for (const d of list) if (await noteRelease(site.id, d, now)) found++;
  const seenUntil = Math.max(seen, since, ...list.map((d) => d.created));
  await saveIntegration(site.id, 'vercel', {
    config: { seenUntil, lastSyncAt: now, initialSyncDone: true, lastFound: found },
  });
  await setIntegrationStatus(i.id, 'ok');
  if (drainDue(i.config.drain as DrainState | undefined, now)) drainSoon(site.id);
  say(site.id);
  return found;
}

/** Sites whose daily read is due, oldest first, a bounded number per round. */
export async function dueSites(now = Date.now(), most = 3000): Promise<string[]> {
  const rows = await db.all<{ site_id: string; config: string }>(
    "SELECT i.site_id, i.config FROM integrations i JOIN vercel_links l ON l.site_id = i.site_id WHERE i.provider = 'vercel' AND i.status <> 'error'",
  );
  return rows
    .map((r) => {
      let last = 0;
      try {
        last = Number((JSON.parse(r.config) as { lastSyncAt?: unknown }).lastSyncAt) || 0;
      } catch (e) {
        console.error('[vercel] a connection with unreadable settings', r.site_id, (e as Error).message);
      }
      return { site: r.site_id, last };
    })
    .filter((x) => now - x.last > 20 * 3_600_000)
    .sort((a, b) => a.last - b.last)
    .slice(0, most)
    .map((x) => x.site);
}

let looping = false;

/** The daily read for every connected site, a few at a time (checked hourly). */
async function catchUpAll(now = Date.now()): Promise<number> {
  if (looping || !vercelOn()) return 0;
  looping = true;
  let n = 0;
  try {
    const sites = (await dueSites(now)).map((id) => getSite(id)).filter((s): s is Site => Boolean(s));
    await eachAtOnce(
      sites,
      4,
      async (site) => {
        await catchUp(site);
        n++;
      },
      'vercel read',
    );
  } finally {
    looping = false;
  }
  return n;
}

export function startVercelLoop(): () => void {
  const run = () => void catchUpAll().catch((e) => console.error('[vercel] loop', (e as Error).message));
  const t = setInterval(() => busy() || run(), 3_600_000);
  const first = setTimeout(run, 60_000);
  return () => {
    clearInterval(t);
    clearTimeout(first);
  };
}
