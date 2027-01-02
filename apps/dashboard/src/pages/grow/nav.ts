import type { View } from '../../router';
import type { GrowTab } from './types';

/**
 * Grow's places, in bunches an owner already has words for. The row at the top of every Grow screen shows the
 * bunches and unfolds the one you're in. On phones it's one list, under the same names.
 */
export interface GrowPlace {
  id: GrowTab | 'audit' | 'seo';
  label: string;
  /** what is there, in a few plain words */
  line: string;
  view: View;
  /** an icon name, or a brand shown in its own colours */
  icon: string;
  brand?: 'Google' | 'ChatGPT';
}

interface GrowBunch {
  /** a bunch with a name opens and closes; without one, its places are always there */
  title?: string;
  icon?: string;
  places: GrowPlace[];
}

/**
 * Three parts, in the order a new owner goes through them, after one page that shows where each stands:
 *   Set up    make the website right for Google and AI, and look once at the name and the idea
 *   Research  what people search, what they are shown, rivals and AI answers
 *   Track     what's happening, what to fix, what changed
 */
export const GROW_BUNCHES: GrowBunch[] = [
  {
    places: [
      { id: 'setup', label: 'Start here', line: 'Where you stand, and what to do next', view: 'grow', icon: 'check' },
      { id: 'week', label: 'This week', line: 'Eight questions, one job', view: 'grow', icon: 'calendar' },
    ],
  },
  {
    title: 'Set up',
    icon: 'settings',
    places: [
      { id: 'connect', label: 'Connect', line: 'Google, Shopify and more', view: 'grow', icon: 'grid' },
      { id: 'google', label: 'Pages', line: 'Which pages Google knows', view: 'grow', icon: 'globe' },
      { id: 'ai', label: 'AI doors', line: 'Which AIs your site lets in', view: 'grow', icon: 'key' },
      { id: 'checkout', label: 'AI checkout', line: 'Can an AI buy from you?', view: 'grow', icon: 'card' },
      { id: 'audit', label: 'Site check', line: 'What is broken on your pages', view: 'audit', icon: 'audit' },
      { id: 'name', label: 'Your name', line: 'What comes up for your name', view: 'grow', icon: 'user' },
      { id: 'idea', label: 'Idea check', line: 'Is it the idea, or getting found?', view: 'grow', icon: 'note' },
    ],
  },
  {
    title: 'Research',
    icon: 'search',
    places: [
      { id: 'look', label: 'See it live', line: 'Google and ChatGPT, as people see them', view: 'grow', icon: 'eye' },
      { id: 'spots', label: 'Open spots', line: 'What people type, and few have made', view: 'grow', icon: 'grid' },
      { id: 'rivals', label: 'Rivals', line: 'Who you are up against', view: 'grow', icon: 'team' },
      { id: 'rewind', label: 'Rewind', line: 'What they had at your age', view: 'grow', icon: 'rewind' },
      {
        id: 'answers',
        label: 'AI answers',
        line: 'What AI says when people ask',
        view: 'grow',
        icon: 'ai',
        brand: 'ChatGPT',
      },
      { id: 'keywords', label: 'Keywords', line: 'Words people really type', view: 'grow', icon: 'bolt' },
      { id: 'searches', label: 'Searches', line: 'Where Google shows you', view: 'grow', icon: 'search' },
      { id: 'links', label: 'Links', line: 'Places that should mention you', view: 'grow', icon: 'links' },
      {
        id: 'seo',
        label: 'Google',
        line: 'Clicks from Google Search Console',
        view: 'seo',
        icon: 'seo',
        brand: 'Google',
      },
    ],
  },
  {
    title: 'Track',
    icon: 'lineChart',
    places: [
      { id: 'traffic', label: 'Traffic', line: 'What search brings you', view: 'grow', icon: 'grow' },
      { id: 'domain', label: 'Domain', line: 'How strong you are, and what next', view: 'grow', icon: 'globe' },
      { id: 'rankings', label: 'Rankings', line: 'Your place for each search', view: 'grow', icon: 'barChart' },
      { id: 'fixes', label: 'Fixes', line: 'What to change first', view: 'grow', icon: 'bolt' },
      { id: 'compare', label: 'Before / after', line: 'Did the change work?', view: 'grow', icon: 'history' },
      { id: 'report', label: 'Client report', line: 'A month to send your client', view: 'grow', icon: 'note' },
      { id: 'campaigns', label: 'Campaigns', line: 'A goal, a few doors, one result', view: 'grow', icon: 'goals' },
      { id: 'agent', label: 'Your AI', line: 'Your AI at work, live', view: 'grow', icon: 'code' },
      { id: 'launch', label: 'Launch', line: 'Tell the web you exist', view: 'grow', icon: 'play' },
    ],
  },
];

export const GROW_TABS: GrowTab[] = [
  'setup',
  'week',
  'look',
  'spots',
  'traffic',
  'rankings',
  'connect',
  'searches',
  'keywords',
  'links',
  'answers',
  'checkout',
  'fixes',
  'google',
  'ai',
  'name',
  'rivals',
  'rewind',
  'domain',
  'compare',
  'agent',
  'launch',
  'idea',
  'campaigns',
  'report',
];

/** Places that are one part of the Traffic page. */
export const TRAFFIC_PARTS: Partial<Record<GrowTab, 'week' | 'keywords' | 'searches' | 'outside' | 'ai'>> = {
  traffic: 'week',
  keywords: 'keywords',
  searches: 'searches',
  links: 'outside',
  answers: 'ai',
};

/** Old addresses said ?tab=traffic&part=keywords. They still go to the right place. */
const OLD_PARTS: Record<string, GrowTab> = {
  keywords: 'keywords',
  searches: 'searches',
  outside: 'links',
  ai: 'answers',
};

/** Which place is open, from the view and the page's ?tab=. */
export function growPlace(
  view: View,
  tab: string | undefined,
  run?: string,
  test?: string,
  part?: string,
): GrowPlace['id'] {
  if (view === 'audit' || view === 'seo') return view;
  if (tab === 'traffic' && part && OLD_PARTS[part]) return OLD_PARTS[part]!;
  if (tab && (GROW_TABS as string[]).includes(tab)) return tab as GrowTab;
  return run ? 'agent' : test ? 'compare' : 'setup';
}
