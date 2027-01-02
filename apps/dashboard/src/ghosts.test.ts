import { expect, test } from 'bun:test';
import { jobFor } from './ghosts';

const row = (path: string, to: { path: string; how: 'page' | 'section' } | null) => ({
  path,
  asked: 2,
  reads: 2,
  people: 0,
  apps: ['ChatGPT'],
  last: 1,
  once: false,
  to,
});

test('the job for the owner’s AI: a redirect only where there is a page, a question everywhere else', () => {
  const job = jobFor('acme.com', [
    row('/old-pricing', { path: '/pricing', how: 'page' }),
    row('/docs/webhooks', { path: '/docs', how: 'section' }),
    row('/careers', null),
  ]);
  expect(job).toContain('/old-pricing → /pricing');
  expect(job).not.toContain('/docs/webhooks →');
  expect(job).toContain('/docs/webhooks (opened 2 times), or send it to /docs');
  expect(job).toContain('/careers (opened 2 times)');
  expect(job).toContain('wait for my answer');
  expect(job).toContain('before you deploy');
  // Nothing to redirect: it never asks for redirects that don't exist.
  expect(jobFor('acme.com', [row('/careers', null)])).not.toContain('permanent redirect for each');
});
