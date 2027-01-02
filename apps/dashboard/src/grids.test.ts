import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';

/**
 * A grid that says its columns from `sm:` or `lg:` on, and nothing for a phone, has one column there that
 * grows to its widest word: an input's own width, which Android counts wider than a Mac, pushed a whole page
 * 21 px past the edge. `grid-cols-1` is a column that never outgrows the page.
 */
const SLIP = /(?<![\w:-])grid(?= )/;
const WIDE = /(?<![\w-])(?:sm|md|lg|xl):grid-cols-/;
const SAID = /(?<![\w:-])grid-cols-|grid-flow-col/;
export const slips = (code: string): string[] =>
  [...code.matchAll(/(["'`])((?:(?!\1)[^\n\\]|\\.)*)\1/g)]
    .map((m) => m[2]!)
    .filter((c) => SLIP.test(c) && WIDE.test(c) && !SAID.test(c));

test('a grid with columns on a computer says what it is on a phone', async () => {
  expect(slips('<div className="grid gap-4 lg:grid-cols-2">')).toEqual(['grid gap-4 lg:grid-cols-2']);
  expect(
    slips('<div className="grid grid-cols-1 gap-4 lg:grid-cols-2"><p className="flex lg:grid lg:grid-cols-3" />'),
  ).toEqual([]);
  const found: string[] = [];
  for await (const f of new Glob('**/*.tsx').scan(import.meta.dir))
    for (const c of slips(await Bun.file(join(import.meta.dir, f)).text())) found.push(`${f}: ${c.slice(0, 90)}`);
  expect(found).toEqual([]);
});
