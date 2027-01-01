import { expect, test } from 'bun:test';
import { LENSES } from '@ranktape/shared/src/sift';
import { FIRST, offersFor } from './siftSay';

const first = (t: string) => offersFor(t)[0]?.says;
const all = (t: string) => offersFor(t).map((o) => o.says.join(' + '));

test('one word is a word, and the wish behind it is offered next', () => {
  expect(all('cost')).toEqual(['“cost”', 'Ready to buy']);
  expect(all('free')).toEqual(['“free”', 'Want it free']);
  expect(first('invoice')).toEqual(['“invoice”']);
  expect(all('gst invoice').slice(0, 2)).toEqual(['“gst” + “invoice”', '“gst invoice”']);
});

test('the beginning of a button’s name is the button', () => {
  expect(first('long')).toEqual(['Long questions']);
  expect(first('slip')).toEqual(['Slipping']);
  expect(first('new')).toEqual(['New']);
  expect(first('questions')).toEqual(['Questions']);
  expect(all('rival')).toContain('Say a rival');
});

test('a sentence is read as a sentence, and a formula as a formula', () => {
  expect(first('long questions nobody clicks')).toEqual(['Long questions', 'Shown, never clicked']);
  expect(first('questions about cost on page one')).toEqual(['Questions', '“cost”', 'In the top 10']);
  expect(first('^(\\S+\\s+){7,}\\S+$')).toEqual(['Long questions']);
  expect(first('^(\\S+\\s+){4,}\\S+$')).toEqual(['5 words or more']);
});

test('nothing typed offers nothing, and never the same thing twice', () => {
  expect(offersFor('   ')).toEqual([]);
  for (const t of [
    'a',
    'long',
    'best',
    'price',
    'how to',
    'what is gst',
    'near me',
    'new york hotels',
    '?',
    'page 2',
    'error',
  ]) {
    const o = offersFor(t).map((x) => JSON.stringify(x.says));
    expect(new Set(o).size).toBe(o.length);
    expect(o.length).toBeLessThanOrEqual(4);
  }
});

test('the first buttons are real ones', () => {
  for (const id of FIRST) expect(LENSES.some((l) => l.id === id)).toBe(true);
});
