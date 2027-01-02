import { expect, test } from 'bun:test';

// The app answers only requests that came through the .vercel.app address (Railway gives it a public one
// too).
test('without the secret, only the health check answers', async () => {
  const secret = 'x'.repeat(40);
  const code = `
    process.env.REQUIRE_ORIGIN_SECRET = '1';
    process.env.ORIGIN_SECRET = '${secret}';
    const { createApp } = await import('./app');
    const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' } as never);
    const get = async (path, h = {}) => (await app.fetch(new Request('http://localhost' + path, { headers: h }))).status;
    console.log(JSON.stringify([await get('/js/rt.js'), await get('/js/rt.js', { 'x-origin-secret': 'wrong' }), await get('/js/rt.js', { 'x-origin-secret': '${secret}' })]));
    process.exit(0);
  `;
  const p = Bun.spawnSync(['bun', '-e', code], { cwd: import.meta.dir, env: { ...process.env, NODE_ENV: 'test' } });
  const out = p.stdout.toString().trim().split('\n').pop()!;
  expect(JSON.parse(out)).toEqual([404, 404, 200]);
});
