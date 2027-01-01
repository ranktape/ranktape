import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('the fade everything uses ends at the thing’s own strength', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8');
  const fade = /@keyframes omh-fade-in \{([\s\S]*?)\n\}/.exec(css)![1]!;
  expect(fade).toMatch(/from \{\s*opacity: 0;/);
  expect(fade.slice(fade.indexOf('to {'))).not.toContain('opacity');
});
