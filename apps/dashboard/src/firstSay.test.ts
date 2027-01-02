import { expect, test } from 'bun:test';
import type { Note } from '@ranktape/engine';
import {
  doorsNote,
  homeNote,
  kindNote,
  nameNote,
  pagesNote,
  rivalsNote,
  searchesNote,
  wordsNote,
} from '../../../packages/engine/src/notes';
import { placeNote } from '../../server/src/grow/first';
import { firstSay } from './firstSay';

/**
 * Every sentence the engine can print, made by the engine itself: a new or changed one is found here, not by
 * a customer.
 */
const page = (over: object = {}) => ({
  h1: ['Invoices that get paid'],
  title: 'Acme',
  description: '',
  subhead: '',
  robots: '',
  xRobots: '',
  ms: 420,
  finalUrl: 'https://acme.example/',
  canonical: null,
  text: '',
  words: 900,
  unseen: false,
  ...over,
});
const crawl = (over: object = {}) =>
  ({
    home: page(),
    homeStatus: 200,
    homeMs: 420,
    homeHeaders: {},
    homeHtml: '<p>x</p>',
    host: 'acme.example',
    challenged: false,
    pages: [1, 2],
    broken: [],
    sitemap: { found: true, urls: [1, 2, 3] },
    ...over,
  }) as never;
const bot = (company: string, over: object = {}) => ({
  bot: { company, label: company, purpose: 'answers' },
  allowed: true,
  refused: false,
  thin: false,
  status: 200,
  ...over,
});

test('each sentence the engine prints has a short form, and none is said whole by mistake', () => {
  const notes: Array<Note | null> = [
    homeNote(crawl()),
    homeNote(crawl({ challenged: true })),
    homeNote(crawl({ home: null, homeStatus: 503 })),
    homeNote(crawl({ home: null, homeStatus: null })),
    homeNote(crawl({ home: page({ robots: 'noindex' }) })),
    homeNote(crawl({ home: page({ h1: [] }) })),
    homeNote(crawl({ home: page({ h1: [], title: '' }) })),
    homeNote(crawl({ home: page({ h1: [], unseen: true }) })),
    homeNote(crawl({ home: page({ finalUrl: 'https://acme.vercel.app/', canonical: 'https://acme.example/' }) })),
    wordsNote(crawl()),
    wordsNote(crawl({ home: page({ words: 12 }) })),
    wordsNote(crawl({ home: page({ words: 1 }) })),
    wordsNote(crawl({ home: page({ words: 0, unseen: true }), homeCopy: { words: 480 } })),
    wordsNote(crawl({ home: page({ words: 0, unseen: true }), host: 'acme.base44.app' })),
    pagesNote(crawl()),
    pagesNote(crawl({ sitemap: { found: true, urls: [1] } })),
    pagesNote(crawl({ sitemap: { found: false, urls: [] } })),
    pagesNote(crawl({ sitemap: { found: true, urls: [] } })),
    pagesNote(crawl({ broken: [{ url: 'https://acme.example/a' }] })),
    pagesNote(crawl({ broken: [{ url: 'https://acme.example/a' }, { url: 'https://acme.example/b' }] })),
    doorsNote([bot('Google'), bot('OpenAI')] as never),
    doorsNote([bot('Somebody')] as never),
    doorsNote([bot('Google'), bot('OpenAI', { allowed: false })] as never),
    doorsNote([bot('Google'), bot('OpenAI', { thin: true })] as never),
    doorsNote([bot('Google'), bot('OpenAI', { status: null })] as never),
    nameNote('Acme', { typed: 'acme', reachesYou: true, suggested: { google: ['acme app'] } } as never),
    nameNote('Acme', { typed: 'acme', reachesYou: false, leadsTo: 'acne', suggested: { google: ['acne'] } } as never),
    nameNote('Acme', { typed: 'acme', reachesYou: false, leadsTo: null, suggested: { google: ['x'] } } as never),
    kindNote({ text: 'invoice app', from: 'site', also: [] } as never, page() as never),
    kindNote({ text: 'invoice app', from: 'you', also: [] } as never, page() as never),
    kindNote({ text: '', from: 'site', also: [] } as never, page() as never),
    searchesNote({
      keywords: [
        { intent: 'x', fit: 1, page: '/a', demand: 1, text: 'a' },
        { intent: 'x', fit: 1, page: '/b', demand: 1, text: 'b' },
      ],
    } as never),
    searchesNote({
      keywords: [
        { intent: 'x', fit: 1, page: '/a', demand: 1, text: 'a' },
        { intent: 'x', fit: 1, page: null, demand: 1, text: 'b' },
      ],
    } as never),
    searchesNote({ keywords: [{ intent: 'x', fit: 1, page: null, demand: 1, text: 'b' }] } as never),
    searchesNote({
      keywords: [
        { intent: 'x', fit: 1, page: null, demand: 1, text: 'b' },
        { intent: 'x', fit: 1, page: null, demand: 1, text: 'c' },
      ],
    } as never),
    rivalsNote({
      rivals: [
        { from: 'site', name: 'Contoso' },
        { from: 'site', name: 'Northwind' },
      ],
    } as never),
    rivalsNote({ rivals: [{ from: 'search', reached: true, name: 'Contoso' }] } as never),
  ];
  const long = notes.map((n) => {
    expect(n).not.toBeNull();
    const s = firstSay(n!);
    return s.name === n!.says ? n!.says : s.name.length > 36 ? `too long: ${s.name}` : null;
  });
  expect(long.filter(Boolean)).toEqual([]);
  expect(firstSay(notes[0]!)).toMatchObject({
    name: 'Your page opens',
    value: '0.4 s',
    note: expect.stringContaining('Invoices that get paid'),
  });
  expect(notes.map((n) => firstSay(n!)).filter((s) => /^(AI can read|Searches)/.test(s.name))).toEqual([
    { name: 'AI can read you', value: '900 words' },
    { name: 'Searches you answer', value: '2 of 2' },
    { name: 'Searches you answer', value: '1 of 2' },
    { name: 'Searches you answer', value: '0 of 1' },
    { name: 'Searches you answer', value: '0 of 2' },
  ]);
});

test('its place on the web: the number, or that nobody links yet', () => {
  const p = { place: 1_234_567, of: 120_000_000, links: 14, first: null, from: [], others: [] };
  expect(firstSay(placeNote(p as never))).toEqual({ name: 'Your place on the web', value: '#1,234,567' });
  expect(firstSay(placeNote({ ...p, place: null, first: { host: 'a.example', place: 9 } } as never))).toEqual({
    name: 'Nobody links to you yet',
  });
});

test('a sentence it has never seen is said whole', () => {
  expect(firstSay({ id: 'home', tone: 'fact', says: 'Something new.' })).toEqual({ name: 'Something new.' });
});
