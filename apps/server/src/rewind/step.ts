import type { PushItem } from '@ranktape/engine/traffic';
import {
  ageOf,
  leadOf,
  monthName,
  NOT_ADVISED,
  rewindAsk,
  type RewindMove,
} from '../../../../packages/shared/src/rewind';
import { answerAsk, answered, LAUNCHES, openAsks, stepFor } from '../../../../packages/shared/src/launches';
import type { MineView } from './mine';

/** Two of the others did it. One site is a story, two are a reason. */
const AT_LEAST = 2;
const stepId = (kind: string): string => `rewind-${kind}`;

type Said = (id: string) => boolean;
/**
 * The page to make next, or the question to answer next, or null: nothing is missing. `said` are steps the
 * owner said no to.
 */
export const stepOf = (
  v: Pick<MineView, 'host' | 'age' | 'known' | 'others' | 'moves' | 'front'>,
  said: Said = () => false,
): PushItem | null => moveOf(v, said) ?? stairOf(v, said);

function stairOf(v: Pick<MineView, 'host' | 'front'>, said: Said): PushItem | null {
  if (v.front.is !== 'read') return null;
  const a = openAsks(v.front).find(
    (x) => (x.yours === 'page' || LAUNCHES.asks[x.kind]?.grew) && !said(`plan:stairs-${x.kind}`),
  );
  if (!a) return null;
  const n = LAUNCHES.asks[a.kind];
  const step = stepFor(answered(v.front));
  const [here, up] = [LAUNCHES.steps[step]!, LAUNCHES.steps[stepFor(step + 1)]!];
  return {
    id: `stairs-${a.kind}`,
    title:
      a.yours === 'page'
        ? `Lead people from your first page to ${a.at}: it answers “${a.asks}”`
        : `Answer “${a.asks}” on your first page`,
    count: n?.grew ?? null,
    label: n?.grew
      ? `of 100 launches that answered “${a.asks}” grew, against ${n.alike} alike that didn’t`
      : `Your first page doesn’t lead to ${a.at}`,
    why: `Your first page answers ${answered(v.front)} of a visitor’s questions. ${here.grew} of 100 launches that stood there grew, ${up.grew} of 100 one step up. It came before the growth; it may not be the reason.`,
    who: 'both',
    effort: a.yours === 'page' ? '5 minutes' : '1 evening',
    sign: 'You stand one step higher on Rewind, within the hour.',
    evidence: [],
    prompt: answerAsk(v.host, a),
  };
}

/** Of the pages the ones they watch had at their age: the one to make next, when at least two of them had it. */
function moveOf(v: Pick<MineView, 'host' | 'age' | 'known' | 'others' | 'moves'>, said: Said): PushItem | null {
  const told = v.others.flatMap((o) => (o.tape ? [{ host: o.host, name: o.name, age: o.tape.age }] : []));
  // Without having seen the owner's own pages, nobody can say that one is missing.
  if (!v.known || told.length < AT_LEAST) return null;
  const m = v.moves.find(
    (x: RewindMove) =>
      x.yours === null &&
      !NOT_ADVISED.has(x.kind) &&
      Math.max(x.had, x.soon) >= AT_LEAST &&
      !said(`plan:${stepId(x.kind)}`),
  );
  if (!m) return null;
  const n = m.had || m.soon;
  const lead = leadOf(m, v.age, told);
  return {
    id: stepId(m.kind),
    title: `${lead} ${m.line}`,
    count: n,
    // Read after the number. "By your age" is true of the ones that are younger too.
    label: `of ${told.length} ${m.had ? 'had' : 'made'} ${m.line} ${m.had ? 'by your age' : 'within a year of your age'}`,
    why: `It answers “${m.asks}” We haven't seen one on your site.`,
    who: 'both',
    effort: '1 evening',
    sign: 'Google lists the new page, often within 2 weeks.',
    evidence: m.who.slice(0, 6).map((w) => ({
      label: w.eg[0]?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') ?? w.host,
      value: `${monthName(w.at)}, ${w.age ? `${ageOf(w.age)} old` : 'from the start'}`,
      ...(w.eg[0] ? { href: w.eg[0] } : {}),
    })),
    prompt: rewindAsk(v.host, v.age, m),
  };
}
