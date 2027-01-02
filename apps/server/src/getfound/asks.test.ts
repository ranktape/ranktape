import { expect, test } from 'bun:test';
import { createSite } from '../db/app';
import { A_DAY, askView, noteAsked, whatCame, worthAsking } from './asks';
import type { MapPage, Stage } from './pages';

const DAY = 86_400_000;
const NOW = 100 * DAY;
const page = (path: string, stage: Stage | null, more: Partial<MapPage> = {}): MapPage => ({
  path,
  by: ['links'],
  people: 0,
  since: 1,
  is: 'ok',
  at: NOW,
  ...(stage ? { google: { stage, said: '', asked: NOW - DAY, read: null } } : {}),
  ...more,
});
const paths = (l: Array<{ path: string }>) => l.map((p) => p.path);

test('a page is worth asking for when nothing stands in its way and Google hasn’t seen it as it is now', () => {
  const read = (path: string, changed: number | undefined) =>
    page(path, 'read', { changed, google: { stage: 'read', said: '', asked: NOW, read: NOW - 5 * DAY } });
  const pages = [
    page('/kept', 'kept'),
    page('/new', 'unknown'),
    page('/known', 'known', { people: 9 }),
    page('/blocked', 'stopped'),
    page('/never-asked-about', null),
    page('/broken', 'known', { is: 'broken' }),
    read('/put-aside', undefined),
    read('/put-aside-and-old', NOW - 9 * DAY),
    read('/written-again', NOW - DAY),
  ];
  expect(paths(worthAsking(pages, {}, NOW)).sort()).toEqual(['/known', '/new', '/written-again']);
});

test('home first, then what people open, then the newest; ten a day, and none twice in two weeks', () => {
  const many = Array.from({ length: 30 }, (_, i) => page(`/p${i}`, 'known', { people: i }));
  const pages = [...many, page('/', 'known')];
  const first = paths(worthAsking(pages, {}, NOW));
  expect(first).toHaveLength(A_DAY);
  expect(first.slice(0, 3)).toEqual(['/', '/p29', '/p28']);
  // Three asked for an hour ago: seven are left today, and not those three.
  const asked = { '/': NOW - 3_600_000, '/p29': NOW - 3_600_000, '/p28': NOW - 3_600_000 };
  const rest = paths(worthAsking(pages, asked, NOW));
  expect(rest).toHaveLength(A_DAY - 3);
  expect(rest).not.toContain('/');
  // Tomorrow there are ten again, still without them; two weeks on they may come back.
  expect(worthAsking(pages, asked, NOW + DAY)).toHaveLength(A_DAY);
  expect(paths(worthAsking(pages, asked, NOW + DAY))).not.toContain('/');
  expect(paths(worthAsking(pages, asked, NOW + 15 * DAY))[0]).toBe('/');
});

test('what came of it: Google came after the press, not before it, and whether the page is in', () => {
  const g = (stage: Stage, read: number | null) => ({ google: { stage, said: '', asked: NOW, read } });
  const pages = [
    page('/in', null, g('kept', NOW - DAY)),
    page('/came', null, g('read', NOW - 2 * DAY)),
    page('/before', null, g('known', NOW - 9 * DAY)),
    page('/quiet', null, g('unknown', null)),
  ];
  const asked = {
    '/in': NOW - 2 * DAY,
    '/came': NOW - 3 * DAY,
    '/before': NOW - 4 * DAY,
    '/quiet': NOW - 5 * DAY,
    '/taken-down': NOW - DAY,
    '/long-ago': NOW - 40 * DAY,
  };
  expect(whatCame(pages, asked, NOW)).toEqual([
    { path: '/in', at: NOW - 2 * DAY, came: DAY, stage: 'kept' },
    { path: '/came', at: NOW - 3 * DAY, came: DAY, stage: 'read' },
    { path: '/before', at: NOW - 4 * DAY, came: null, stage: 'known' },
    { path: '/quiet', at: NOW - 5 * DAY, came: null, stage: 'unknown' },
  ]);
});

test('each one opens Google on that very page, and a press is remembered', async () => {
  const site = await createSite({ domain: `asks-${Date.now().toString(36)}.example` });
  const pages = [page('/a b', 'known'), page('/c', 'unknown')];
  const v = await askView(site, pages, `sc-domain:${site.domain}`, `https://${site.domain}`, NOW);
  expect(v.now[0]!.href).toBe(
    `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(`sc-domain:${site.domain}`)}&id=${encodeURIComponent(`https://${site.domain}${v.now[0]!.path}`)}`,
  );
  // Two presses at the same moment are both kept.
  await Promise.all([noteAsked(site, '/a b', NOW), noteAsked(site, '/c', NOW)]);
  const after = await askView(site, pages, `sc-domain:${site.domain}`, `https://${site.domain}`, NOW);
  expect(after.now).toEqual([]);
  expect(paths(after.asked).sort()).toEqual(['/a b', '/c']);
});
