import { describe, expect, test } from 'bun:test';
import { tabText } from './tab';

describe('the name on the browser tab', () => {
  test('says where you are, and nothing else, when there is no news', () => {
    expect(tabText('Dashboard · acme.com · RankTape', '', 0)).toBe('Dashboard · acme.com · RankTape');
    expect(tabText('Dashboard · acme.com · RankTape', 'left over', 0)).toBe('Dashboard · acme.com · RankTape');
  });
  test('puts the news first, where a narrow tab still shows it', () => {
    expect(tabText('Dashboard · acme.com · RankTape', '$29 sale', 1)).toBe(
      '$29 sale · Dashboard · acme.com · RankTape',
    );
    expect(tabText('Dashboard · acme.com · RankTape', 'ChatGPT sent someone', 3)).toBe(
      '(3) ChatGPT sent someone · Dashboard · acme.com · RankTape',
    );
    expect(tabText('Live · acme.com · RankTape', '$29 sale', 250)).toBe('(99+) $29 sale · Live · acme.com · RankTape');
  });
});
