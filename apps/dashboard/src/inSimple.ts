import type { GrowPlace } from './pages/grow/nav';
import type { Route, View } from './router';

const IN_SIMPLE: ReadonlySet<View> = new Set<View>([
  'sites',
  'overview',
  'live',
  'visitors',
  'grow',
  'settings',
  'alerts',
]);
export const GROW_IN_SIMPLE: ReadonlyArray<GrowPlace['id']> = ['setup', 'week', 'look', 'connect', 'agent', 'launch'];

export const inSimple = (v: View, here: View, basic = false): boolean => IN_SIMPLE.has(v) || v === here;

export const narrowed = (route: Route): boolean => Object.keys(route.filters).length > 0;
