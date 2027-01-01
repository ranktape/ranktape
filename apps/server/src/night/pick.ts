import { fillLine } from '@ranktape/shared';
import { shieldCheck } from '@ranktape/engine';
import type { Recommend } from '@ranktape/engine/traffic';
import type { PageFound } from './find';

export type Kind = Recommend['kind'] | 'plan';

export interface Candidate {
  id: string;
  kind: Kind;
  title: string;
  why: string;
  how: string;
  who: 'you' | 'ai' | 'both';
  nth: number;
  host?: string;
  href?: string;
  rivals?: string[];
  draft?: string;
  effort?: string;
  sign?: string;
  ai?: boolean;
  act?: string;
}

export interface Past {
  day: string;
  id: string;
  kind: Kind;
  answer: 'done' | 'ai' | 'no' | null;
}

const BROKEN = new Set(['plan:fall', 'plan:noindex']);
const WORTH: Record<Kind, number> = {
  mention: 0.95,
  plan: 0.85,
  list: 0.8,
  map: 0.75,
  place: 0.55,
  thread: 0.5,
  'ask-google': 0.5,
};
const NIGHT = 86_400_000;
export const REST_NIGHTS = 14;

const site = (k: Kind) => (k === 'plan' || k === 'ask-google' ? 'site' : 'world');

export function liking(kind: Kind, past: Past[]): number {
  const same = past.filter((p) => site(p.kind) === site(kind) && p.answer);
  const yes = same.filter((p) => p.answer !== 'no').length;
  return ((yes + 1) / (same.length + 2)) * 2;
}

export function order(all: Candidate[], past: Past[], day: string): Candidate[] {
  const ago = (d: string) => Math.round((Date.parse(day) - Date.parse(d)) / NIGHT);
  const rested = (c: Candidate) => !past.some((p) => p.id === c.id && (p.answer !== null || ago(p.day) < REST_NIGHTS));
  const last = past.at(0);
  const score = (c: Candidate) => {
    if (BROKEN.has(c.id)) return 10;
    const extra = (c.ai ? 0.1 : 0) + 0.05 * Math.min((c.rivals?.length ?? 1) - 1, 3);
    const again = last && site(last.kind) === site(c.kind) ? 0.85 : 1;
    return (WORTH[c.kind] + extra - 0.04 * Math.min(c.nth, 12)) * liking(c.kind, past) * again;
  };
  return all
    .filter(rested)
    .map((c) => ({ c, s: score(c) }))
    .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
    .map((x) => x.c);
}

export interface Check {
  id: 'open' | 'names' | 'not-you' | 'free' | 'rules';
  ok: boolean;
  says: string;
}

export function guard(c: Candidate, page: PageFound | null | undefined): Check[] {
  const checks: Check[] = [];
  if (page === null) checks.push({ id: 'open', ok: false, says: "The page didn't open last night." });
  if (page) {
    checks.push({ id: 'open', ok: true, says: 'Read last night.' });
    checks.push(
      c.kind === 'mention'
        ? { id: 'names', ok: page.namesYou, says: page.namesYou ? 'It names you.' : "It doesn't name you any more." }
        : {
            id: 'names',
            ok: page.rivals.length > 0,
            says: page.rivals.length ? `It names ${list(page.rivals)}.` : 'It names no rival any more.',
          },
    );
    checks.push({
      id: 'not-you',
      ok: !page.linksYou,
      says: page.linksYou ? 'It links to you already.' : 'No link to you yet.',
    });
    checks.push({
      id: 'free',
      ok: !page.paid,
      says: page.paid
        ? 'It asks money for being on it. Bought links get sites punished by Google.'
        : "It doesn't sell its places.",
    });
  }
  const refused = shieldCheck([c.title, c.draft ?? ''].join('\n'));
  if (c.kind !== 'plan' && c.kind !== 'ask-google')
    checks.push({
      id: 'rules',
      ok: refused.length === 0,
      says: refused.length
        ? `The Shield refuses it: ${refused.map((r) => r.name).join(', ')}.`
        : "It keeps to Google's rules.",
    });
  return checks;
}

export const list = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export function plainTitle(title: string): string {
  const first = title
    .split(/\s+[|·•–—]\s+|\s+-\s+(?=[^-]+$)/)[0]!
    .replace(/^[^\p{L}\p{N}"'(]+/u, '')
    .trim();
  return first.length >= 8 ? first : title.trim();
}

export function message(
  draft: string | undefined,
  page: PageFound | null | undefined,
  unique: string | undefined,
): string | undefined {
  if (!draft) return undefined;
  let text = draft;
  if (page)
    text = text.replace(
      /^Hi, I (read "[^"]*"|saw that you write about [^.]*)\./,
      () => `Hi, I read "${plainTitle(page.title).replace(/"/g, "'")}".`,
    );
  return fillLine(text, unique);
}
