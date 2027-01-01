import { expect, test } from 'bun:test';

test('a page that asks for stricter headers gets them, and every other answer gets ours', async () => {
  const code = `
    const { createApp } = await import('./app');
    const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' } as never);
    const of = async (path) => { const h = (await app.fetch(new Request('http://localhost' + path))).headers; return [h.get('x-frame-options'), h.get('referrer-policy')]; };
    console.log(JSON.stringify([await of('/oauth/authorize'), await of('/js/omh.js'), await of('/api/sites')]));
    process.exit(0);
  `;
  const p = Bun.spawnSync(['bun', '-e', code], { cwd: import.meta.dir, env: { ...process.env, NODE_ENV: 'test' } });
  const out = p.stdout.toString().trim().split('\n').pop()!;
  const everyday = ['SAMEORIGIN', 'strict-origin-when-cross-origin'];
  expect(JSON.parse(out)).toEqual([['DENY', 'no-referrer'], everyday, everyday]);
});
