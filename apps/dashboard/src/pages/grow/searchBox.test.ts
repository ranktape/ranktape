import { expect, test } from 'bun:test';
import { boxOf, googleOffers, placeOf } from './searchBox';

const only = (suggested: Record<string, string[]>) => ({ suggested });

test('the box on the screen is one that offers you, Google first', () => {
  const both = boxOf(only({ google: ['clipfen app', 'clipton'], bing: ['clipfen'] }), 'Clipfen');
  expect(both).toEqual({ engine: 'google', name: 'Google', offers: ['clipfen app', 'clipton'], you: 'clipfen app' });
  // Google offers somebody else, Bing offers you: the list with you in it, under Bing's own name.
  const bing = boxOf(only({ google: ['clipton', 'clip fen seconds'], bing: ['clipton', 'clipfen'] }), 'Clipfen');
  expect(bing).toEqual({ engine: 'bing', name: 'Bing', offers: ['clipton', 'clipfen'], you: 'clipfen' });
  // Nobody offers you: Google's list if it has one, else the first that has.
  expect(boxOf(only({ google: ['clipton'], bing: ['clip on'] }), 'Clipfen')).toMatchObject({
    engine: 'google',
    you: null,
  });
  expect(boxOf(only({ google: [], bing: ['clip on'] }), 'Clipfen')).toMatchObject({ engine: 'bing', you: null });
  expect(boxOf(only({ google: [] }), 'Clipfen')).toBeNull();
});

test('the offer that is you is always among the five shown', () => {
  const box = boxOf(
    only({ google: ['clip a', 'clip b', 'clip c', 'clip d', 'clip e', 'clip f', 'clipfen'] }),
    'Clipfen',
  );
  expect(box?.offers).toEqual(['clip a', 'clip b', 'clip c', 'clip d', 'clipfen']);
});

test('what Google offers is only ever what Google answered', () => {
  // Only Bing knows the name. The tile says "Google offers", so it must not say "Your name".
  expect(googleOffers({ exact: only({ google: [], bing: ['clipfen'] }), instead: null }, 'Clipfen')).toBe('Nothing');
  expect(googleOffers({ exact: only({ google: ['clipton'], bing: ['clipfen'] }), instead: 'clipton' }, 'Clipfen')).toBe(
    '"clipton"',
  );
  expect(googleOffers({ exact: only({ google: ['clipfen'] }), instead: null }, 'Clipfen')).toBe('Your name');
  // Google said nothing at all: that isn't "nothing offered".
  expect(googleOffers({ exact: only({ bing: ['clipfen'] }), instead: null }, 'Clipfen')).toBe('–');
  expect(googleOffers({ exact: null, instead: null }, 'Clipfen')).toBe('–');
});

test('the words under the box name the engine and the country it was asked in', () => {
  const of = (engine: string) => boxOf(only({ [engine]: ['clipfen'] }), 'Clipfen');
  expect(placeOf(of('google'), 'India')).toBe('Google India');
  expect(placeOf(of('bing'), 'India')).toBe('Bing India');
  expect(placeOf(of('duckduckgo'), 'India')).toBe('DuckDuckGo');
  expect(placeOf(null, 'India')).toBe('Google India');
  expect(placeOf(null, '')).toBe('Google');
});
