import { findGuides, GUIDES, plainStep, type Guide } from '@ranktape/shared/src/guides';
import { config } from '../config';
import type { Role } from '../auth/accounts';
import { ROLE_RANK } from '../auth/accounts';
import { shotsOf } from './pictures';

/**
 * "Your picture (top right) → Site settings → Connections → Payments", as the owner goes it from the
 * dashboard.
 */
export function wayWords(g: Guide): string {
  return g.way
    .map((w) =>
      w === 'You and your settings'
        ? 'Your picture (top right)'
        : w === 'All your websites'
          ? 'The RankTape mark (top left)'
          : w,
    )
    .join(' → ');
}

/** The screen itself, on the owner's own website, with the ring on the button to press. */
export function openLink(g: Guide, site?: string): string {
  const q = new URLSearchParams(g.open);
  const all = new URLSearchParams([...(site ? [['site', site]] : []), ...q, ['guide', g.id]]);
  return `${config.appUrl}/?${all}`;
}
const pageLink = (g: Guide): string => `${config.appUrl}/how/${g.id}`;

/** The words that stand on the screen, in quotes, for a chat or a terminal that shows no bold. */
const quoted = (s: string): string => plainStep(s.replace(/\*\*(.+?)\*\*/g, '“$1”'));

interface HowAnswer {
  guide: string;
  how_to: string;
  you_get: string;
  where: string;
  steps: Array<{ step: number; do: string; picture: boolean }>;
  it_worked_when: string;
  /** opens the right screen, and rings the button to press */
  show_on_my_screen: string;
  /** the same steps with a picture each, for any browser */
  pictures: string;
  who_may?: string;
  note?: string;
  also?: Array<{ guide: string; how_to: string }>;
}

export function answerFor(g: Guide, o: { site?: string; role?: Role; also?: Guide[]; note?: string } = {}): HowAnswer {
  const needs = g.who && o.role && ROLE_RANK[o.role] < ROLE_RANK[g.who];
  const shots = shotsOf(g.id);
  return {
    guide: g.id,
    how_to: g.title,
    you_get: g.gives,
    where: wayWords(g),
    steps: g.steps.map((s, i) => ({ step: i + 1, do: quoted(s.do), picture: Boolean(shots[i]) })),
    it_worked_when: g.then,
    show_on_my_screen: openLink(g, o.site),
    pictures: pageLink(g),
    ...(needs
      ? {
          who_may: `Only an ${g.who === 'owner' ? 'owner' : 'admin or owner'} of this workspace can do it. This person looks on as ${o.role}.`,
        }
      : {}),
    ...(o.note ? { note: o.note } : {}),
    ...(o.also?.length ? { also: o.also.map((x) => ({ guide: x.id, how_to: x.title })) } : {}),
  };
}

/** What can be shown, for a question nothing fits. */
export function everyGuide(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const g of GUIDES) (out[g.area] ??= []).push(`${g.id}: ${g.title}`);
  return out;
}

export function pick(question?: string, id?: string): Guide[] {
  const byId = id && GUIDES.find((g) => g.id === id);
  return byId ? [byId] : question ? findGuides(question) : [];
}
