import { describe, expect, test } from 'bun:test';
import { brandWords, intentOf, pickMoments, weighIntent, writeStory, zScore, type IntentEvidence } from './stories';

const clip = brandWords({ name: 'ClipFen', domain: 'clipfen.com' });

describe('what a search or a button is about', () => {
  test('the price, comparing, starting, help and learning are read from plain words', () => {
    expect(intentOf('clipfen pricing', clip)).toBe('price');
    expect(intentOf('is clipfen free', clip)).toBe('price');
    expect(intentOf('Maccy vs Paste')).toBe('compare');
    expect(intentOf('best clipboard manager for mac')).toBe('compare');
    expect(intentOf('Paste alternative')).toBe('compare');
    expect(intentOf('Download for Mac')).toBe('start');
    expect(intentOf('Get started')).toBe('start');
    expect(intentOf('how to clear clipboard history on mac')).toBe('help');
    expect(intentOf('what is a clipboard manager')).toBe('learn');
  });

  test('the name alone means they were looking for this product; the name with a word means the word', () => {
    expect(clip).toEqual(['clipfen']);
    expect(intentOf('clipfen', clip)).toBe('brand');
    expect(intentOf('Clip Fen app', clip)).toBe('brand');
    expect(intentOf('clipfen download', clip)).toBe('start');
    expect(intentOf('clipboard manager', clip)).toBeNull();
    // A name too short to tell apart from other words is never taken as the name.
    expect(brandWords({ name: 'X', domain: 'x.ai' })).toEqual([]);
  });

  test('words inside other words do not count', () => {
    expect(intentOf('Topaz photo')).toBeNull();
    expect(intentOf('freedom')).toBeNull();
  });
});

describe('weighing it into one answer', () => {
  test('searches count by their clicks and buttons by the people who pressed them; the strongest is shown first', () => {
    const e: IntentEvidence[] = [
      { text: 'clipfen price', from: 'search', n: 30 },
      { text: 'Monthly plan', from: 'click', n: 25 },
      { text: 'Download', from: 'click', n: 10 },
      { text: 'clipfen', from: 'search', n: 5 },
      { text: 'Lorem', from: 'click', n: 400 },
    ];
    const got = weighIntent(e, clip)!;
    expect(got.kind).toBe('price');
    // 55 of the 70 we can read; the 400 presses on words that say nothing are left out, not counted against.
    expect(got.share).toBe(0.79);
    expect(got.people).toBe(70);
    expect(got.sure).toBe('clear');
    expect(got.why.map((w) => w.text)).toEqual(['clipfen price', 'Monthly plan']);
  });

  test('few people, or no clear winner, is "mixed"; nothing readable is no answer', () => {
    expect(weighIntent([{ text: 'pricing', from: 'click', n: 8 }])!.sure).toBe('mixed');
    const split = weighIntent([
      { text: 'pricing', from: 'click', n: 40 },
      { text: 'how to install', from: 'search', n: 35 },
      { text: 'vs paste', from: 'search', n: 30 },
    ])!;
    expect([split.kind, split.sure]).toEqual(['price', 'mixed']);
    expect(weighIntent([{ text: 'Lorem ipsum', from: 'click', n: 99 }])).toBeNull();
    expect(weighIntent([])).toBeNull();
  });
});

describe('the moment that brings people back', () => {
  test('a first-day action people who return did far more often is found, with its numbers in the sentence', () => {
    // 1,000 new people, 200 came back. 120 opened /download on day one and 72 of them came back (60%),
    // against 128 of the other 880 (15%): 4 times as often, far past luck.
    const got = pickMoments([{ act: 'page:/download', did: 120, didBack: 72 }], 1000, 200);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'page', name: '/download', rest: 880, restBack: 128, times: 4.1 });
    expect(got[0]!.sentence).toBe(
      'People who open /download on their first day come back 4.1 times as often (60% against 15%).',
    );
    const ev = pickMoments([{ act: 'event:Copied item', did: 300, didBack: 150 }], 1000, 200);
    expect(ev[0]!.sentence).toStartWith(
      'People who do “Copied item” on their first day come back 7 times as often (50% against 7%)',
    );
  });

  test('a difference that luck could make, a small one, or one with too few people is not a moment', () => {
    // 36 of 120 against 164 of 880: 1.6 times as often, but z is about 2.9, under the bar for 200 tries.
    expect(zScore(36, 120, 164, 880)).toBeGreaterThan(2.5);
    expect(zScore(36, 120, 164, 880)).toBeLessThan(3.5);
    expect(pickMoments([{ act: 'page:/pricing', did: 120, didBack: 36 }], 1000, 200)).toEqual([]);
    // Sure, but small: 1.35 times as often.
    expect(pickMoments([{ act: 'page:/blog', did: 500, didBack: 115 }], 1000, 200)).toEqual([]);
    // Too few people did it.
    expect(pickMoments([{ act: 'page:/x', did: 20, didBack: 20 }], 1000, 200)).toEqual([]);
    // Everybody did it: nobody left to compare with.
    expect(pickMoments([{ act: 'page:/', did: 990, didBack: 200 }], 1000, 200)).toEqual([]);
  });

  test('the home page is never the moment, and at most three are shown, strongest first', () => {
    const rows = [
      { act: 'page:/', did: 400, didBack: 190 },
      { act: 'page:/a', did: 100, didBack: 60 },
      { act: 'page:/b', did: 100, didBack: 80 },
      { act: 'page:/c', did: 100, didBack: 70 },
      { act: 'page:/d', did: 100, didBack: 65 },
    ];
    expect(pickMoments(rows, 2000, 300, ['page:/']).map((m) => m.name)).toEqual(['/b', '/c', '/d']);
  });
});

describe('the paragraph', () => {
  test('says who came, for what, from which words, and what got in the way', () => {
    const intent = weighIntent([{ text: 'clipfen price', from: 'search', n: 30 }], clip);
    const text = writeStory('/pricing', 412, intent, {
      title: 'Angry clicks',
      stat: '2.1×',
      statLabel: 'more likely to leave',
      mind: 'They expected the plan names to open something.',
      fix: '',
      people: 40,
    });
    expect(text).toBe(
      'Most of the 412 people on /pricing came to check the price (100% of what we can read, from searches like “clipfen price”). What got in the way: angry clicks (2.1× more likely to leave). They expected the plan names to open something.',
    );
  });

  test('when we cannot tell, it says so instead of guessing', () => {
    expect(writeStory('/', 1, null, null)).toBe(
      '1 person opened /. Nothing they searched or pressed says yet what they came for. Nothing stands out as getting in their way.',
    );
    const mixed = weighIntent([{ text: 'pricing', from: 'click', n: 5 }]);
    expect(writeStory('/', 9, mixed, null)).toStartWith(
      'The 9 people on / came for mixed reasons; the most common was the price (100% of what we can read).',
    );
  });
});
