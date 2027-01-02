import { expect, test } from 'bun:test';
import {
  aiSays,
  googleSays,
  ladder,
  ladderSays,
  lookPrompt,
  metOn,
  openReal,
  overviewSays,
  sitesSay,
  waySays,
  type GoogleSide,
  type Look,
} from './lookSay';

const look: Look = {
  query: 'gst invoice app',
  at: Date.UTC(2026, 11, 28),
  google: {
    state: 'here',
    side: {
      at: 1,
      place: 4,
      results: [
        { place: 1, url: 'https://a.example/', host: 'a.example', title: 'A', text: '', who: null, kind: 'app' },
        { place: 4, url: '', host: 'mine.example', title: 'Mine', text: '', who: 'you', kind: 'app' },
      ],
    },
  },
  ai: {
    state: 'here',
    side: {
      at: 1,
      text: '',
      named: false,
      position: null,
      others: ['A', 'B'],
      sources: [{ url: 'https://l.example/best', host: 'l.example', title: 'Best', who: null, kind: 'list' }],
      searches: ['best gst invoice app 2026'],
      read: 12,
      readYou: 'https://mine.example/gst',
    },
  },
  ways: [
    { do: 'better', page: 'https://mine.example/', place: 4 },
    { do: 'be-named', page: 'https://mine.example/gst' },
    { do: 'be-on', url: 'https://l.example/best', host: 'l.example', title: 'Best', kind: 'list', both: true },
  ],
};

test('each place says where the owner stands, in a word or two', () => {
  expect(googleSays({ at: 1, place: 4, results: [] })).toEqual({ text: '#4', good: true });
  const said = (answer: GoogleSide['answer']) => overviewSays({ at: 1, place: 4, results: [], answer }).text;
  expect([
    said(null),
    said({ text: '', sources: [], named: true }),
    said({ text: '', sources: [], named: false }),
  ]).toEqual(['No AI answer', 'Names you', 'Not named']);
  expect(googleSays({ at: 1, place: null, results: [] }).good).toBe(false);
  const a = {
    at: 1,
    text: '',
    named: true,
    position: 2,
    others: [],
    sources: [],
    searches: null,
    read: 0,
    readYou: null,
  };
  expect([1, 2, 3, 11, null].map((position) => aiSays({ ...a, position }).text)).toEqual([
    'Names you',
    'Names you 2nd',
    'Names you 3rd',
    'Names you 11th',
    'Names you',
  ]);
});

test('the job for the AI holds both pages, every step in order, and never lets it post', () => {
  const p = lookPrompt('mine.example', 'npx ranktape', look);
  for (const has of [
    '“gst invoice app”',
    '4. Mine (mine.example)  <- us',
    'does not name us. It names A, B',
    '“best gst invoice app 2026”',
    '1. Improve https://mine.example/, now #4',
    'npx ranktape blind https://mine.example/gst "gst invoice app"',
    "Don't post or send anything",
    "don't deploy",
  ])
    expect(p).toContain(has);
  expect(waySays(look.ways[2]!, true)).toEqual({
    what: 'Get onto l.example',
    why: 'It is a list of products, on Google’s first page and read by ChatGPT.',
  });
});

test('the ladder: who stands above the owner’s own height, and nothing when nobody was weighed', () => {
  const step = (place: number, host: string, strength: number | null, who: 'you' | null = null) => ({
    place,
    url: '',
    host,
    title: '',
    text: '',
    who,
    kind: 'app' as const,
    strength,
  });
  const g: GoogleSide = {
    at: 1,
    place: 2,
    you: 20,
    results: [
      step(1, 'big.example', 60),
      step(2, 'mine.example', 20, 'you'),
      step(3, 'small.example', 12),
      step(4, 'new.example', null),
    ],
  };
  const l = ladder(g)!;
  expect(l.steps.map((x) => x.is)).toEqual(['over', 'you', 'under', 'under']);
  expect(ladderSays(l)).toBe('You match 2 of 3 for strength');
  expect(ladderSays(ladder({ ...g, you: 5, results: g.results.slice(0, 2) })!)).toBe('Everybody else here is stronger');
  // A website the map hasn't met yet is new, not strong: it stands at the bottom.
  expect(ladder({ ...g, you: null })!.you).toBe(0);
  expect(ladder({ at: 1, place: 2, results: g.results })).toBeNull();
  expect(ladder({ ...g, results: g.results.map((r) => ({ ...r, strength: null })) })).toBeNull();
});

test('the real page opens for the same words, from the same country, and never with others', () => {
  expect(openReal('Google', 'gst & invoice', { country: 'IN', language: 'en' })).toBe(
    'https://www.google.com/search?q=gst+%26+invoice&gl=in&hl=en&nfpr=1',
  );
  expect(openReal('ChatGPT', 'gst invoice')).toBe('https://chatgpt.com/?q=gst+invoice');
});

test('a plan and easier searches go into the job, with how many websites have the page', () => {
  const p = lookPrompt('mine.example', 'npx ranktape', {
    ...look,
    from: { country: 'IN', name: 'India', language: 'en' },
    near: [
      { search: 'gst app for tutors', sites: 4 },
      { search: 'gst app', sites: 120 },
      { search: 'gst for vets', sites: 0 },
    ],
    plan: {
      state: 'here',
      side: {
        at: 1,
        page: null,
        address: '/gst-invoice-app',
        title: 'GST invoice app',
        first: '',
        parts: ['What it costs'],
        bring: ['Your price'],
        by: 'ai',
      },
    },
  });
  for (const has of [
    ', from India.',
    'new, at /gst-invoice-app',
    '- What it costs',
    'Ask me for: Your price.',
    '- gst app for tutors (4)',
    '- gst for vets (two at the most)',
  ])
    expect(p).toContain(has);
  expect(p).not.toContain('gst app (120)');
  expect([sitesSay(null), sitesSay(0), sitesSay(4), sitesSay(120)]).toEqual([
    '',
    'almost nobody',
    '4 websites',
    '120+ websites',
  ]);
  expect(metOn(look, 'l.example')).toEqual(['ChatGPT']);
});
