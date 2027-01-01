import { expect, test } from 'bun:test';
import { count, headline, manyPages, nth, saySites, spotPrompt, type Spot } from './spotSay';

const spot: Spot = { search: 'crm for dog trainers', often: 2, sites: 3 };

test('numbers are said the way they are known', () => {
  expect([2_362_232_526, 3_010_000_000, 412_000_000].map(manyPages)).toEqual([
    '2.4 billion',
    '3 billion',
    '412 million',
  ]);
  expect([null, 0, 3, 8, 1500].map(count)).toEqual(['?', '0–2', '3', '8+', '1,500+']);
  expect([0, 3, 8].map(saySites)).toEqual([
    'Two websites at the most have this page.',
    '3 websites have this page.',
    '8+ websites have this page.',
  ]);
  expect([1, 2.4, 3, 4, 11, 12.6, 21, 102].map(nth)).toEqual([
    '1st',
    '2nd',
    '3rd',
    '4th',
    '11th',
    '13th',
    '21st',
    '102nd',
  ]);
});

test('the line over the rows counts both kinds', () => {
  expect(headline({ near: [spot], open: [] })).toBe('1 search with room for you');
  expect(headline({ near: [spot], open: [spot, spot] })).toBe('3 searches with room for you');
  expect(headline({ near: [], open: [] })).toBe('No open spot here');
});

test('the owner’s AI is told why, asked to look first, and kept from making forty of them', () => {
  const p = spotPrompt('acme.example', 'npx ranktape', {
    ...spot,
    also: ['crm for dog training business'],
    paid: true,
    shown: { times: 60, place: 18.2, page: '/pricing' },
  });
  expect(p).toContain('Google showed acme.example for it 60 times in 90 days, in 18th place, with /pricing');
  expect(p).toContain(
    'About 3 websites have made a page for exactly this. Customers like these have paid acme.example before.',
  );
  expect(p).toContain('“crm for dog training business”');
  expect(p).toMatch(
    /Search for it yourself[\s\S]*Ask me three things only I know about dog trainers[\s\S]*this one page only/,
  );
  const bare = spotPrompt('acme.example', 'x', { search: 'crm without login', often: null, sites: 0 });
  expect(bare).toContain('Two websites at the most');
  expect(bare).not.toMatch(/Google showed|Google names|undefined/);
});
