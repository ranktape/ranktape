import type { GrowPlace } from './pages/grow/nav';
import type { Route, View } from './router';

/**
 * The screens in Simple's menu. Another one shows itself while somebody is on it, so they always see where
 * they are.
 */
const IN_SIMPLE: ReadonlySet<View> = new Set<View>([
  'sites',
  'overview',
  'live',
  'visitors',
  'grow',
  'settings',
  'alerts',
]);
/** And Grow's places there, in the order somebody new needs them. */
export const GROW_IN_SIMPLE: ReadonlyArray<GrowPlace['id']> = ['setup', 'week', 'look', 'connect', 'agent', 'launch'];

export const inSimple = (v: View, here: View, basic = false): boolean => IN_SIMPLE.has(v) || v === here;

/** The dashboard is narrowed to something: then the way to widen it again is on the screen, in Simple too. */
export const narrowed = (route: Route): boolean => Object.keys(route.filters).length > 0;
