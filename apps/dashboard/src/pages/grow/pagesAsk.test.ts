import { describe, expect, test } from 'bun:test';
import { askForOne, askForSeveral, FITS, runnable } from './pagesAsk';
import type { PageSaid } from './trafficTypes';

const CLI = 'npx --yes https://app.example/cli/ranktape.tgz';
const page = (n: number, o: Partial<PageSaid> = {}): PageSaid => ({
  page: `/blog/a-long-address-for-page-number-${n}`,
  stage: 'close',
  why: `On page two for “a fairly long search that people type number ${n}”: place 14, shown 220 times. Its title doesn't say that search.`,
  next: 'Say the search in the title and the first lines, and cover what the top pages cover.',
  who: 'ai',
  tool: `grow brief "a fairly long search that people type number ${n}" --page /blog/a-long-address-for-page-number-${n}`,
  fromAi: 0,
  aiReads: null,
  aiReaders: [],
  ...o,
});

describe('the request an owner hands to their AI from "Where pages stop"', () => {
  test('one page: the reason, the move, the two commands under their real name, and the rules', () => {
    const text = askForOne('acme.example', CLI, page(1));
    expect(text).toStartWith('On acme.example, the page /blog/a-long-address-for-page-number-1: On page two for');
    expect(text).toContain(`\`${CLI} grow page /blog/a-long-address-for-page-number-1\``);
    expect(text).toContain(
      `Then \`${CLI} grow brief "a fairly long search that people type number 1" --page /blog/a-long-address-for-page-number-1\`.`,
    );
    expect(text).toContain(`\`${CLI} deploy --message`);
    expect(text).toContain('Keep my design: on pages that exist, change only words');
    expect(text).not.toContain('`ranktape ');
  });

  test("several pages: as many as fit on an AI's list, never without the rules, and it says how many were left out", () => {
    const many = Array.from({ length: 40 }, (_, i) => page(i + 1));
    const text = askForSeveral('acme.example', CLI, many);
    expect(text.length).toBeLessThanOrEqual(FITS);
    const listed = text.split('\n').filter((l) => l.startsWith('- /blog/')).length;
    expect(listed).toBeGreaterThan(3);
    expect(listed).toBeLessThan(25);
    expect(text).toContain(`(the first ${listed} of 40, most to win first)`);
    expect(text).toContain('- /blog/a-long-address-for-page-number-1:');
    expect(text).toContain('Keep my design: on pages that exist, change only words');
    expect(text).toEndWith('RankTape reads the pages again and shows what moved.');
  });

  test('a short list goes whole, pages with nothing to do are left out, and one page reads as one', () => {
    const few = [page(1), page(2, { who: 'none', stage: 'working' }), page(3)];
    const text = askForSeveral('acme.example', CLI, few);
    expect(text).toContain('these 2 pages each have something measured to fix:');
    expect(text).not.toContain('number-2');
    const one = askForSeveral('acme.example', CLI, [page(1)]);
    expect(one).toContain('this page has something measured to fix:');
    expect(one).toContain(`Start with \`${CLI} grow page /blog/a-long-address-for-page-number-1\``);
  });

  test('only a command is renamed, never the word in a sentence', () => {
    expect(runnable('Run `ranktape grow pages`. ranktape is the name.', CLI)).toBe(
      `Run \`${CLI} grow pages\`. ranktape is the name.`,
    );
  });
});
