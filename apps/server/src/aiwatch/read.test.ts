import { describe, expect, test } from 'bun:test';
import { firstAt, listedNames, readAnswer } from './read';
import { aiAppOf as appOf, answersByApp } from '@ranktape/engine';
import { ENGINE_LABEL, watchedLabel } from './answers';

const who = { names: ['ClipFen'], domain: 'clipfen.com', rivals: ['Maccy', 'Paste', 'Raycast'] };

const LIST = `Here are the best clipboard managers for Mac in 2026:

1. **Maccy** – free and open source, very fast.
2. **Paste** — a paid app with iCloud sync.
3. **ClipFen**: native, keeps 10 items, no subscription.
4. **[Raycast](https://raycast.com)** (its clipboard history is built in)

### Quick comparison
- **Pricing**: Maccy is free.

If you want the simplest one, I'd recommend Maccy.`;

describe('reading an answer', () => {
  test('a numbered list: named third, not the pick, with the others in order', () => {
    const r = readAnswer(
      { markdown: LIST, sources: [{ url: 'https://maccy.app/' }, { url: 'https://clipfen.com/' }], brands: [] },
      who,
    );
    expect(r).toEqual({
      named: true,
      recommended: false,
      position: 3,
      others: ['Maccy', 'Paste', 'Raycast'],
      sources: ['https://maccy.app/', 'https://clipfen.com/'],
    });
  });

  test('first of several is the pick; a sentence that recommends it is too', () => {
    const first = readAnswer(
      { markdown: '1. **ClipFen** – native.\n2. **Maccy** – free.', sources: [], brands: [] },
      who,
    );
    expect([first.position, first.recommended]).toEqual([1, true]);
    const said = readAnswer(
      { markdown: 'Maccy and Paste are popular. For a native app I would recommend ClipFen.', sources: [], brands: [] },
      who,
    );
    expect([said.named, said.position, said.recommended]).toEqual([true, 3, true]);
  });

  test("left out: not named, no place, and a page of ours that was only cited doesn't count as named", () => {
    const r = readAnswer(
      { markdown: '1. **Maccy**\n2. **Paste**', sources: [{ url: 'https://clipfen.com/blog/x' }], brands: [] },
      who,
    );
    expect([r.named, r.position, r.recommended, r.others]).toEqual([false, null, false, ['Maccy', 'Paste']]);
  });

  test("the supplier's own brand list counts, in the order the text says them, written any way", () => {
    const r = readAnswer(
      {
        markdown: 'People like Clip-Fen for speed, and Alfred for workflows.',
        sources: [],
        brands: ['Alfred', 'ClipFen'],
      },
      { ...who, rivals: [] },
    );
    expect([r.named, r.position, r.others]).toEqual([true, 1, ['Alfred']]);
  });

  test('a short name inside a longer word is not a mention', () => {
    expect(firstAt('Search for a fast app', 'Arc')).toBe(-1);
    expect(firstAt('Try Arc, it is fast', 'Arc')).toBe(4);
    expect(firstAt('ClipFen is good', 'Clip Fen')).toBe(0);
  });

  test('headings like Pricing or Conclusion are not products, and long sentences are not names', () => {
    expect(listedNames(LIST)).toEqual(['Maccy', 'Paste', 'ClipFen', 'Raycast']);
    expect(listedNames('## Conclusion\n- **This is a whole sentence about apps**\n### 2. Alfred')).toEqual(['Alfred']);
  });
});

describe('which app an answer came from', () => {
  test("ours and the owner's own land in the same row", () => {
    expect((Object.keys(ENGINE_LABEL) as Array<keyof typeof ENGINE_LABEL>).map((e) => appOf(watchedLabel(e)))).toEqual([
      'ChatGPT',
      'Gemini',
      'Google AI Mode',
    ]);
    expect(
      [
        'Claude with web search',
        'chatgpt 5.5 search',
        'Codex',
        'Gemini CLI',
        'Google AI Overview',
        'perplexity.ai',
      ].map(appOf),
    ).toEqual(['Claude', 'ChatGPT', 'ChatGPT', 'Gemini', 'Google AI Overviews', 'Perplexity']);
  });
  test('counted by app, the one asked most first', () => {
    const a = (engine: string, named: boolean) => ({ engine, named });
    expect(
      answersByApp([
        a('Claude with web search', true),
        a(watchedLabel('chatgpt'), true),
        a('ChatGPT', false),
        a(watchedLabel('gemini'), false),
      ]),
    ).toEqual([
      { name: 'ChatGPT', asked: 2, n: 1 },
      { name: 'Claude', asked: 1, n: 1 },
      { name: 'Gemini', asked: 1, n: 0 },
    ]);
  });
  test('one we never heard of keeps its own name, kept short', () => {
    expect([appOf('Kagi  Assistant'), appOf('x'.repeat(90)), appOf('  ')]).toEqual([
      'Kagi Assistant',
      'x'.repeat(24),
      'Another AI',
    ]);
  });
});
