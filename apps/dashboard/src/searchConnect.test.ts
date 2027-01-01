import { describe, expect, test } from 'bun:test';
import { broughtMessage, connectMessage } from './searchConnect';

describe('coming back from Google', () => {
  test('a failure says why in plain words, when the server knows', () => {
    expect(connectMessage('gsc-failed', 'slow')).toEqual([
      'Could not read your Search Console properties: Google took too long to answer. Try again in a minute.',
      'bad',
    ]);
    expect(connectMessage('gsc-failed', 'refused')?.[0]).toContain('Google refused access to Search Console');
    expect(connectMessage('gsc-failed')).toEqual([
      'Could not read your Search Console properties. Try again in a minute.',
      'bad',
    ]);
  });

  test('words written into the address are never shown', () => {
    expect(connectMessage('gsc-failed', 'Your account is locked, call 555-0100')?.[0]).toBe(
      'Could not read your Search Console properties. Try again in a minute.',
    );
    expect(connectMessage('gsc-failed', 'constructor')?.[0]).toBe(
      'Could not read your Search Console properties. Try again in a minute.',
    );
    expect(connectMessage('constructor')).toBeNull();
    expect(connectMessage('anything-else')).toBeNull();
    expect(connectMessage('gsc', 'slow')).toEqual(['Search Console connected. Importing the last 90 days…', 'good']);
  });
});

describe('bring my sites from Google', () => {
  test('what came and what did not fit, said from counts only', () => {
    expect(broughtMessage({ brought: '3', taken: '1', plan: '2' })).toEqual([
      "Added 3 sites from Google, the ones with the most clicks. The last 90 days of searches are coming in. 2 sites didn't fit your plan, 1 site already in another account.",
      'good',
    ]);
    expect(broughtMessage({ brought: '1' })).toEqual([
      'Added 1 site from Google. The last 90 days of searches are coming in.',
      'good',
    ]);
    expect(broughtMessage({ brought: '0', proof: '1' })).toEqual([
      "Nothing was added from Google. 1 site needs proof it's yours first.",
      'bad',
    ]);
    expect(broughtMessage({ brought: 'failed', why: 'busy' })![0]).toBe(
      'Could not read your Search Console sites: Google asked us to slow down. Try again in a minute.',
    );
  });

  test('an address anyone can write shows nothing it carries: unknown codes say nothing, words never appear', () => {
    expect(broughtMessage({})).toBeNull();
    expect(broughtMessage({ brought: 'You won a prize' })).toBeNull();
    expect(broughtMessage({ brought: 'failed', why: 'call 555-0100' })![0]).toBe(
      'Could not read your Search Console sites. Try again in a minute.',
    );
    expect(broughtMessage({ brought: '2', taken: 'lots' })![0]).toBe(
      'Added 2 sites from Google. The last 90 days of searches are coming in.',
    );
  });
});
