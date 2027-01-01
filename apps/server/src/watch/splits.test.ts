import { expect, test } from 'bun:test';
import { splitOf } from './watch';

test('each split gets its own rows, the most viewed first, as many as asked', () => {
  const row = (g: number, device: string, source: string, lang: string, views: number, exits: number) => ({
    g,
    device,
    source,
    lang,
    views,
    exits,
  });
  const rows = [
    row(3, 'desktop', '', '', 40, 10),
    row(3, 'mobile', '', '', 90, 50),
    row(5, '', 'Google', '', 70, 20),
    row(5, '', 'Reddit', '', 30, 25),
    row(5, '', 'ChatGPT', '', 50, 5),
    row(6, '', '', 'en', 120, 55),
    row(6, '', '', 'de', 10, 5),
  ];
  expect(splitOf(rows, 'device', 5)).toEqual([
    { name: 'mobile', views: 90, exits: 50 },
    { name: 'desktop', views: 40, exits: 10 },
  ]);
  expect(splitOf(rows, 'source', 2)).toEqual([
    { name: 'Google', views: 70, exits: 20 },
    { name: 'ChatGPT', views: 50, exits: 5 },
  ]);
  expect(splitOf(rows, 'lang', 12).map((r) => r.name)).toEqual(['en', 'de']);
  expect(
    splitOf(
      [
        {
          ...row(3, 'tablet', '', '', 0, 0),
          views: '7' as unknown as number,
          exits: '2' as unknown as number,
          g: '3' as unknown as number,
        },
      ],
      'device',
      5,
    ),
  ).toEqual([{ name: 'tablet', views: 7, exits: 2 }]);
});
