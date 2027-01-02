import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';

/**
 * A person or a visit counts when a page was opened in the dates (counted.ts). This reads every SQL statement
 * over the events that counts people or visits, and asks that it says so.
 */
const COUNTS = /uniq(?:Exact|Combined)?(?:If)?\((?:visitor_id|session_id)/;
const SAYS_SO = /OPENED_PAGE|type = 'pageview'/;

/**
 * Statements that rightly count something else, or take the rule from a piece written elsewhere: file, a part
 * of it, why.
 */
const ELSEWHERE: Array<[file: string, part: string, why: string]> = [
  [
    'alerts/alerts.ts',
    'rage_clicks',
    'visits in trouble right now: the trouble is in the rows that say how a page was used',
  ],
  ['analytics/goals.ts', 'visitor_id IN (${seen})', 'the rule is in `seen`, just above it'],
  [
    'widget/earth.ts',
    'WHERE ${where}',
    'the rule is in `where`; the last half hour counts anyone doing something now, a payment aside',
  ],
];

/** The SQL statement around a place in a file: from the backtick that opens it to the one that closes it. */
export function statementAt(text: string, at: number): string {
  let from = at;
  while (from > 0 && !(text[from] === '`' && /^`\s*(SELECT|WITH|\$\{)/.test(text.slice(from, from + 40)))) from--;
  let depth = 0;
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') depth++;
    else if (text[i] === '}' && depth) depth--;
    else if (text[i] === '`' && !depth) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

export async function uncounted(): Promise<string[]> {
  const src = join(import.meta.dir, '..');
  const found = new Set<string>();
  for await (const file of new Glob('**/*.ts').scan(src)) {
    if (file.endsWith('.test.ts')) continue;
    const text = await Bun.file(join(src, file)).text();
    for (const m of text.matchAll(new RegExp(COUNTS, 'g'))) {
      const sql = statementAt(text, m.index);
      if (!sql.includes('${EVENTS}') || SAYS_SO.test(sql)) continue;
      if (ELSEWHERE.some(([f, part]) => f === file && sql.includes(part))) continue;
      found.add(`${file}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
  return [...found].sort();
}

test('every count of people or visits asks that a page was opened', async () => {
  expect(await uncounted()).toEqual([]);
});

test('the reading finds the whole statement, also with pieces put into it', () => {
  const text =
    "const a = 1; q(`SELECT uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${x ? `a` : 'b'} AND ${OPENED_PAGE}`, p); q(`SELECT 1`)";
  expect(statementAt(text, text.indexOf('uniq'))).toBe(
    "`SELECT uniq(visitor_id) AS n FROM ${EVENTS} WHERE ${x ? `a` : 'b'} AND ${OPENED_PAGE}`",
  );
});

test('each exception is still there', async () => {
  for (const [file, part] of ELSEWHERE)
    expect(await Bun.file(join(import.meta.dir, '..', file)).text()).toContain(part);
});
