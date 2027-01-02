import { describe, expect, test } from 'bun:test';
import { words, type ChangeFacts } from './explain';
import { SYSTEM, wordsFrom, writeWords, type Writer } from './write';

/**
 * The brain's words by a small AI model: shown only when code passes them, one more try when it doesn't, the
 * template otherwise. The model here is a stand-in that answers what each test needs; the checker is the real
 * one.
 */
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
const TEMPLATE = words(FACTS);
const GOOD = {
  short: 'Fewer visits on Tuesday, mostly from Google.',
  title: 'Visits fell 41% on Tuesday 22 Dec',
  detail:
    'I think this is real. Tuesday had 41 visits, when a normal one has 55 to 86. Google sent 26 of the 29 missing visits; without Google, the day looks normal.',
  fix: TEMPLATE.fix,
};
/** A stand-in model that gives its answers in turn, and remembers what it was asked. */
function model(...answers: Array<string | null | Error>): Writer & { asked: string[] } {
  const asked: string[] = [];
  const w = (async (_system: string, user: string) => {
    asked.push(user);
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a ?? null;
  }) as Writer & { asked: string[] };
  w.asked = asked;
  return w;
}
const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await work();
  } finally {
    console.error = was;
  }
};

describe('words a model wrote are shown only if they pass the check', () => {
  test('passing words are used, with the template’s number card', async () => {
    const r = await writeWords(FACTS, TEMPLATE, model(JSON.stringify(GOOD)));
    expect(r.by).toBe('ai');
    expect(r.words).toEqual({ ...GOOD, stat: TEMPLATE.stat });
  });

  test('a made-up number is refused; the second try, told why, is used', async () => {
    const wrong = { ...GOOD, detail: 'I think this is real. Tuesday had 41 visits, about 35% below a normal one.' };
    const m = model(JSON.stringify(wrong), JSON.stringify(GOOD));
    const r = await writeWords(FACTS, TEMPLATE, m);
    expect(r.by).toBe('ai');
    expect(r.problems).toEqual(["says 35%, which isn't one of the facts' percents"]);
    expect(m.asked[1]).toContain("says 35%, which isn't one of the facts' percents");
  });

  test('two failures in a row: the template is shown', async () => {
    const cause = { ...GOOD, detail: 'I think this is real. Visits fell because Google sent 26 fewer.' };
    const r = await writeWords(FACTS, TEMPLATE, model(JSON.stringify(cause), JSON.stringify(cause)));
    expect(r.by).toBe('template');
    expect(r.words).toBe(TEMPLATE);
    expect(r.problems[0]).toBe('says "because", but the evidence hasn\'t earned a cause');
  });

  test('a wrong confidence phrase, another page, or the wrong direction is refused', async () => {
    for (const detail of [
      'I’m sure this is real. Tuesday had 41 visits.',
      'I think this is real. Most of the 26 came from /pricing.',
      'I think this is real. Visits jumped to 41.',
    ]) {
      const r = await writeWords(
        FACTS,
        TEMPLATE,
        model(JSON.stringify({ ...GOOD, detail }), JSON.stringify({ ...GOOD, detail })),
      );
      expect({ detail, by: r.by }).toEqual({ detail, by: 'template' });
    }
  });

  // Google's rules for Search Console's data: it goes to no other company the owner didn't choose.
  test("a finding about Google's own numbers is never sent to the model: our words stand", async () => {
    const google: ChangeFacts = { ...FACTS, metric: 'google', top: null, spread: true };
    const template = words(google);
    const m = model(JSON.stringify(GOOD), JSON.stringify(GOOD));
    expect(await writeWords(google, template, m)).toEqual({ words: template, by: 'template', problems: [] });
    expect(m.asked).toEqual([]);
  });

  test('a refusal, an error, or no model at all: the template, and nothing breaks', async () => {
    expect((await writeWords(FACTS, TEMPLATE, model(null))).by).toBe('template');
    expect((await quietly(() => writeWords(FACTS, TEMPLATE, model(new Error('overloaded'))))).problems).toEqual([
      'the call failed: overloaded',
    ]);
    expect(await writeWords(FACTS, TEMPLATE, null)).toEqual({ words: TEMPLATE, by: 'template', problems: [] });
  });
});

describe('reading the model’s answer', () => {
  test('JSON around other words is found; a missing or too-long field is said plainly', () => {
    expect(wordsFrom(`Here it is:\n${JSON.stringify(GOOD)}`, TEMPLATE)).toEqual({ ...GOOD, stat: TEMPLATE.stat });
    expect(wordsFrom('no json here', TEMPLATE)).toBe('the answer was not a JSON object');
    expect(wordsFrom(JSON.stringify({ ...GOOD, fix: '' }), TEMPLATE)).toBe('"fix" is missing');
    expect(wordsFrom(JSON.stringify({ ...GOOD, title: 'x'.repeat(71) }), TEMPLATE)).toBe(
      '"title" is 71 characters, more than 70',
    );
  });

  test('the instructions name the exact confidence phrase the checker wants', () => {
    expect(SYSTEM).toContain('{CONFIDENCE}');
  });
});
