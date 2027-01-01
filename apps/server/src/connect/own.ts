import type { Site } from '../db/app';
import { serverKey, setServerKey } from '../ops/keys';
import { deleteIntegration, integrationFor, type Integration } from '../revenue/integrations';
import { catchUp, chooseProject, disconnectVercel, vercelOn } from '../vercel/vercel';
import { GITHUB_APP, chooseGithub, disconnectGithub, saveGithubSignIn } from './github';
import { POSTHOG_APP, cutPosthog, unlinkPosthog } from './posthog';
import { choosePosthog, posthogAsks, savePosthogSignIn } from './posthog-signin';
import { giveBack, type App, type Grant } from './signin';
import { SUPABASE_APP, chooseSupabase, readSupabase, saveSupabaseSignIn } from './supabase';

export interface Own {
  app?: App;
  on: () => boolean;
  finish?: (site: Site, grant: Grant, by: string) => Promise<boolean>;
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
    remove: (site) => disconnectVercel(site.id),
  },
  posthog: {
    app: POSTHOG_APP,
    on: () => POSTHOG_APP.client() !== null,
    finish: async (site, grant, by) => (await savePosthogSignIn(site, grant, by), true),
    asks: posthogAsks,
    choose: choosePosthog,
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
    read: async () => undefined,
    remove: (site) => disconnectGithub(site.id),
  },
};

const proved = (): string[] => (serverKey('proved') ?? 'vercel').split(',').filter(Boolean);
export const isProved = (id: string): boolean => id === 'vercel' || proved().includes(id);

export async function markProved(id: string): Promise<void> {
  if (!isProved(id)) await setServerKey('proved', [...proved(), id].join(','));
}

export async function removeOwn(siteId: string): Promise<void> {
  await Promise.all([
    cutPosthog(siteId).catch((e) => console.error('[connect] posthog of a deleted site', siteId, (e as Error).message)),
    giveBack(SUPABASE_APP, siteId).catch((e) =>
      console.error('[connect] supabase of a deleted site', siteId, (e as Error).message),
    ),
  ]);
}
