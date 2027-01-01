import { expect, test } from 'bun:test';
import { faceInner } from './face';

const faces = Array.from({ length: 3000 }, (_, i) => faceInner(`visitor-${i}`));

test('one visitor keeps one face, and two visitors rarely share one', () => {
  expect(faceInner('visitor-7')).toBe(faces[7]!);
  expect(new Set(faces).size).toBeGreaterThan(faces.length * 0.98);
});

test('every face is whole: a picture to download reads it as strict XML, where one open tag shows nothing', () => {
  for (const f of faces) {
    expect(f).not.toMatch(/NaN|undefined|null/);
    const open: string[] = [];
    for (const [, end, name, own] of f.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>/g)) {
      if (end) expect(open.pop()).toBe(name!);
      else if (!own) open.push(name!);
    }
    expect(open).toEqual([]);
  }
});
