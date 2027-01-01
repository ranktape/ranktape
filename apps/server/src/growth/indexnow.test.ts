import { describe, expect, spyOn, test } from 'bun:test';
import { db, type Site } from '../db/app';
import { discover, pageMemory, rememberPage } from './indexnow';

const site = (id: string): Site => ({ id, domain: `${id}.example.com` }) as Site;

describe('the pages each site has, written once', () => {
  test('a page seen again is not written again; the same path on another site is', async () => {
    const run = spyOn(db, 'run').mockImplementation((async () => ({ changes: 0 })) as unknown as typeof db.run);
    try {
      await discover(site('pa1'), new URL('https://pa1.example.com/pricing'));
      await discover(site('pa1'), new URL('https://pa1.example.com/pricing/'));
      await discover(site('pa2'), new URL('https://pa2.example.com/pricing'));
      await discover(site('pa1'), new URL('https://other.example.com/pricing'));
      await discover(site('pa1'), new URL('https://pa1.example.com/admin/users'));
      expect(run.mock.calls.map((c) => c.slice(1, 3))).toEqual([
        ['pa1', '/pricing'],
        ['pa2', '/pricing'],
      ]);
    } finally {
      run.mockRestore();
    }
  });

  test('an address that answered "not found", or names a file, is not a page of the site', async () => {
    const run = spyOn(db, 'run').mockImplementation((async () => ({ changes: 0 })) as unknown as typeof db.run);
    try {
      await discover(site('nf1'), new URL('https://nf1.example.com/no-such-page'), 404);
      await discover(site('nf1'), new URL('https://nf1.example.com/en/sitemap.xml'));
      await discover(site('nf1'), new URL('https://nf1.example.com/wp-login.php'));
      await discover(site('nf1'), new URL('https://nf1.example.com/.env'));
      await discover(site('nf1'), new URL('https://nf1.example.com/vs/next.js'));
      expect(run.mock.calls.map((c) => c[2])).toEqual(['/vs/next.js']);
    } finally {
      run.mockRestore();
    }
  });

  test('memory has a ceiling: 50,000 sites of 40 pages fit in the same 16 MB, and the newest are remembered', () => {
    for (let s = 0; s < 50_000; s++) for (let p = 0; p < 40; p++) rememberPage(`mem${s}`, `/page-${p}`);
    expect(pageMemory.slots * 8).toBe(16 * 1024 * 1024);
    expect(pageMemory.held()).toBeLessThanOrEqual(pageMemory.slots * 0.7);
    expect(pageMemory.held()).toBeGreaterThan(0);
    expect(rememberPage('mem49999', '/page-39')).toBe(true);
    expect(rememberPage('mem49999', '/page-40')).toBe(false);
  });
});
