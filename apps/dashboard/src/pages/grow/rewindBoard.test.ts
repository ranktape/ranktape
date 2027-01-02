import { expect, test } from 'bun:test';
import { ageOf, leadOf, monthName, rewindAsk, type RewindMove } from '@ranktape/shared/src/rewind';
import { place, reach, seats } from './rewindBoard';

const px = (s: string, wide: number, start = 104) => {
  const m = /^calc\(var\(--rw-start\) \+ \(100% - var\(--rw-start\)\) \* ([\d.]+)(?: ([+-]) (\d+)px)?\)$/.exec(s);
  return m ? start + (wide - start) * Number(m[1]) + Number(m[3] ?? 0) * (m[2] === '-' ? -1 : 1) : parseFloat(s);
};

test('ages are said the way people say them', () => {
  expect([0, 1, 4, 23, 24, 30, 36, 47, 71].map(ageOf)).toEqual([
    'the start',
    '1 month',
    '4 months',
    '23 months',
    '2 years',
    '2½ years',
    '3 years',
    '4 years',
    '6 years',
  ]);
  expect(monthName('2024-03')).toBe('Mar 2024');
});

test('the board reaches past you, so what comes next is in sight, and no further than they lived', () => {
  expect(reach(4, [60, 30])).toBe(24);
  expect(reach(20, [90])).toBe(38);
  expect(reach(80, [40])).toBe(83);
  expect(reach(0, [])).toBe(24);
  for (const you of [0, 3, 18, 40, 100]) expect(reach(you, [12, 200])).toBeGreaterThan(you);
});

test('what was there from the start stands before the months; the line stands where the months say', () => {
  const ages = [0, 0, 0, 0, 0, 0, 5, 5, 12, 30, 40];
  const at = seats(ages, 24).map((s) => px(s, 600));
  // Six from the start still fit in their own room, and nobody hides another completely.
  for (let i = 1; i < 6; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThan(10);
  expect(at[5]!).toBeLessThan(104 - 26);
  expect(at[7]! - at[6]!).toBeCloseTo(15, 0);
  expect(at[8]!).toBeCloseTo(px(place(12, 24), 600), 0);
  // Later than the board: at its end, the last of them on the end itself and none past it.
  expect(at[10]!).toBeCloseTo(600, 0);
  expect(at[9]!).toBeCloseTo(585, 0);
  expect(px(place(0, 24), 600)).toBe(104);
  expect(px(place(24, 24), 600)).toBe(600);
});

test('what is said about them is true: at your age, younger than you, or within a year', () => {
  const who = (host: string, age: number) => ({
    host,
    name: host.split('.')[0]!,
    age,
    at: '2023-04',
    pages: 1,
    eg: [],
  });
  const m = (had: number, soon: number, ...w: ReturnType<typeof who>[]): RewindMove => ({
    kind: 'blog',
    name: 'Blog',
    line: 'a blog',
    asks: '?',
    yours: null,
    had,
    soon,
    who: w,
  });
  const told = [
    { host: 'a.com', name: 'Aa', age: 60 },
    { host: 'b.com', name: 'Bb', age: 9 },
    { host: 'c.com', name: 'Cc', age: 80 },
  ];
  expect(leadOf(m(2, 0, who('a.com', 3), who('b.com', 5)), 12, told)).toBe('At your age, 2 of 3 had');
  expect(leadOf(m(3, 0, who('a.com', 3), who('b.com', 5), who('c.com', 7)), 12, told)).toBe('At your age, all 3 had');
  expect(leadOf(m(2, 0, who('a.com', 3), who('b.com', 5)), 12, told.slice(0, 2))).toBe('At your age, both had');
  // b.com was never 12 months old: it has it, and nobody else does yet.
  expect(leadOf(m(1, 1, who('b.com', 5), who('a.com', 20)), 12, told)).toBe('Younger than you, 1 of 3 already has');
  expect(leadOf(m(1, 0, who('b.com', 5)), 12, [told[1]!])).toBe('Younger than you, Bb already has');
  expect(leadOf(m(0, 2, who('a.com', 15), who('c.com', 20)), 12, told)).toBe(
    'Within a year from your age, 2 of 3 made',
  );
});

test('the job for the AI names the pages to open, and forbids copying and making things up', () => {
  const m: RewindMove = {
    kind: 'compare',
    name: 'Pages against rivals',
    line: 'pages that compare them with others',
    asks: 'Which one is better?',
    yours: null,
    had: 1,
    soon: 0,
    who: [
      {
        host: 'contoso.com',
        name: 'Contoso',
        age: 2,
        at: '2023-04',
        pages: 3,
        eg: ['https://contoso.com/contoso-vs-bill'],
      },
    ],
  };
  const text = rewindAsk('mine.com', 4, m);
  expect(text).toContain(
    'contoso.com (seen by Apr 2023, when it was 2 months old): https://contoso.com/contoso-vs-bill',
  );
  expect(text).toContain('First tell me if this fits');
  expect(text).toContain('Never copy their words');
  expect(rewindAsk('mine.com', 4, { ...m, yours: 1 })).toContain("Don't start a second one");
});
