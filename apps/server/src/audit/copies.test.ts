import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-copies-'));

const { createUser, createTeam } = await import('../auth/accounts');
const { createSite, db } = await import('../db/app');
const { startAudit } = await import('./audit');
type Summary = import('./audit').AuditSummary;

const TOWNS = ['Delhi', 'Mumbai', 'Pune', 'Surat', 'Jaipur', 'Kochi', 'Indore', 'Nagpur', 'Bhopal', 'Agra', 'Patna'];
const town = (t: string) =>
  `<h1>Plumber in ${t}</h1><p>We fix taps, pipes and boilers in ${t} seven days a week, and we come within the hour. Every plumber we send to you in ${t} is trained, insured and checked before the first job. You pay after the work is done and you are happy with it, never before. Call us at any time and a person in ${t} answers.</p>`;
const PAGES: Record<string, [string, string]> = {
  '/': [
    'Acme Plumbing',
    `<h1>Acme Plumbing</h1><p>Six people from Surat who started with one van, and who now look after four thousand homes and forty schools across eleven towns. We answer the phone ourselves, we write the price down before we start, and we come back for free when something drips again.</p>${TOWNS.map((t) => `<a href="/${t.toLowerCase()}">${t}</a>`).join(' ')} <a href="/taps">Taps</a> <a href="/report">Report</a>`,
  ],
  '/taps': [
    `Best kitchen taps ${new Date().getUTCFullYear() - 3}`,
    '<h1>Best kitchen taps</h1><p>We fitted these in our own kitchens for a year and wrote down which ones dripped. The dearest held up best, the cheapest one broke in March, and two of them were a pain to clean behind. Here is what we would buy again, and what we would leave in the shop next time.</p>',
  ],
  '/report': [
    'Our annual report 2019',
    '<h1>Our annual report</h1><p>In that year we answered nine thousand calls, trained four new plumbers and lost one van to a flood. We spent more on pipes than on people for the first time, which we did not like, and we moved to a bigger yard near the station with room for all of the vans.</p>',
  ],
  ...Object.fromEntries(
    TOWNS.map((t) => [`/${t.toLowerCase()}`, [`Plumber in ${t} | Acme`, town(t)] as [string, string]]),
  ),
};

test('a site check finds the pages with a word swapped and the page with an old year, and keeps both for the week', async () => {
  const stamp = `copies-${Date.now().toString(36)}`;
  const user = await createUser({ email: `${stamp}@example.com`, password: 'a long test password' });
  const site = await createSite({ domain: `${stamp}.example.com`, teamId: (await createTeam('Test', user.id)).id });
  const id = await startAudit(site, 'manual', {
    limit: 30,
    fetcher: async (u) => {
      const p = PAGES[new URL(u).pathname];
      return {
        url: u,
        status: p ? 200 : 404,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: p
          ? `<!doctype html><html lang="en"><head><title>${p[0]}</title></head><body><nav><a href="/">Home</a></nav>${p[1]}<footer>Acme Plumbing, Surat</footer></body></html>`
          : 'Not here',
        ms: 5,
      } as Awaited<ReturnType<NonNullable<NonNullable<Parameters<typeof startAudit>[2]>['fetcher']>>>;
    },
  });
  let s: Summary | null = null;
  for (let i = 0; i < 400 && !s; i++) {
    const row = await db.get<{ status: string; summary: string | null; error: string | null }>(
      'SELECT status, summary, error FROM audits WHERE id = ?',
      id,
    );
    if (row?.status === 'failed') throw new Error(row.error ?? 'failed');
    if (row?.status === 'done') s = JSON.parse(row.summary!) as Summary;
    else await Bun.sleep(25);
  }
  expect(s!.made).toMatchObject({ read: 14, copies: 11, verdict: 'mass' });
  expect(s!.made!.groups[0]).toMatchObject({ shared: 'Plumber in ___ | Acme' });
  const copied = s!.issues.find((i) => i.type === 'copied_page')!;
  expect(copied).toMatchObject({ severity: 'warning', count: 11 });
  expect(copied.pages[0]!.detail).toBe('Plumber in ___ | Acme (11 pages)');
  // The report about 2019 is about 2019.
  expect(s!.issues.find((i) => i.type === 'old_year')!.pages.map((p) => new URL(p.url).pathname)).toEqual(['/taps']);
  expect(s!.aged!.pages).toEqual([
    {
      url: `https://${stamp}.example.com/taps`,
      title: PAGES['/taps']![0],
      why: 'year',
      says: String(new Date().getUTCFullYear() - 3),
      where: 'title',
    },
  ]);
});
