import { describe, expect, test } from 'bun:test';
import { words, type ChangeFacts, type IncidentFacts } from './explain';
import { verify } from './verify';

/** The verifier passes what the facts support and refuses anything else: a wrong number, name, day, or word. */

const FACTS: ChangeFacts = {
  kind: 'change',
  metric: 'visits',
  dir: 'down',
  day: '2026-12-22',
  value: 41,
  expected: 70,
  low: 55,
  high: 86,
  pct: 41,
  times: 0.6,
  rare: { count: 2, of: 120 },
  top: { dim: 'source', value: 'Google', label: 'Google', delta: 26, change: 29, normalWithout: true },
  spread: false,
  release: null,
  update: null,
  doubt: null,
  level: 'likely',
  labels: ['Google', 'Direct', 'news.ycombinator.com', '/pricing', '/', 'France'],
};
const text = (f: ChangeFacts | IncidentFacts) => {
  const w = words(f);
  return [w.short, w.title, w.detail, w.fix, w.stat.value, w.stat.label];
};

describe('what the templates write passes', () => {
  test('a drop, its numbers and its top source', () => {
    const t = text(FACTS);
    expect(t[1]).toBe('Visits fell 41% on Tuesday 22 Dec');
    expect(t[2]).toBe(
      'I think this is real. A normal Tuesday has 55 to 86 visits; this one had 41. Most of it came from Google: 26 of the 29 missing visits. Without Google, the day looks normal. A day like this happened 2 times in the last 120 days.',
    );
    expect(verify(t, FACTS)).toEqual({ ok: true, problems: [] });
  });

  test('a release that earned "because"', () => {
    const f: ChangeFacts = {
      ...FACTS,
      level: 'cause',
      top: { dim: 'page', value: '/pricing', label: '/pricing', delta: 27, change: 29, normalWithout: true },
      release: { day: '2026-12-21', sha: 'abc1234def', page: '/pricing', earned: true },
    };
    const t = text(f);
    expect(t[2]).toContain(
      'It is probably because of your release on Monday 21 Dec (abc1234): most of the change is on the pages it touched.',
    );
    expect(verify(t, f)).toEqual({ ok: true, problems: [] });
  });

  test('an unsure rise with a Google update named, and a rise of 2× or more said as ×', () => {
    const f: ChangeFacts = {
      ...FACTS,
      dir: 'up',
      value: 160,
      pct: 129,
      times: 2.3,
      level: 'unsure',
      update: { name: 'December 2026 core update' },
      doubt: 'a Google update (December 2026 core update) was rolling out, so it may not be your site',
      top: { ...FACTS.top!, delta: 80, change: 90 },
    };
    const t = text(f);
    expect(t[1]).toBe('Visits were 2.3× normal on Tuesday 22 Dec');
    expect(verify(t, f)).toEqual({ ok: true, problems: [] });
  });

  test('the data incidents', () => {
    const tracking: IncidentFacts = {
      kind: 'tracking',
      metric: 'visits',
      dir: 'down',
      day: '2026-12-22',
      silent: { from: 2, hours: 7, usual: 56 },
      level: 'sure',
      labels: [],
    };
    expect(text(tracking)[2]).toBe(
      'I’m sure this is real. No visits arrived from 02:00 to 09:00, when about 56 usually do. The day’s numbers are short, so I’m not judging them.',
    );
    expect(verify(text(tracking), tracking).ok).toBe(true);
    const allDay: IncidentFacts = { ...tracking, silent: { from: 0, hours: 24, usual: 190 } };
    expect(verify(text(allDay), allDay).ok).toBe(true);
    const bots: IncidentFacts = {
      kind: 'bots',
      metric: 'visits',
      dir: 'up',
      day: '2026-12-22',
      bots: { now: 312, usual: 20 },
      level: 'sure',
      labels: [],
    };
    expect(verify(text(bots), bots).ok).toBe(true);
  });
});

describe('what the facts don’t support is refused', () => {
  const swap = (from: string, to: string) => text(FACTS).map((s) => s.split(from).join(to));

  test('a wrong number', () => {
    const v = verify(swap('41%', '45%'), FACTS);
    expect(v.ok).toBe(false);
    expect(v.problems).toContain("says 45%, which isn't one of the facts' percents");
    expect(verify(swap('26 of the 29', '26 of the 30'), FACTS).problems).toContain(
      "says 30, which isn't one of the facts' numbers",
    );
    expect(verify(swap('this one had 41', 'this one had 1,041'), FACTS).ok).toBe(false);
  });

  test('a number in the wrong unit', () => {
    expect(verify(swap('fell 41%', 'fell 41×'), FACTS).ok).toBe(false);
  });

  test('a segment the facts don’t single out', () => {
    expect(verify(swap('from Google', 'from France'), FACTS).problems).toContain(
      `names "France", which the facts don't single out`,
    );
    expect(verify([...text(FACTS), 'Open /admin now.'], FACTS).problems).toContain(
      `names the page "/admin", which isn't in the facts`,
    );
  });

  test('the wrong day', () => {
    expect(verify(swap('Tuesday', 'Friday'), FACTS).ok).toBe(false);
    expect(verify(swap('22 Dec', '23 Dec'), FACTS).problems).toContain("says 23 Dec, which isn't the day's date");
  });

  test('"because" before the evidence earned it', () => {
    expect(verify([...text(FACTS), 'This is because Google changed.'], FACTS).problems[0]).toBe(
      `says "because", but the evidence hasn't earned a cause`,
    );
  });

  test('a confidence word the evidence doesn’t give', () => {
    const v = verify(swap('I think', 'I’m sure'), FACTS);
    expect(v.problems).toContain('must say "I think" at the likely level');
    expect(v.problems).toContain('says "I’m sure" at the likely level');
    // The plain apostrophe is held to the same phrase.
    expect(verify(swap('I think', "I'm sure"), FACTS).ok).toBe(false);
  });

  test('a direction word against the change', () => {
    expect(verify(swap('fell', 'rose'), FACTS).problems).toContain('says "rose" about a drop');
  });
});
