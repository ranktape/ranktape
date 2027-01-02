import type { View } from '../router';

/** Each screen's picture: in the menus (App.tsx) and in the search bar (Find.tsx). */
export const VIEW_ICONS: Partial<Record<View, string>> = {
  ai: 'ai',
  crawls: 'eye',
  sources: 'globe',
  links: 'links',
  revenue: 'revenue',
  funnels: 'funnels',
  goals: 'goals',
  visitors: 'visitors',
  onboarded: 'user',
  journeys: 'journeys',
  behaviour: 'behaviour',
  retention: 'retention',
};
