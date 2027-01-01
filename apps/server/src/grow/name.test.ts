import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-name-'));

const { createSite } = await import('../db/app');
const n = await import('./name');

function boxes(answers: Record<string, string[]>, opts: { down?: boolean } = {}) {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url) => {
    asked.push(url);
    if (opts.down) return { status: 0, url, text: '', headers: new Headers(), ms: 1, error: 'down' } as never;
    const u = new URL(url);
    const q = u.searchParams.get('q') ?? u.searchParams.get('query') ?? '';
    if (u.hostname.includes('wikidata'))
      return { status: 200, url, text: '{"search":[]}', headers: new Headers(), ms: 1 } as never;
    return { status: 200, url, text: JSON.stringify([q, answers[q] ?? []]), headers: new Headers(), ms: 1 } as never;
  };
  return { fetcher, asked };
}

describe('what the box offers for your name', () => {
  test('what it offers instead is its first offer that is neither what was typed nor the name', () => {
    expect(
      n.insteadOf({ typed: 'clipfen', suggested: { google: ['clipfen', 'clipton', 'clipto ai'] } }, 'ClipFen'),
    ).toBeNull();
    expect(n.insteadOf({ typed: 'clipfen', suggested: { google: ['clipton', 'clipto ai'] } }, 'ClipFen')).toBe(
      'clipton',
    );
    expect(n.insteadOf({ typed: 'clipfen', suggested: { google: [] } }, 'ClipFen')).toBeNull();
    expect(n.insteadOf(null, 'ClipFen')).toBeNull();
  });

  test("it asks Google as someone in the site's main country, and keeps the answer for half an hour", async () => {
    const site = await createSite({ domain: 'name-live.example' });
    const b = boxes({ clipfen: ['clipton', 'clipto ai', 'cliptone'] });
    const first = n.nameCheck(site, 'ClipFen', 'IN', b.fetcher);
    expect(first).toEqual({ check: null, checking: true });
    const done = await n.settled(site, 'ClipFen', 'IN');
    expect(done).toMatchObject({ name: 'ClipFen', market: 'IN', instead: 'clipton', failed: false });
    expect(done!.exact?.reachesYou).toBe(false);
    expect(b.asked.some((u) => u.includes('suggestqueries.google.com') && u.includes('gl=in'))).toBe(true);
    const before = b.asked.length;
    expect(n.nameCheck(site, 'ClipFen', 'IN', b.fetcher)).toEqual({ check: done, checking: false });
    expect(b.asked.length).toBe(before);
    const down = boxes({}, { down: true });
    const later = n.nameCheck(site, 'ClipFen', 'IN', down.fetcher, Date.now() + n.NAME_FRESH_MS + 1);
    expect(later).toEqual({ check: done, checking: true });
    expect(await n.settled(site, 'ClipFen', 'IN')).toEqual(done);
    n.forgetName(site.id);
    expect(n.nameCheck(site, 'ClipFen', 'IN', down.fetcher).check).toBeNull();
  });

  test('a name the box offers reaches you', async () => {
    const site = await createSite({ domain: 'name-known.example' });
    const b = boxes({ maccy: ['maccy', 'maccy clipboard manager', 'maccy app'] });
    n.nameCheck(site, 'Maccy', '', b.fetcher);
    const done = await n.settled(site, 'Maccy', '');
    expect(done).toMatchObject({ instead: null, failed: false });
    expect(done!.exact?.reachesYou).toBe(true);
    expect(b.asked.some((u) => u.includes('suggestqueries.google.com') && !u.includes('gl='))).toBe(true);
  });
});
