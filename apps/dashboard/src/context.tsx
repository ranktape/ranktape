import { createContext, useContext } from 'react';
import type { Me, Role, Site } from './api';
import type { Route } from './router';

export type Team = NonNullable<Me['teams']>[number];

export interface AppContext {
  me: Me | null;
  site: Site;
  sites: Site[];
  role: Role;
  team: Team | null;
  canEdit: boolean;
  isAdmin: boolean;
  isOwner: boolean;
  isDemo: boolean;
  isShare: boolean;
  basic: boolean;
  pro: boolean;
  setPro: (on: boolean) => void;
  route: Route;
  qs: string;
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
