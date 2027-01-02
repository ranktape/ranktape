import type { Site } from '../db/app';
import { serverKey, setServerKey } from '../ops/keys';
import { deleteIntegration, integrationFor, type Integration } from '../revenue/integrations';
import { catchUp, chooseProject, disconnectVercel, vercelOn } from '../vercel/vercel';
import { GITHUB_APP, chooseGithub, disconnectGithub, saveGithubSignIn } from './github';
import { POSTHOG_APP, cutPosthog, unlinkPosthog } from './posthog';
import { choosePosthog, posthogAsks, savePosthogSignIn } from './posthog-signin';
import { giveBack, type App, type Grant } from './signin';
import { SUPABASE_APP, chooseSupabase, readSupabase, saveSupabaseSignIn } from './supabase';

/**
 * The platforms we connect ourselves, each through its own sign-in page: what a tile on Grow > Connect can do
 * with one.
 */
export interface Own {
  /** set for the ones that share one way in (connect/signin.ts); Vercel has its own (vercel/routes.ts) */
  app?: App;
  on: () => boolean;
  /**
   * back from signing in. False: there is one more page to press on that company's side (GitHub's list of
   * repositories)
   */
  finish?: (site: Site, grant: Grant, by: string) => Promise<boolean>;
  /** what the owner has to pick next; null when nothing */
  asks: (i: Integration) => { pick: 'one' | 'some'; choices: Array<{ id: string; name: string; on?: boolean }> } | null;
  choose: (site: Site, picked: string[]) => Promise<void>;
  read: (site: Site) => Promise<unknown>;
  remove: (site: Site) => Promise<unknown>;
}

const oneOf = (i: Integration): ReturnType<Own['asks']> =>
  i.config.property
    ? null
    : { pick: 'one', choices: (i.config.choices as Array<{ id: string; name: string }> | undefined) ?? [] };

export const OWN: Record<string, Own> = {
  vercel: {
    on: vercelOn,
    asks: oneOf,
    choose: async (site, [project = '']) => chooseProject(site, project),
    read: (site) => catchUp(site),
    // Releases it brought stay: they are the site's history, and other reports rest on them.
    remove: (site) => disconnectVercel(site.id),
  },
  posthog: {
    app: POSTHOG_APP,
    on: () => POSTHOG_APP.client() !== null,
    finish: async (site, grant, by) => (await savePosthogSignIn(site, grant, by), true),
    asks: posthogAsks,
    choose: choosePosthog,
    // PostHog sends each event as it happens: there is nothing to go and read.
    read: async () => undefined,
    remove: (site) => unlinkPosthog(site),
  },
  supabase: {
    app: SUPABASE_APP,
    on: () => SUPABASE_APP.client() !== null,
    finish: async (site, grant, by) => (await saveSupabaseSignIn(site, grant, by), true),
    asks: oneOf,
    choose: async (site, [project = '']) => chooseSupabase(site, project),
    read: (site) => readSupabase(site),
    remove: async (site) => {
      await giveBack(SUPABASE_APP, site.id);
      const i = await integrationFor(site.id, 'supabase');
      if (i) await deleteIntegration(site.id, i.id);
    },
  },
  github: {
    app: GITHUB_APP,
    on: () => GITHUB_APP.client() !== null,
    finish: saveGithubSignIn,
    asks: oneOf,
    choose: async (site, [repo = '']) => chooseGithub(site, repo),
    // GitHub tells us about each release as it happens.
    read: async () => undefined,
    remove: (site) => disconnectGithub(site.id),
  },
};

/**
 * Which of these a real sign-in has worked with on this server. Until then only the person who runs the
 * server sees the button: tests against a stand-in prove our half, and only the company itself can prove its
 * half.
 */
const proved = (): string[] => (serverKey('proved') ?? 'vercel').split(',').filter(Boolean);
export const isProved = (id: string): boolean => id === 'vercel' || proved().includes(id);

/** The person who runs this server finished a real sign-in and it works: everybody gets the button. */
export async function markProved(id: string): Promise<void> {
  if (!isProved(id)) await setServerKey('proved', [...proved(), id].join(','));
}

/**
 * A deleted site gives its sign-ins back, and our webhook in the owner's PostHog goes. Its rows here go with
 * the site.
 */
export async function removeOwn(siteId: string): Promise<void> {
  await Promise.all([
    cutPosthog(siteId).catch((e) => console.error('[connect] posthog of a deleted site', siteId, (e as Error).message)),
    giveBack(SUPABASE_APP, siteId).catch((e) =>
      console.error('[connect] supabase of a deleted site', siteId, (e as Error).message),
    ),
  ]);
}
