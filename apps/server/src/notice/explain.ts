/**
 * Explain: the finding in plain words (Step 5). Templates only, no AI: every word comes from the facts, and
 * the confidence words come from the evidence level (doubt.ts), never from a choice. "Because" appears only
 * at the 'cause' level. A first-person hedge ("I'm not sure yet") is used on purpose: in a pre-registered
 * study of 404 people it cut over-reliance on wrong answers.
 *
 * The order follows the research note's card: what changed (one number), compared with what, where, why (only
 * if earned), how rare, and one next step.
 */
import type { Insight } from '../api/insights';
import type { Metric } from './detect';
import { dateText, weekdayName, type Check, type Level } from './doubt';

export const NAMES: Record<Metric, { name: string; unit: [string, string]; view: string }> = {
  visits: { name: 'Visits', unit: ['visit', 'visits'], view: 'overview' },
  google: { name: 'Google clicks', unit: ['click', 'clicks'], view: 'seo' },
  ai: { name: 'Visits from AI answers', unit: ['visit', 'visits'], view: 'ai' },
  sales: { name: 'Sales', unit: ['sale', 'sales'], view: 'revenue' },
};

/** The one phrase per level; the verifier holds the words to it. */
export const CONFIDENCE: Record<Level, string> = {
  cause: 'I’m sure this is real.',
  sure: 'I’m sure this is real.',
  likely: 'I think this is real.',
  unsure: 'I’m not sure yet:',
};

/** The facts a change finding stands on. Every number and name a sentence may use is here, and nothing else. */
export interface ChangeFacts {
  kind: 'change';
  metric: Metric;
  dir: 'up' | 'down';
  day: string;
  value: number;
  expected: number;
  low: number;
  high: number;
  /** |change| as a whole percent of normal */
  pct: number;
  /** value ÷ normal, one decimal, used for rises of 2× or more */
  times: number;
  rare: { count: number; of: number };
  top: { dim: string; value: string; label: string; delta: number; change: number; normalWithout: boolean } | null;
  /** no part explains half: said as "spread across the site" */
  spread: boolean;
  release: { day: string; sha: string; page: string; earned: boolean } | null;
  update: { name: string } | null;
  /** the open doubt, in words, when the level is 'unsure' */
  doubt: string | null;
  level: Level;
  /** every segment name the split saw: a sentence may only name the top one */
  labels: string[];
}

/** The facts of a data incident: the day's numbers can't be judged, and this is why. */
export interface IncidentFacts {
  kind: 'tracking' | 'bots';
  metric: Metric;
  dir: 'up' | 'down';
  day: string;
  silent?: { from: number; hours: number; usual: number };
  bots?: { now: number; usual: number };
  level: Level;
  labels: string[];
}

export type Facts = ChangeFacts | IncidentFacts;

const n = (x: number) => Math.round(x).toLocaleString('en-US');
const plural = (count: number, [one, many]: [string, string]) => (Math.round(count) === 1 ? one : many);
const hh = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;

/** Prepositions: "from Google", "on /pricing". */
const where = (dim: string) => (dim === 'page' || dim === 'device' || dim === 'browser' ? 'on' : 'from');

export interface Words {
  short: string;
  title: string;
  detail: string;
  fix: string;
  stat: { value: string; label: string };
}

export function words(f: Facts): Words {
  return f.kind === 'change' ? changeWords(f) : incidentWords(f);
}

function changeWords(f: ChangeFacts): Words {
  const m = NAMES[f.metric];
  const wd = weekdayName(f.day);
  const when = `${wd} ${dateText(f.day)}`;
  const big = f.dir === 'up' && f.times >= 2;
  const moved = big ? `were ${f.times}× normal` : `${f.dir === 'down' ? 'fell' : 'rose'} ${f.pct}%`;
  const title = `${m.name} ${moved} on ${when}`;
  const parts: string[] = [];
  parts.push(
    f.level === 'unsure' ? `${CONFIDENCE.unsure} ${f.doubt ?? 'one of my checks didn’t pass'}.` : CONFIDENCE[f.level],
  );
  const lo = Math.round(f.low);
  const hi = Math.round(f.high);
  parts.push(
    lo === hi
      ? `A normal ${wd} has about ${n(f.expected)} ${plural(f.expected, m.unit)}; this one had ${n(f.value)}.`
      : `A normal ${wd} has ${n(lo)} to ${n(hi)} ${m.unit[1]}; this one had ${n(f.value)}.`,
  );
  const gone = f.dir === 'down' ? 'missing' : 'extra';
  if (f.top) {
    const t = f.top;
    parts.push(
      t.delta >= t.change
        ? `All of it came ${where(t.dim)} ${t.label}: ${n(t.delta)} ${gone} ${plural(t.delta, m.unit)}.`
        : `Most of it came ${where(t.dim)} ${t.label}: ${n(t.delta)} of the ${n(t.change)} ${gone} ${plural(t.change, m.unit)}.`,
    );
    if (t.normalWithout) parts.push(`Without ${t.label}, the day looks normal.`);
  } else if (f.spread) {
    parts.push('It was spread across the site, not one source or page.');
  }
  if (f.release && f.level === 'cause') {
    parts.push(
      `It is probably because of your release on ${weekdayName(f.release.day)} ${dateText(f.release.day)}${f.release.sha ? ` (${f.release.sha.slice(0, 7)})` : ''}: most of the change is on the pages it touched.`,
    );
  }
  if (f.rare.of >= 30) {
    parts.push(
      f.rare.count === 0
        ? `I haven’t seen a day like this in the last ${f.rare.of} days.`
        : `A day like this happened ${f.rare.count === 1 ? 'once' : `${f.rare.count} times`} in the last ${f.rare.of} days.`,
    );
  }
  const page = f.top?.dim === 'page' ? f.top.label : null;
  const fix =
    f.level === 'cause' && f.dir === 'down'
      ? `Look at what the release changed${page ? ` on ${page}` : ''}, and put it back if it broke something.`
      : f.dir === 'up'
        ? 'Find what sent them (a post, a mention, a ranking) and do more of it while it is fresh.'
        : f.metric === 'sales'
          ? 'Try your checkout yourself, end to end, today.'
          : f.metric === 'google'
            ? 'Look up the pages that lost clicks in Search Console: a lost position, or a page Google dropped.'
            : f.metric === 'ai'
              ? 'Check that AI crawlers can still read your pages: robots.txt, and the AI crawler log.'
              : page
                ? `Open ${page} and check it still loads and says what it should.`
                : 'Open your busiest pages and check they still load and say what they should.';
  return {
    short: big ? `${m.name} ${f.times}× normal` : `${m.name} ${f.dir === 'down' ? 'fell' : 'rose'} ${f.pct}%`,
    title,
    detail: parts.join(' '),
    fix,
    stat: {
      value: big ? `${f.times}×` : `${f.dir === 'down' ? '−' : '+'}${f.pct}%`,
      label: `${m.unit[1]} on ${when}, against a normal ${wd}`,
    },
  };
}

function incidentWords(f: IncidentFacts): Words {
  const when = `${weekdayName(f.day)} ${dateText(f.day)}`;
  if (f.kind === 'tracking' && f.silent) {
    const s = f.silent;
    const allDay = s.hours >= 24;
    return {
      short: 'Tracking stopped',
      title: allDay ? `Tracking stopped on ${when}` : `Tracking stopped for ${s.hours} hours on ${when}`,
      detail: `${CONFIDENCE[f.level]} No visits arrived ${allDay ? 'all day' : `from ${hh(s.from)} to ${hh(s.from + s.hours)}`}, when about ${n(s.usual)} usually do. The day’s numbers are short, so I’m not judging them.`,
      fix: 'Check that the site was up and that the RankTape script is still on every page.',
      stat: { value: `${Math.min(24, s.hours)}h`, label: `with no visits on ${when}` },
    };
  }
  const b = f.bots!;
  return {
    short: 'Bot-like visits',
    title: `Bot-like visits made ${when} look busy`,
    detail: `${CONFIDENCE[f.level]} ${n(b.now)} visits opened one page and spent no time on it, against about ${n(b.usual)} on a normal day. So I’m not calling it a real rise.`,
    fix: 'Look at where they came from in Sources. If it keeps up, block that source at your host.',
    stat: { value: n(b.now), label: `bot-like visits on ${when}` },
  };
}

const SUBJECT: Record<string, { dim: string; filter: string }> = {
  source: { dim: 'source', filter: 'source' },
  channel: { dim: 'channel', filter: 'channel' },
  page: { dim: 'page', filter: 'entry_path' },
  country: { dim: 'country', filter: 'country' },
  device: { dim: 'device', filter: 'device' },
  browser: { dim: 'browser', filter: 'browser' },
  engine: { dim: 'source', filter: 'ai_engine' },
};

/** The dashboard's finding ("what we noticed"), from verified words. */
export function toInsight(
  id: string,
  f: Facts,
  w: Words,
  checks: Check[],
  band: Insight['band'],
  confidence: Insight['confidence'],
): Insight {
  const top = f.kind === 'change' ? f.top : null;
  const s = top && f.metric !== 'google' ? SUBJECT[top.dim] : undefined;
  const page = top?.dim === 'page' ? top.value : null;
  return {
    id,
    kind: f.kind !== 'change' || f.dir === 'down' ? 'warning' : 'win',
    short: w.short,
    title: w.title,
    detail: w.detail,
    fix: w.fix,
    stat: w.stat,
    confidence,
    subject: s ? { dim: s.dim, value: top!.value } : page ? { dim: 'page', value: page } : undefined,
    action: s
      ? { label: `See ${top!.label}`, view: NAMES[f.metric].view, filters: { [s.filter]: top!.value } }
      : {
          label: f.kind === 'tracking' ? 'Check the script' : `See ${NAMES[f.metric].name.toLowerCase()}`,
          view: f.kind === 'tracking' ? 'settings' : NAMES[f.metric].view,
        },
    checks: checks.map((c) => ({ label: c.label, state: c.state })),
    band,
    receipt: id,
  };
}
