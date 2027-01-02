import { dateText, weekdayName, WEEKDAYS } from './doubt';
import { NAMES, type Facts } from './explain';

export interface Verdict {
  ok: boolean;
  problems: string[];
}

interface Allowed {
  counts: Set<number>;
  pct: Set<number>;
  times: Set<number>;
  hours: Set<number>;
  names: string[];
  weekdays: Set<string>;
}

const dom = (day: string) => Number(day.slice(8, 10));

function allowedOf(f: Facts): Allowed {
  const a: Allowed = {
    counts: new Set(),
    pct: new Set(),
    times: new Set(),
    hours: new Set(),
    names: [],
    weekdays: new Set([weekdayName(f.day)]),
  };
  a.counts.add(dom(f.day));
  // The metric's own name and the template's fixed phrases are words, not claims about a segment.
  a.names.push(NAMES[f.metric].name, 'Google update', 'Search Console');
  if (f.kind === 'change') {
    for (const x of [f.value, f.expected, f.low, f.high, f.rare.count, f.rare.of]) a.counts.add(Math.round(x));
    a.pct.add(f.pct);
    a.times.add(f.times);
    if (f.top) {
      a.counts.add(Math.round(f.top.delta));
      a.counts.add(Math.round(f.top.change));
      a.names.push(f.top.label);
    }
    if (f.release) {
      a.weekdays.add(weekdayName(f.release.day));
      a.counts.add(dom(f.release.day));
      if (f.release.sha) a.names.push(f.release.sha.slice(0, 7));
    }
    if (f.update) a.names.push(f.update.name);
  } else if (f.silent) {
    for (const x of [f.silent.hours, f.silent.usual]) a.counts.add(Math.round(x));
    a.hours.add(f.silent.from % 24);
    a.hours.add((f.silent.from + f.silent.hours) % 24);
  } else if (f.bots) {
    for (const x of [f.bots.now, f.bots.usual]) a.counts.add(Math.round(x));
  }
  return a;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (s: string) => new RegExp(`(^|[^\\p{L}\\p{N}/])${esc(s)}(?=$|[^\\p{L}\\p{N}])`, 'gu');
const PHRASES = { sure: 'I’m sure', think: 'I think', unsure: 'I’m not sure yet' } as const;
const CAUSAL = /\b(because|caused|causes|due to|thanks to|led to|as a result)\b/i;
const UP = /\b(rose|jumped|grew|doubled|spiked?|extra)\b/i;
const DOWN = /\b(fell|dropped|declined|missing)\b/i;

export function verify(sentences: string[], f: Facts): Verdict {
  const problems: string[] = [];
  const a = allowedOf(f);
  // One kind of apostrophe, so a writer using the other is held to the same phrases.
  let text = sentences.join(' \n ').replace(/'/g, '’');

  // Causal words and confidence first, on the words as written.
  if (CAUSAL.test(text) && f.level !== 'cause')
    problems.push(`says "${text.match(CAUSAL)![0]}", but the evidence hasn't earned a cause`);
  const want = f.level === 'likely' ? PHRASES.think : f.level === 'unsure' ? PHRASES.unsure : PHRASES.sure;
  if (!text.includes(want)) problems.push(`must say "${want}" at the ${f.level} level`);
  const unsure = text.split(PHRASES.unsure).length - 1;
  const sure = text.split(PHRASES.sure).length - 1;
  const think = text.split(PHRASES.think).length - 1;
  if (want !== PHRASES.unsure && unsure) problems.push(`says "${PHRASES.unsure}" at the ${f.level} level`);
  if (want !== PHRASES.sure && sure) problems.push(`says "${PHRASES.sure}" at the ${f.level} level`);
  if (want !== PHRASES.think && think) problems.push(`says "${PHRASES.think}" at the ${f.level} level`);
  if (f.kind === 'change') {
    if (f.dir === 'down' && UP.test(text)) problems.push(`says "${text.match(UP)![0]}" about a drop`);
    if (f.dir === 'up' && DOWN.test(text)) problems.push(`says "${text.match(DOWN)![0]}" about a rise`);
  }

  // Names the facts single out are taken out first (longest first), so their own digits and slashes don't
  // count.
  for (const name of [...new Set(a.names)].filter(Boolean).sort((x, y) => y.length - x.length))
    text = text.replace(words(name), '$1§');
  // Then any other segment the split saw must not be named.
  for (const label of f.labels) {
    if (label.length < 2 || a.names.includes(label)) continue;
    if (words(label).test(text)) problems.push(`names "${label}", which the facts don't single out`);
  }
  for (const m of text.matchAll(/(^|\s)(\/[^\s,;:)]*)/g))
    problems.push(`names the page "${m[2]}", which isn't in the facts`);
  for (const d of WEEKDAYS)
    if (words(d).test(text) && !a.weekdays.has(d)) problems.push(`says ${d}, but the day was a ${weekdayName(f.day)}`);
  // Dates: "22 Dec" must be the day's (or the release's) date.
  for (const m of text.matchAll(/\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g)) {
    const ok = m[0] === dateText(f.day) || (f.kind === 'change' && f.release && m[0] === dateText(f.release.day));
    if (!ok) problems.push(`says ${m[0]}, which isn't the day's date`);
  }
  // Clock times, then every number left.
  text = text.replace(/\b(\d{2}):00\b/g, (_, h: string) => {
    if (!a.hours.has(Number(h))) problems.push(`says ${h}:00, which isn't in the facts`);
    return '§';
  });
  for (const m of text.matchAll(/(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?%|×)?/g)) {
    const v = Number(m[1]!.replace(/,/g, ''));
    const unit = m[2]?.trim();
    const set = unit === '%' ? a.pct : unit === '×' ? a.times : a.counts;
    if (!set.has(v))
      problems.push(
        `says ${m[0].trim()}, which isn't one of the facts' ${unit === '%' ? 'percents' : unit === '×' ? 'ratios' : 'numbers'}`,
      );
  }
  return { ok: !problems.length, problems };
}
