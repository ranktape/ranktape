import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** What leaves the server when these people are written to, with email switched on and the way out watched. */
function written(to: string[]): { sent: string[][]; kept: string } {
  const dir = mkdtempSync(join(tmpdir(), 'rt-email-'));
  const code = `
    const sent = [];
    globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body).to); return new Response('{}'); };
    const { sendEmail } = await import(${JSON.stringify(join(import.meta.dir, 'email.ts'))});
    for (const to of ${JSON.stringify(to)}) if (!(await sendEmail({ to: to.split(','), subject: 'Hello', text: 'A line.' }))) throw new Error('refused ' + to);
    console.log('SENT ' + JSON.stringify(sent));`;
  const r = Bun.spawnSync([process.execPath, '-e', code], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'development',
      DATA_DIR: dir,
      RESEND_API_KEY: 're_not_a_real_key',
      EMAIL_FROM: 'RankTape <hello@ranktape.com>',
    },
  });
  const line = /^SENT (.*)$/m.exec(r.stdout.toString())?.[1];
  if (!line) throw new Error(r.stderr.toString() || r.stdout.toString());
  let kept = '';
  try {
    kept = readFileSync(join(dir, 'outbox.log'), 'utf8');
  } catch {}
  return { sent: JSON.parse(line) as string[][], kept };
}

test('Nothing is sent to an address nobody can own, like the ones our live checks sign up with', () => {
  const nobody = [
    'live-check-m1@example.com',
    'ui-check@EXAMPLE.org ',
    'a@shop.example',
    'b@demo.test',
    'c@nowhere.invalid',
    'd@localhost',
    'e@demo.ranktape.local',
  ];
  const { sent, kept } = written(nobody);
  expect(sent).toEqual([]);
  for (const a of nobody) expect(kept).toContain(a);
});

test('A real address that only looks like one still gets its mail', () => {
  const real = ['asha@test.com', 'mei@myexample.com', 'jo@example.co', 'sam@contest.dev', 'kim@latest.example.com.au'];
  expect(written(real).sent).toEqual(real.map((a) => [a]));
});

test('In a mail to several people, only those who can get it are written to', () => {
  expect(written(['asha@acme.dev,live-check@example.com']).sent).toEqual([['asha@acme.dev']]);
});
