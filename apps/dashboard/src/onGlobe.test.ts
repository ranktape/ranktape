import { expect, test } from 'bun:test';
import { isKept, rowOf, valueOf } from './onGlobe';

const person = (source: string, country: string, path = '/', device = 'desktop') => ({ source, country, path, device });
const people = [
  person('Google', 'IN'),
  person('Google', 'US', '/pricing', 'mobile'),
  person('', 'IN'),
  person('ChatGPT', '', '/pricing'),
];

test('a number on the card is how many people pressing it keeps', () => {
  for (const by of ['source', 'country', 'page', 'device'] as const) {
    const row = rowOf(people, by);
    expect(row.reduce((n, x) => n + x.n, 0)).toBe(people.length);
    for (const x of row) expect(people.filter((v) => isKept(v, { by, value: x.value }))).toHaveLength(x.n);
  }
});

test('the busiest comes first, and equal ones stay in one order', () => {
  expect(rowOf(people, 'source').map((x) => x.value)).toEqual(['Google', 'ChatGPT', 'Direct']);
});

test('no source reads Direct, an unknown country is its own group, and nothing kept keeps everybody', () => {
  expect(valueOf(people[2]!, 'source')).toBe('Direct');
  expect(valueOf(people[3]!, 'country')).toBe('??');
  expect(people.every((v) => isKept(v, null))).toBe(true);
});

test('more groups than the server lists are all counted', () => {
  const many = Array.from({ length: 30 }, (_, i) => person(`site-${i}`, 'IN'));
  expect(rowOf(many, 'source')).toHaveLength(30);
});
