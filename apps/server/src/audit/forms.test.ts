import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-forms-'));

const { createUser, createTeam } = await import('../auth/accounts');
const { createSite, db } = await import('../db/app');
const { startAudit } = await import('./audit');
type Summary = import('./audit').AuditSummary;

const PAGES: Record<string, string> = {
  '/': '<h1>Invoices for plumbers</h1><a href="/login">Log in</a> <a href="/join">Join</a> <a href="/safe">Safe</a>',
  '/login':
    '<h1>Log in</h1><form><input type="email" name="email"><input type="password" name="password"><button>Log in</button></form>',
  '/join': '<h1>Join</h1><form><input type="email" name="email"><button>Join</button></form>',
  '/safe':
    '<h1>Log in here</h1><form method="post"><input type="password" name="password"><button>Log in</button></form>',
};

test('a site check names the sign-in page whose form shows the password, and leaves a safe one alone', async () => {
  const stamp = `forms-${Date.now().toString(36)}`;
  const user = await createUser({ email: `${stamp}@example.com`, password: 'a long test password' });
  const site = await createSite({ domain: `${stamp}.example.com`, teamId: (await createTeam('Test', user.id)).id });
  const id = await startAudit(site, 'manual', {
    limit: 10,
    fetcher: async (u) => {
      const body = PAGES[new URL(u).pathname];
      return {
        url: u,
        status: body ? 200 : 404,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: `<!doctype html><html lang="en"><head><title>Vanbill for plumbers</title></head><body>${body ?? 'Not here'}</body></html>`,
        ms: 5,
      } as Awaited<ReturnType<NonNullable<NonNullable<Parameters<typeof startAudit>[2]>['fetcher']>>>;
    },
  });
  let s: Summary | null = null;
  for (let i = 0; i < 200 && !s; i++) {
    const row = await db.get<{ status: string; summary: string | null; error: string | null }>(
      'SELECT status, summary, error FROM audits WHERE id = ?',
      id,
    );
    if (row?.status === 'failed') throw new Error(row.error ?? 'failed');
    if (row?.status === 'done') s = JSON.parse(row.summary!) as Summary;
    else await Bun.sleep(25);
  }
  const of = (type: string) => s!.issues.find((i) => i.type === type);
  expect(of('password_in_address')).toMatchObject({ severity: 'error', count: 1 });
  expect(of('password_in_address')!.pages[0]).toMatchObject({
    url: `https://${stamp}.example.com/login`,
    detail: '?password=…&email=…',
  });
  expect(of('typed_in_address')!.pages.map((p) => new URL(p.url).pathname)).toEqual(['/join']);
});
