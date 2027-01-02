import { expect, test } from 'bun:test';
import { placeLabels, type Dot } from './labels';

const edge = { left: 48, right: 900 };
const at = (key: string, x: number, y: number): Dot => ({ key, x, y });

test('a name stands above its dot when nothing is there', () => {
  const d = at('invoice software', 300, 200);
  expect(placeLabels([d], [d], edge)).toEqual([
    { key: 'invoice software', text: 'invoice software', x: 300, y: 187, anchor: 'middle' },
  ]);
});

test('a dot above it sends the name to the side, and it never covers another dot', () => {
  const d = at('invoice software india', 300, 200);
  const near = [at('a', 330, 182), at('b', 260, 183)];
  expect(placeLabels([d], [d, ...near], edge)[0]).toMatchObject({ anchor: 'start', x: 312, y: 205 });
  // Dots all around: no name is better than a name on somebody else's dot.
  const round = [at('up', 300, 182), at('right', 340, 200), at('left', 260, 200), at('down', 300, 222)];
  expect(placeLabels([d], [d, ...round], edge)).toEqual([]);
});

test('names keep off each other and off the edges, the most important first', () => {
  const [one, two] = [at('gst invoice generator', 300, 200), at('free invoice generator', 320, 204)];
  const both = placeLabels([one, two], [one, two], edge);
  expect(both[0]!.key).toBe('gst invoice generator');
  for (const l of placeLabels([at('a long search near the edge', 880, 200)], [], edge)) expect(l.anchor).toBe('end');
  expect(
    placeLabels(
      Array.from({ length: 6 }, (_, i) => at(`search ${i}`, 120 + i * 120, 100 + i * 40)),
      [],
      edge,
    ),
  ).toHaveLength(3);
});
