import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';

test('one person has one rule (person.ts)', async () => {
  const src = join(import.meta.dir, '..');
  const found: string[] = [];
  for await (const file of new Glob('**/*.ts').scan(src)) {
    if (file.endsWith('.test.ts') || file === 'analytics/person.ts') continue;
    (await Bun.file(join(src, file)).text()).split('\n').forEach((line, i) => {
      if (/if\(user_id != '',[^)]*(\([^)]*\))?[^)]*visitor_id\)/.test(line))
        found.push(`${file}:${i + 1} use PERSON and withKnown from analytics/person.ts`);
    });
  }
  expect(found).toEqual([]);
});
