import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A fade-in that ends at opacity 1 and holds its last frame repaints whatever had a strength of its own: the
 * Traffic page's chart asked for a 5% tint and stood there as a solid black hill.
 */
test('the fade everything uses ends at the thing’s own strength', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8');
  const fade = /@keyframes rt-fade-in \{([\s\S]*?)\n\}/.exec(css)![1]!;
  expect(fade).toMatch(/from \{\s*opacity: 0;/);
  expect(fade.slice(fade.indexOf('to {'))).not.toContain('opacity');
});
