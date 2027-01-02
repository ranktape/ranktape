import { createContext, useContext } from 'react';
import type { Me, Role, Site } from './api';
import type { Route } from './router';

export type Team = NonNullable<Me['teams']>[number];

export interface AppContext {
  /** null on public share links */
  me: Me | null;
  site: Site;
  sites: Site[];
  role: Role;
  team: Team | null;
  /** can create links, goals, notes… (member or above, not the read-only demo or a share link) */
  canEdit: boolean;
  /** can change settings, connections and alerts (admin or above) */
  isAdmin: boolean;
  isOwner: boolean;
  isDemo: boolean;
  isShare: boolean;
  basic: boolean;
  /** every screen and card; without it, the simple view everybody starts with (simple.ts) */
  pro: boolean;
  setPro: (on: boolean) => void;
  route: Route;
  /** stats query string for the current period + filters */
  qs: string;
  /** /api/sites/:id */
  base: string;
  reloadSites: () => void;
  reloadMe: () => void;
}

export const AppCtx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const c = useContext(AppCtx);
  if (!c) throw new Error('useApp outside the app');
  return c;
}

export const DEMO_EMAIL = 'demo@ranktape.local';
