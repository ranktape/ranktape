import { config } from '../config';
import { db, getSite, type Site } from '../db/app';
import { recordDeployOnce } from '../grow/deploys';
import { hmac, safeEqual } from '../lib/crypto';
import { publish } from '../live/live';
import { serverKey, setServerKey } from '../ops/keys';
import { integrationFor, saveIntegration, setIntegrationStatus } from '../revenue/integrations';
import { giveBackGrant, hostOf, signinNet, type App, type Grant } from './signin';

/**
 * GitHub in one press: every release that goes live, with its commit, from any host that tells GitHub about
 * it (Vercel, Cloudflare Pages, Render, Railway, GitHub's own Actions). So "what changed that day?" has an
 * answer without a line of code on the site.
 *
 * Our app there may see one thing: deployments. It can't open a file, an issue or a commit's contents, and it
 * can't write anything. After the owner picks the repository we hand their sign-in straight back and keep no
 * key at all: GitHub tells us about releases by itself, each message signed (X-Hub-Signature-256).
 */
export const GITHUB_APP: App = {
  id: 'github',
  name: 'GitHub',
  authorize: 'https://github.com/login/oauth/authorize',
  token: 'https://github.com/login/oauth/access_token',
  // Fixed on the app itself.
  scopes: [],
  says: 'form',
  client: () => {
    const id = serverKey('github_id');
    const secret = serverKey('github_secret');
    return id && secret && serverKey('github_slug') && serverKey('github_hook') ? { id, secret } : null;
  },
  giveBack: (g, client) => ({
    url: `https://api.github.com/applications/${encodeURIComponent(client.id)}/token`,
    init: {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`,
      },
      body: JSON.stringify({ access_token: g.access }),
    },
  }),
};

const say = (siteId: string) => publish(siteId, 'grow', { type: 'connect', id: 'github' });

/**
 * GitHub's page where the owner says which repositories our app may hear from. It sends them back with our
 * state.
 */
export const installPage = (state: string): string =>
  `https://github.com/apps/${encodeURIComponent(serverKey('github_slug') ?? '')}/installations/new?state=${encodeURIComponent(state)}`;

async function ask<T>(access: string, path: string): Promise<T> {
  const res = await signinNet.fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${access}`,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return (await res.json()) as T;
}

interface Repo {
  /** `installation:repository`, GitHub's own two numbers: what a signed message names */
  id: string;
  name: string;
  host: string;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Every repository this person let our app hear from. Null: they haven't put the app anywhere yet. */
async function reposOf(access: string): Promise<Repo[] | null> {
  const { installations = [] } = await ask<{ installations?: Array<{ id?: unknown }> }>(
    access,
    '/user/installations?per_page=30',
  );
  const ids = installations.map((i) => i.id).filter(isNumber);
  if (!ids.length) return null;
  const lists = await Promise.all(
    ids.map(async (id) => {
      const { repositories = [] } = await ask<{
        repositories?: Array<{ id?: unknown; full_name?: unknown; homepage?: unknown; pushed_at?: unknown }>;
      }>(access, `/user/installations/${id}/repositories?per_page=100`);
      return repositories.flatMap((r) =>
        isNumber(r.id)
          ? [
              {
                id: `${id}:${r.id}`,
                name: String(r.full_name ?? '').slice(0, 140),
                host: hostOf(r.homepage),
                at: String(r.pushed_at ?? ''),
              },
            ]
          : [],
      );
    }),
  );
  // The one worked on last first: it is most likely the one they came for.
  return lists
    .flat()
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ id, name, host }) => ({ id, name, host }));
}

async function link(siteId: string, repo: string, now = Date.now()): Promise<void> {
  const [installation, repository] = repo.split(':') as [string, string];
  await db.run(
    'INSERT INTO github_links (site_id, installation, repository, at) VALUES (?, ?, ?, ?) ON CONFLICT (site_id) DO UPDATE SET installation = excluded.installation, repository = excluded.repository, at = excluded.at',
    siteId,
    installation,
    repository,
    now,
  );
}

/**
 * Back from GitHub signed in. False: our app isn't on any of their repositories yet, so they pick that on
 * GitHub next.
 */
export async function saveGithubSignIn(site: Site, grant: Grant, by: string): Promise<boolean> {
  try {
    const repos = await reposOf(grant.access);
    if (!repos) return false;
    const want = hostOf(site.domain);
    const fits = repos.filter((r) => r.host && (r.host === want || r.host.endsWith(`.${want}`)));
    const one = fits.length === 1 ? fits[0]! : repos.length === 1 ? repos[0]! : null;
    const before = await integrationFor(site.id, 'github');
    const kept = repos.find((r) => r.id === before?.config.property) ?? one;
    const i = await saveIntegration(site.id, 'github', {
      config: {
        via: 'signin',
        property: kept?.id ?? null,
        propertyName: kept?.name ?? null,
        choices: repos.slice(0, 100).map(({ id, name }) => ({ id, name })),
        connectedBy: by,
        initialSyncDone: Boolean(kept),
        lastSyncAt: Date.now(),
      },
    });
    if (kept) await link(site.id, kept.id);
    else await db.run('DELETE FROM github_links WHERE site_id = ?', site.id);
    await setIntegrationStatus(i.id, 'ok');
    say(site.id);
    return true;
  } finally {
    // Everything we needed to ask has been asked.
    await giveBackGrant(GITHUB_APP, grant);
  }
}

export async function chooseGithub(site: Site, repo: string): Promise<void> {
  const i = await integrationFor(site.id, 'github');
  const one = ((i?.config.choices as Array<{ id: string; name: string }> | undefined) ?? []).find((c) => c.id === repo);
  if (!i || !one) throw new Error('Pick one from the list.');
  await link(site.id, one.id);
  await saveIntegration(site.id, 'github', {
    config: { property: one.id, propertyName: one.name, initialSyncDone: true, lastSyncAt: Date.now() },
  });
  say(site.id);
}

export async function disconnectGithub(siteId: string): Promise<void> {
  await db.run('DELETE FROM github_links WHERE site_id = ?', siteId);
  await db.run("DELETE FROM integrations WHERE site_id = ? AND provider = 'github'", siteId);
  say(siteId);
}

async function stopped(siteId: string, why: string): Promise<void> {
  await db.run('DELETE FROM github_links WHERE site_id = ?', siteId);
  const i = await integrationFor(siteId, 'github');
  if (i) await setIntegrationStatus(i.id, 'error', why);
  say(siteId);
}

export const signedByGithub = (raw: string, header: string | undefined | null, secret: string): boolean =>
  Boolean(secret && header) && safeEqual(header!, `sha256=${hmac(secret, raw)}`);

interface Hook {
  action?: unknown;
  installation?: { id?: unknown };
  repository?: { id?: unknown };
  repositories_removed?: Array<{ id?: unknown }>;
  deployment?: {
    id?: unknown;
    sha?: unknown;
    environment?: unknown;
    production_environment?: unknown;
    description?: unknown;
  };
  deployment_status?: { state?: unknown; environment_url?: unknown; created_at?: unknown };
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Whether a release is what visitors see: GitHub's own mark, or the name every host gives its live place. */
const isLive = (d: NonNullable<Hook['deployment']>): boolean =>
  d.production_environment === true || /^(production|prod|live|main|github-pages)\b/i.test(text(d.environment, 100));

/** One signed message from GitHub. */
export async function takeGithub(
  raw: string,
  event: string | undefined | null,
  signature: string | undefined | null,
  now = Date.now(),
): Promise<{ status: 200 | 400 | 403 | 503; saved: number; note: string }> {
  const secret = serverKey('github_hook');
  if (!secret) return { status: 503, saved: 0, note: 'not switched on' };
  if (!signedByGithub(raw, signature, secret)) return { status: 403, saved: 0, note: 'bad signature' };
  let h: Hook;
  try {
    h = JSON.parse(raw) as Hook;
  } catch {
    return { status: 400, saved: 0, note: 'not JSON' };
  }
  const installation = isNumber(h.installation?.id) ? String(h.installation.id) : '';
  if (!installation) return { status: 200, saved: 0, note: 'no installation' };
  if (event === 'installation' && (h.action === 'deleted' || h.action === 'suspend')) {
    const rows = await db.all<{ site_id: string }>(
      'SELECT site_id FROM github_links WHERE installation = ?',
      installation,
    );
    for (const r of rows)
      await stopped(r.site_id, 'RankTape was removed on GitHub. Connect again to keep releases coming.');
    return { status: 200, saved: 0, note: `removed ${rows.length}` };
  }
  if (event === 'installation_repositories' && h.action === 'removed') {
    let n = 0;
    for (const r of (h.repositories_removed ?? []).filter((x) => isNumber(x.id))) {
      const rows = await db.all<{ site_id: string }>(
        'SELECT site_id FROM github_links WHERE installation = ? AND repository = ?',
        installation,
        String(r.id),
      );
      for (const s of rows)
        await stopped(s.site_id, 'This repository was taken away from RankTape on GitHub. Connect again and allow it.');
      n += rows.length;
    }
    return { status: 200, saved: 0, note: `repositories removed ${n}` };
  }
  const d = h.deployment;
  if (
    event !== 'deployment_status' ||
    h.deployment_status?.state !== 'success' ||
    !d ||
    !isNumber(d.id) ||
    !isNumber(h.repository?.id) ||
    !isLive(d)
  )
    return { status: 200, saved: 0, note: `ignored ${event ?? 'unknown'}` };
  const links = await db.all<{ site_id: string }>(
    'SELECT site_id FROM github_links WHERE installation = ? AND repository = ?',
    installation,
    String(h.repository.id),
  );
  const said = Date.parse(text(h.deployment_status.created_at, 40));
  let saved = 0;
  for (const l of links) {
    if (!getSite(l.site_id)) continue;
    const row = await recordDeployOnce(
      l.site_id,
      {
        source: 'github',
        sha: text(d.sha, 64),
        message: text(d.description, 300),
        url: text(h.deployment_status.environment_url, 500),
        ref: `github:${d.id}`,
      },
      Number.isFinite(said) ? said : now,
      now,
    );
    if (row) saved++;
    const i = await integrationFor(l.site_id, 'github');
    if (i) await saveIntegration(l.site_id, 'github', { config: { lastSyncAt: now } });
    say(l.site_id);
  }
  return { status: 200, saved, note: `release for ${links.length} site(s)` };
}

/** An account's name on GitHub: letters and numbers with single dashes between them, 39 at most. */
const ACCOUNT = /^(?=.{1,39}$)[a-z\d]+(?:-[a-z\d]+)*$/i;

/**
 * GitHub's page that makes the app: in your own account, or in an organisation of yours when you name one.
 * Null: that can't be an account's name.
 */
export const makePage = (company: string, state: string): string | null =>
  !company || ACCOUNT.test(company)
    ? `https://github.com/${company && `organizations/${company}/`}settings/apps/new?state=${encodeURIComponent(state)}`
    : null;

/**
 * What our app is, as GitHub reads it. The owner of this server sees every line of it on GitHub before saying
 * yes.
 */
export const githubManifest = () => ({
  // A name stands once on all of GitHub, and has room for 34 letters.
  name: `RankTape ${new URL(config.appUrl).hostname}`.slice(0, 34),
  url: config.appUrl,
  description: 'Puts every release on your traffic chart. Sees deployments only: never your code.',
  hook_attributes: { url: `${config.appUrl}/api/github/webhook`, active: true },
  redirect_url: `${config.appUrl}/api/auth/apps/github/made`,
  callback_urls: [`${config.appUrl}/api/auth/apps/github/back`],
  request_oauth_on_install: true,
  public: true,
  default_permissions: { deployments: 'read', metadata: 'read' },
  default_events: ['deployment_status'],
});

/**
 * GitHub made the app: keep what signing in and checking its messages need. Its private key is not kept:
 * nothing uses it.
 */
export async function keepGithubApp(code: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(code)) throw new Error('GitHub sent back no code.');
  const res = await signinNet.fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
    method: 'POST',
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const a = (await res.json()) as Record<string, unknown>;
  const keep = {
    github_slug: a.slug,
    github_id: a.client_id,
    github_secret: a.client_secret,
    github_hook: a.webhook_secret,
  } as const;
  for (const [name, v] of Object.entries(keep))
    if (typeof v !== 'string' || !v) throw new Error(`GitHub's answer had no ${name.replace('github_', '')}.`);
  for (const [name, v] of Object.entries(keep)) await setServerKey(name as keyof typeof keep, v as string);
}
