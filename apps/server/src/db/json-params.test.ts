import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..');

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (statSync(f).isDirectory()) files(f, out);
    else if (f.endsWith('.ts') && !f.endsWith('.test.ts')) out.push(f);
  }
  return out;
}

test('no value is bound straight into a json or jsonb slot', () => {
  const found: string[] = [];
  for (const f of files(ROOT)) {
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/(\?|\$\d+)::jsonb?\b/.test(line)) found.push(`${relative(ROOT, f)}:${i + 1}`);
      });
  }
  expect(found).toEqual([]);
});

test('the guard sees the mistake it is for', () => {
  expect(/(\?|\$\d+)::jsonb?\b/.test('config || ?::jsonb')).toBe(true);
  expect(/(\?|\$\d+)::jsonb?\b/.test('x = $2::json')).toBe(true);
  expect(/(\?|\$\d+)::jsonb?\b/.test('config || ?::text::jsonb')).toBe(false);
});
