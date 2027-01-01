import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR ??= mkdtempSync(join(tmpdir(), 'omh-pins-'));

const { createApp } = await import('../app');
const { forgetPins, keepBuild, pinnedTag, pinOf } = await import('./pins');

const app = createApp({ trackerJs: 'newest', widgetJs: '', viewJs: '' });
const sri = (body: string) => `sha384-${new Bun.CryptoHasher('sha384').update(body).digest('base64')}`;
const stamp = Date.now().toString(36);

test("a build's fingerprint is the sha384 a browser checks, and its name comes from its bytes", () => {
  const a = pinOf(`one ${stamp}`);
  expect(a.integrity).toBe(sri(`one ${stamp}`));
  expect(a.id).toMatch(/^[0-9a-f]{16}$/);
  expect(pinOf(`one ${stamp}`).id).toBe(a.id);
  expect(pinOf(`one ${stamp} `).id).not.toBe(a.id);
  expect(pinnedTag('https://app.example.com', a, 'shop.example.com')).toBe(
    `<script defer src="https://app.example.com/js/omh-${a.id}.js" integrity="${a.integrity}" crossorigin="anonymous" data-site="shop.example.com"></script>`,
  );
});

test('a pinned build answers with its exact bytes after a later deploy, on a server that never built it', async () => {
  const first = `(function(){/* first ${stamp} */})();`;
  const second = `(function(){/* second ${stamp} */})();`;
  const a = await keepBuild(first, 1_900_000_000_000);
  const b = await keepBuild(second, 1_900_000_100_000);
  forgetPins();
  for (const [pin, body] of [
    [a, first],
    [b, second],
  ] as const) {
    const res = await app.request(`/js/omh-${pin.id}.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(body);
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('content-type')).toContain('javascript');
    expect(pin.integrity).toBe(sri(body));
  }
  const again = await keepBuild(first, 1_900_000_200_000);
  expect(again.at).toBe(1_900_000_000_000);
});

test('the published list names each build with its address and fingerprint, newest first', async () => {
  const body = `(function(){/* newest ${stamp} */})();`;
  const p = await keepBuild(body, 1_990_000_000_000);
  const res = await app.request('/js/omh-versions.json');
  expect(res.status).toBe(200);
  const j = (await res.json()) as {
    newest: { id: string; integrity: string; url: string };
    versions: Array<{ id: string; integrity: string; url: string; at: number }>;
  };
  expect(j.newest.id).toBe(p.id);
  expect(j.newest.integrity).toBe(sri(body));
  expect(j.newest.url).toEndWith(`/js/omh-${p.id}.js`);
  expect(j.versions[0]!.id).toBe(p.id);
  const ats = j.versions.map((v) => v.at);
  expect(ats).toEqual([...ats].sort((x, y) => y - x));
});

test("a name we never served is not found, and nothing but a build's name reaches the database", async () => {
  expect((await app.request('/js/omh-0000000000000000.js')).status).toBe(404);
  expect((await app.request('/js/omh-0000000000000000.js')).status).toBe(404);
  expect((await app.request('/js/omh-123.js')).status).toBe(404);
  expect((await app.request("/js/omh-x' OR 1=1.js")).status).toBe(404);
  for (const at of ['/tape.js', '/js/omh.js']) expect(await (await app.request(at)).text()).toBe('newest');
});
