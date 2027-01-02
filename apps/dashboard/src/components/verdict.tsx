import { didWords } from '@ranktape/shared/src/did';
import { duration, plural } from '../format';
import { Icon } from './icons';
import { LiveDot } from './ui';

export type Verdict =
  | 'bought'
  | 'acted'
  | 'stuck'
  | 'unsure'
  | 'close'
  | 'explored'
  | 'read'
  | 'away'
  | 'here'
  | 'left'
  | 'looked';

const WORDS: Record<Verdict, { word: string; icon: string; tone?: 'strong' | 'bad' | 'quiet' | 'live' }> = {
  bought: { word: 'Bought', icon: 'money', tone: 'strong' },
  acted: { word: 'Took action', icon: 'check', tone: 'strong' },
  stuck: { word: 'Got stuck', icon: 'x', tone: 'bad' },
  unsure: { word: 'Hesitated', icon: 'pause' },
  close: { word: 'Close to buying', icon: 'bolt', tone: 'strong' },
  explored: { word: 'Explored', icon: 'journeys' },
  read: { word: 'Read', icon: 'eye' },
  away: { word: 'In another tab', icon: 'tabs', tone: 'quiet' },
  here: { word: 'Just arrived', icon: 'live', tone: 'live' },
  left: { word: 'Left in seconds', icon: 'logout', tone: 'quiet' },
  looked: { word: 'Looked', icon: 'eye', tone: 'quiet' },
};

export interface VisitFacts {
  verdict?: Verdict;
  did?: string;
  looking_s?: number;
  duration_s: number;
  pages: number;
  scroll?: number;
  angry_clicks?: number;
  dead_clicks?: number;
  errors?: number;
  pauses?: number;
  tab_switches?: number;
  copies?: number;
  buying_pages?: number;
}

/** The word alone and its picture, for a list of all of them (pages/Behaviour.tsx). */
export const verdictLook = (v: Verdict): { word: string; icon: string } => WORDS[v];
export const verdictWord = (s: VisitFacts) =>
  s.verdict === 'acted' && s.did ? s.did : WORDS[s.verdict ?? 'looked'].word;

/** The word as a quiet chip. Only "Got stuck" is red; "here" has the live dot. */
export function VerdictChip({ s, big = false }: { s: VisitFacts; big?: boolean }) {
  const w = WORDS[s.verdict ?? 'looked'];
  const tone =
    w.tone === 'bad'
      ? 'text-[var(--critical)]'
      : w.tone === 'strong'
        ? 'font-semibold text-ink'
        : w.tone === 'quiet'
          ? 'text-muted'
          : 'text-ink-2';
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 whitespace-nowrap ${big ? 'text-[22px] font-semibold tracking-[-0.02em]' : 'rounded-full bg-hover px-2.5 py-1 text-[15px]'} ${tone}`}
    >
      {w.tone === 'live' ? (
        <LiveDot />
      ) : (
        <Icon name={w.icon} size={big ? 22 : 15} strokeWidth={big ? 2 : 2.1} className="shrink-0" />
      )}
      <span className="truncate">{verdictWord(s)}</span>
    </span>
  );
}

/**
 * Worth a word in a list: bought, close to buying, got stuck, here now. The rest (looked, read, left) are
 * only a picture.
 */
export const matters = (s: VisitFacts) =>
  Boolean(WORDS[s.verdict ?? 'looked'].tone && WORDS[s.verdict ?? 'looked'].tone !== 'quiet');

/**
 * In a list: what matters says its word, everybody else is one quiet picture. `bare`: the picture alone, the
 * word stands elsewhere.
 */
export function VerdictMark({ s, bare = false }: { s: VisitFacts; bare?: boolean }) {
  const w = WORDS[s.verdict ?? 'looked'];
  if (!bare && matters(s)) return <VerdictChip s={s} />;
  const tone = w.tone === 'bad' ? 'text-[var(--critical)]' : w.tone === 'strong' ? 'text-ink' : 'text-faint';
  return (
    <span
      className={`grid h-8 w-8 shrink-0 place-items-center ${tone}`}
      role="img"
      aria-label={verdictWord(s)}
      title={verdictWord(s)}
    >
      {w.tone === 'live' ? <LiveDot /> : <Icon name={w.icon} size={17} strokeWidth={matters(s) ? 2.3 : undefined} />}
    </span>
  );
}

/** Time to show for a visit: time looking, not time the tab sat open. */
export const lookingTime = (s: VisitFacts) =>
  s.looking_s ? duration(s.looking_s) : s.verdict === 'here' ? 'now' : '–';

/** Open noticeably longer than looked at: worth saying, as "of 10m open". */
export const openLonger = (s: VisitFacts) =>
  s.looking_s !== undefined && s.duration_s - s.looking_s >= 60 && s.looking_s < s.duration_s * 0.6;

export function evidence(s: VisitFacts): Array<{ key: string; text: string; bad?: boolean }> {
  const out: Array<{ key: string; text: string; bad?: boolean }> = [];
  const n = (v: number | undefined) => v ?? 0;
  if (s.verdict === 'acted' && s.did) out.push({ key: 'did', text: didWords(s.did) });
  if (n(s.looking_s)) out.push({ key: 'look', text: `${duration(n(s.looking_s))} looking` });
  if (openLonger(s)) out.push({ key: 'open', text: `${duration(s.duration_s)} open` });
  out.push({ key: 'pages', text: plural(s.pages, 'page') });
  if (n(s.scroll)) out.push({ key: 'scroll', text: `scrolled ${n(s.scroll)}%` });
  if (n(s.buying_pages))
    out.push({
      key: 'buy',
      text: n(s.buying_pages) === 1 ? 'saw a buying page' : `saw ${n(s.buying_pages)} buying pages`,
    });
  if (n(s.copies)) out.push({ key: 'copy', text: n(s.copies) === 1 ? 'copied once' : `copied ${n(s.copies)}×` });
  if (n(s.pauses))
    out.push({
      key: 'pause',
      text: n(s.pauses) === 1 ? 'paused on a button once' : `paused on buttons ${n(s.pauses)}×`,
    });
  if (n(s.tab_switches))
    out.push({
      key: 'tab',
      text: n(s.tab_switches) === 1 ? 'went to another tab once' : `went to another tab ${n(s.tab_switches)}×`,
    });
  if (n(s.angry_clicks))
    out.push({ key: 'rage', text: plural(n(s.angry_clicks), 'burst') + ' of angry clicks', bad: true });
  if (n(s.dead_clicks))
    out.push({
      key: 'dead',
      text: n(s.dead_clicks) === 1 ? 'a click did nothing' : `${n(s.dead_clicks)} clicks did nothing`,
      bad: true,
    });
  if (n(s.errors)) out.push({ key: 'err', text: plural(n(s.errors), 'error'), bad: true });
  return out;
}
