import { Scale } from './book';
import { backwards } from './read';

/**
 * A little web of made-up sites, written the way Common Crawl writes its link map, and read the way the real
 * one is.
 */
export const LINKS: Record<string, string[]> = {
  'lists.example': ['rival-a.example', 'rival-b.example', 'other.example'],
  'news.example': ['rival-a.example'],
  'friend.example': ['mine.example', 'rival-a.example'],
  'fan.example': ['mine.example'],
  'tiny.example': ['rival-b.example'],
  'rival-a.example': ['rival-b.example'],
  'mine.example': ['news.example'],
  'other.example': [],
  'rival-b.example': [],
  'blog.rival-news.co.example': ['rival-b.example', 'rival-a.example'],
};
/** Best-connected first. `tiny.example` is on the map and too small to be known by name. */
const RANKS = [
  'news.example',
  'lists.example',
  'friend.example',
  'rival-a.example',
  'blog.rival-news.co.example',
  'mine.example',
  'fan.example',
  'rival-b.example',
  'other.example',
  'tiny.example',
];

/**
 * The scores PageRank gives these sites, worked out until they stand still: what the real files hold for the
 * real web.
 */
export function scores(links = LINKS): Map<string, number> {
  const all = [...new Set([...Object.keys(links), ...Object.values(links).flat()])];
  let now = new Map(all.map((h) => [h, 1 / all.length]));
  for (let round = 0; round < 200; round++) {
    const idle = all.filter((h) => !links[h]?.length).reduce((a, h) => a + now.get(h)!, 0);
    const next = new Map(all.map((h) => [h, (0.15 + 0.85 * idle) / all.length]));
    for (const h of all)
      for (const t of links[h] ?? []) next.set(t, next.get(t)! + (0.85 * now.get(h)!) / links[h]!.length);
    now = next;
  }
  return now;
}

export function web(links = LINKS, ranks = RANKS) {
  const all = [...new Set([...Object.keys(links), ...Object.values(links).flat()])].map(backwards).sort();
  const id = new Map(all.map((n, i) => [n, i]));
  const score = scores(links);
  const place = new Map([...score].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([h], i) => [h, i + 1]));
  const files: Record<string, string> = {
    vertices: all.map((n, i) => `${i}\t${n}\t1\n`).join(''),
    edges: all
      .flatMap((n, i) =>
        (links[backwards(n)] ?? [])
          .map((t) => id.get(backwards(t))!)
          .sort((a, b) => a - b)
          .map((t) => `${i}\t${t}\n`),
      )
      .join(''),
    ranks: `#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\t#n_hosts\n${[...new Set([...ranks.filter((h) => score.has(h)), ...score.keys()])].map((h, i) => `${i + 1}\t9.9E6\t${place.get(h) ?? 1}\t${score.get(h) ?? 0.1}\t${backwards(h)}\t1\n`).join('')}`,
  };
  return files;
}

export const realScale = (): Scale =>
  new Scale(
    [
      [1, 0.01612],
      [2, 0.01374],
      [5, 0.007068],
      [10, 0.004832],
      [30, 0.001062],
      [100, 3.257e-4],
      [300, 8.538e-5],
      [1e3, 2.798e-5],
      [3e3, 8.689e-6],
      [1e4, 3.305e-6],
      [3e4, 1.154e-6],
      [1e5, 2.913e-7],
      [3e5, 9.451e-8],
      [1e6, 3.739e-8],
      [2e6, 1.997e-8],
      [3e6, 1.369e-8],
      [5e6, 9.231e-9],
      [1e7, 6.134e-9],
      [1.5e7, 5.015e-9],
      [2e7, 4.571e-9],
      [3e7, 4.189e-9],
      [4e7, 4.015e-9],
      [5e7, 3.922e-9],
      [6e7, 3.877e-9],
      [7e7, 3.858e-9],
      [8e7, 3.855e-9],
      [126_131_366, 3.8543427486e-9],
    ],
    3.8543427486e-9,
    126_131_366,
  );
