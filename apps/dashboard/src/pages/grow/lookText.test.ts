import { expect, test } from 'bun:test';
import { bits, blocks } from './lookText';

const REAL = `**ClipFen** is a desktop productivity app that lets you save and reuse multiple copied items.

![7 simple macOS Apps | by Folutile \\| Medium](https://images.openai.com/static-rsc-4/FAL_c?purpose=fullsize)

### What ClipFen does

- **10 clipboard slots\\:** Save different items using number-key shortcuts.
  - Nested

---

**1\\. Maccy** (Best free)

[Download Maccy](https://maccy.app/)

| App | Price |
| --- | --- |
| Clip-Fen | $9 |`;

test('an answer becomes headings, lines and links; the owner’s name is found in every spelling; pictures are left out', () => {
  const b = blocks(REAL, ['ClipFen', 'Clip Fen']);
  expect(b.map((x) => x.is)).toEqual(['text', 'head', 'item', 'item', 'text', 'text', 'row', 'row']);
  expect(b[0]!.bits.slice(0, 2)).toEqual([
    { text: 'ClipFen', bold: true, you: true },
    { text: ' is a desktop productivity app that lets you save and reuse multiple copied items.' },
  ]);
  expect(b[1]!.bits.map((x) => x.text).join('')).toBe('What ClipFen does');
  expect(b[2]!.bits[0]).toEqual({ text: '10 clipboard slots:', bold: true });
  expect(b[3]!.deep).toBe(1);
  expect(b[4]!.bits[0]).toEqual({ text: '1. Maccy', bold: true });
  expect(b[5]!.bits).toEqual([{ text: 'Download Maccy', href: 'https://maccy.app/' }]);
  expect(b[7]!.cells![0]).toEqual([{ text: 'Clip-Fen', you: true }]);
  expect(JSON.stringify(b)).not.toContain('openai');
});

test('a name inside another word isn’t the owner, and nothing from outside can be more than text or a web link', () => {
  expect(
    bits('Search with Arc', ['Arc'])
      .filter((x) => x.you)
      .map((x) => x.text),
  ).toEqual(['Arc']);
  expect(bits('Search archives', ['Arc']).some((x) => x.you)).toBe(false);
  expect(bits('<img src=x onerror=alert(1)> [press](javascript:alert(1))', [])).toEqual([
    { text: '<img src=x onerror=alert(1)> [press](javascript:alert(1))' },
  ]);
});
