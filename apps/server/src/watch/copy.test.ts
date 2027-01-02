import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-copy-'));

const { createSite } = await import('../db/app');
const { pageUrl, rewritePage } = await import('./copy');

const PAGE = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'">
<base href="https://elsewhere.example/">
<script>window.inlineRan = 1</script>
<script src="/app.js" integrity="sha384-abc" crossorigin="anonymous"></script>
<script type="module" src="https://shop-sandbox.com/mod.js"></script>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
<script src="https://app.ranktape.com/js/rt.js" data-site="shop-sandbox.com"></script>
<script src="https://app.ranktape.com/tape.js" data-site="shop-sandbox.com"></script>
<script src="http://shop-sandbox.com/plain.js"></script>
<link rel="stylesheet" href="/a.css" crossorigin>
</head><body onload="go()"><img src="/hero.png"><iframe src="https://evil.example"></iframe><a href="javascript:alert(1)">x</a></body></html>`;

const API = 'https://app.ranktape.com/api/event';
let site: Awaited<ReturnType<typeof createSite>>;
beforeAll(async () => {
  site = await createSite({ domain: 'shop-sandbox.com', timezone: 'UTC' });
});
const live = () =>
  rewritePage(PAGE, 'https://shop-sandbox.com/pricing', site, '/pricing', 'token1234567890123456', API, true);
const copy = () =>
  rewritePage(PAGE, 'https://shop-sandbox.com/pricing', site, '/pricing', 'token1234567890123456', API, false);

describe('showing a page that forbids frames: running in the sandbox', () => {
  test('the page keeps its own scripts and the public libraries', async () => {
    const { html } = await live();
    expect(html).toContain('window.inlineRan');
    expect(html).toContain('src="/app.js"');
    expect(html).toContain('/mod.js');
    expect(html).toContain('gsap.min.js');
    expect(html).toContain('onload="go()"');
  });
  test('analytics, our own tag and unencrypted scripts stay out, so looking at a page is never a visit', async () => {
    const { html } = await live();
    expect(html).not.toContain('googletagmanager');
    expect(html).not.toContain('rt.js');
    expect(html).not.toContain('tape.js');
    expect(html).not.toContain('plain.js');
  });
  test('file checks that would fail under another address are removed', async () => {
    const { html } = await live();
    expect(html).not.toContain('integrity=');
    expect(html).not.toContain('crossorigin');
  });
  test('its address, storage and cookies are sorted out before any of its scripts run', async () => {
    const { html } = await live();
    const shim = html.indexOf('localStorage');
    expect(shim).toBeGreaterThan(-1);
    expect(shim).toBeLessThan(html.indexOf('window.inlineRan'));
    expect(html).toContain('location.origin+"/pricing"');
  });
  test('it can never reach our cookies or API, or anything but its own site', async () => {
    const { csp } = await live();
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('connect-src https://shop-sandbox.com https://app.ranktape.com/api/view/');
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("worker-src 'none'");
    expect(csp).toContain('https://app.ranktape.com/js/view.js');
    expect(csp).not.toMatch(/script-src[^;]*https:\/\/app\.ranktape\.com\/(?!js\/view\.js)/);
    expect(csp).not.toContain('googletagmanager');
  });
  test('frames inside the page and its own security rules are gone, and files come from the real site', async () => {
    const { html } = await live();
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('http-equiv');
    expect(html).not.toContain('elsewhere.example');
    expect(html).toContain('<base href="https://shop-sandbox.com/pricing">');
  });
  test('the drawing script is told which page this is', async () => {
    const { html } = await live();
    expect(html).toContain('data-path="/pricing"');
    expect(html).toContain('data-host="shop-sandbox.com"');
  });
});

describe('the sealed copy', () => {
  test('nothing of the page can run', async () => {
    const { html, csp, nonce } = await copy();
    expect(html).not.toContain('window.inlineRan');
    expect(html).not.toContain('/app.js');
    expect(html).not.toContain('onload=');
    expect(html).not.toContain('javascript:');
    expect(csp).toContain(`script-src 'nonce-${nonce}'`);
    expect(csp).toContain('sandbox allow-scripts');
  });
  test('the clicks can still be fetched, and only those', async () => {
    const { csp, html } = await copy();
    expect(csp).toContain('connect-src https://app.ranktape.com/api/view/');
    expect(html).toContain('data-path="/pricing"');
  });
});

describe('the page we fetch', () => {
  test('is always on the site itself, however the path is written', () => {
    // Browsers read "\" as "/" and drop tabs and line breaks, so each of these would otherwise name another
    // website.
    for (const path of [
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      'https://evil.example/',
    ]) {
      expect(new URL(pageUrl(site, path)).origin).toBe('https://shop-sandbox.com');
    }
    expect(pageUrl(site, '/a b')).toBe('https://shop-sandbox.com/a%20b');
  });
});
