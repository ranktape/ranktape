import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-handles-'));

const { createSite, db } = await import('../db/app');
const { config } = await import('../config');
const { changeNames } = await import('./mentions');
const h = await import('./handles');

type Answer = { status: number; url?: string; text: string };
const ok = (body: unknown): Answer => ({ status: 200, text: typeof body === 'string' ? body : JSON.stringify(body) });

/** The accounts each platform's self-test asks for: all there. */
const KNOWN: Record<string, Answer> = {
  'https://api.github.com/users/torvalds': ok({ login: 'torvalds' }),
  'https://registry.npmjs.org/react/latest': ok({ name: 'react' }),
  'https://pypi.org/pypi/requests/json': ok({ info: {} }),
  'https://crates.io/api/v1/crates/serde?include=': ok({ crate: {} }),
  'https://hub.docker.com/v2/users/nginx/': ok({ orgname: 'nginx' }),
  'https://huggingface.co/api/organizations/huggingface/overview': ok({ fullname: 'Hugging Face' }),
  'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=atproto.bsky.social': ok({
    did: 'did:plc:known',
  }),
  'https://mastodon.social/api/v1/accounts/lookup?acct=Gargron': ok({ username: 'Gargron' }),
  'https://www.youtube.com/@YouTube': ok('<title>YouTube - YouTube</title>'),
  'https://vercel.vercel.app/': ok('<title>Vercel</title>'),
  'https://docs.netlify.app/': ok('<title>Docs</title>'),
  'https://docs.lovable.app/': ok('<title>Docs</title>'),
  'https://community.framer.website/': ok('<title>Community</title>'),
};
const KNOWN_DNS = ['plausible.fly.dev', 'hono.pages.dev'];

/** What a platform says for a name it doesn't have. */
function missing(url: string): Answer {
  if (url.includes('resolveHandle'))
    return { status: 400, text: '{"error":"InvalidRequest","message":"Unable to resolve handle"}' };
  if (url.includes('.lovable.app')) return { status: 404, text: '<title>Project not found</title>' };
  return { status: 404, text: 'Not Found' };
}

const asked: Array<{ url: string; at: number; headers?: Record<string, string> }> = [];
/** A pretend internet: these addresses answer, every other name is free. */
function internet(world: Record<string, Answer | null> = {}, dns: string[] = [], gapMs = 0) {
  asked.length = 0;
  h.setHandleNet(
    {
      async get(url, opts) {
        asked.push({ url, at: Date.now(), headers: opts?.headers });
        const a = url in world ? world[url] : (KNOWN[url] ?? missing(url));
        return a ? { status: a.status, url: a.url ?? url, text: a.text } : null;
      },
      async resolves(host) {
        asked.push({ url: `dns:${host}`, at: Date.now() });
        return dns.includes(host) || KNOWN_DNS.includes(host);
      },
    },
    gapMs,
  );
}

afterEach(() => {
  h.setHandleNet(null);
  config.githubToken = '';
});

describe('a name as accounts', () => {
  test("each name once on every platform whose rules it fits, and the site's own domain on Bluesky", () => {
    const list = (names: string[], domain = 'clipfen.com') =>
      h.handleList(names, domain).map((l) => `${l.platform.id}:${l.name}`);
    const all = list(['Clip Fen']);
    expect(all).toContain('github:clipfen');
    expect(all).toContain('vercel:clipfen');
    expect(all).toContain('x:clipfen');
    expect(all).toContain('bluesky:clipfen.com');
    // Docker Hub names have 4 to 30 characters, a bsky.social name at most 18, X at most 15.
    expect(list(['abc'])).not.toContain('docker:abc');
    expect(list(['averyveryverylongname'])).not.toContain('bluesky:averyveryverylongname');
    expect(list(['averyveryverylongname'])).not.toContain('x:averyveryverylongname');
    // A name in other letters isn't an account name yet; a private site has no domain to check.
    expect(list(['Клип'], 'clipfen.local')).toEqual([]);
  });

  test('the sites an account links to, from its links and its words', () => {
    expect(
      h.hostsIn([
        'https://www.Clipfen.com/about',
        'clipfen.com',
        '<a href="https://docs.clipfen.com" rel="me">docs</a>',
        'git+https://github.com/a/b.git',
        null,
        42,
      ]),
    ).toEqual(['clipfen.com', 'docs.clipfen.com', 'github.com']);
    expect(h.hostsIn(['A zero-dependency library, written in Deno!'])).toEqual([]);
  });
});

describe('every platform proves itself', () => {
  test('a known account must come back taken and a made-up name free; one that fails says "couldn\'t tell", never guesses', async () => {
    internet();
    for (const p of h.PLATFORMS.filter((p) => p.check)) expect(await h.healthy(p)).toBe(true);

    // GitHub behind a wall: every name looks taken. Its answers stop counting until it passes again.
    const github = h.PLATFORMS.find((p) => p.id === 'github')!;
    const wall: Record<string, Answer> = {};
    internet(
      new Proxy(wall, {
        has: (_t, k) => String(k).startsWith('https://api.github.com/'),
        get: () => ok({ login: 'x' }),
      }),
    );
    expect(await h.healthy(github)).toBe(false);
    expect((await h.checkHandle('github', 'clipfen')).state).toBe('unknown');
    // Within the hour it isn't asked again.
    const before = asked.length;
    expect(await h.healthy(github)).toBe(false);
    expect(asked.length).toBe(before);
  });

  test('a platform that answers neither "here" nor "not found" says it couldn\'t tell', async () => {
    internet({
      'https://registry.npmjs.org/clipfen/latest': { status: 503, text: 'busy' },
      'https://pypi.org/pypi/clipfen/json': null,
    });
    expect((await h.checkHandle('npm', 'clipfen')).state).toBe('unknown');
    expect((await h.checkHandle('pypi', 'clipfen')).state).toBe('unknown');
    expect((await h.checkHandle('crates', 'clipfen')).state).toBe('free');
  });

  test('a name a host sends to another address is taken there, even when that address says "not found"', async () => {
    internet({ 'https://api.netlify.app/': { status: 404, url: 'https://api.netlify.com/', text: 'Not Found' } });
    expect((await h.checkHandle('netlify', 'api')).state).toBe('taken');
    expect((await h.checkHandle('netlify', 'qv7k2m9xw4tz')).state).toBe('free');
  });

  test('each platform is asked one question at a time, with its pause', async () => {
    internet({}, [], 40);
    const github = h.PLATFORMS.find((p) => p.id === 'github')!;
    await h.healthy(github);
    const t0 = asked.length;
    await Promise.all([
      h.checkHandle('github', 'aaaa'),
      h.checkHandle('github', 'bbbb'),
      h.checkHandle('github', 'cccc'),
    ]);
    const times = asked.slice(t0).map((a) => a.at);
    expect(times.length).toBe(3);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(35);
  });
});

describe('the card', () => {
  test('a site on a private address is not looked up', async () => {
    const site = await createSite({ domain: 'clipfen.local', timezone: 'UTC' });
    internet();
    expect((await h.handlesView(site)).status).toBe('private');
    expect(asked).toEqual([]);
  });

  test('taken, free, and yours only with proof: a link to the site, its domain as a handle, or a page that sends people there', async () => {
    const site = await createSite({ domain: 'clipfen.com', timezone: 'UTC', name: 'Clipfen' });
    await changeNames(site.id, ['Clipfen']);
    config.githubToken = 'test-token';
    internet(
      {
        'https://api.github.com/users/clipfen': ok({
          login: 'clipfen',
          name: 'Clipfen',
          blog: 'clipfen.com',
          created_at: '2021-03-04T00:00:00Z',
        }),
        'https://registry.npmjs.org/clipfen/latest': ok({
          description: 'A clip library by someone else',
          homepage: 'https://github.com/other/clipfen#readme',
        }),
        'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=clipfen.bsky.social': ok({
          did: 'did:plc:squat',
        }),
        'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=did%3Aplc%3Asquat': ok({
          displayName: '',
          createdAt: '2024-02-07T00:00:00Z',
        }),
        'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=clipfen.com': ok({
          did: 'did:plc:owner',
        }),
        'https://mastodon.social/api/v1/accounts/lookup?acct=clipfen': ok({
          username: 'clipfen',
          note: '',
          fields: [{ name: 'Site', value: '<a href="https://clipfen.com" rel="me">clipfen.com</a>' }],
        }),
        'https://clipfen.vercel.app/': { status: 200, url: 'https://clipfen.com/', text: '<title>Clipfen</title>' },
        'https://clipfen.netlify.app/': ok('<title>Clipfen clone</title>'),
        'https://clipfen.lovable.app/': { status: 404, text: '<title>Build incomplete</title>' },
      },
      ['clipfen.pages.dev'],
    );
    const first = await h.handlesView(site);
    expect(first.status).toBe('checking');
    expect(first.name).toBe('clipfen');
    await h.drainHandles();
    const v = await h.handlesView(site);
    const kind = (platform: string, name = 'clipfen') =>
      v.rows.find((r) => r.platform === platform && r.name === name)?.kind;
    expect(v.status).toBe('done');
    expect(kind('github')).toBe('yours');
    expect(kind('npm')).toBe('taken');
    expect(v.rows.find((r) => r.platform === 'npm')?.title).toBe('A clip library by someone else');
    expect(kind('pypi')).toBe('free');
    expect(kind('bluesky')).toBe('taken');
    expect(kind('bluesky', 'clipfen.com')).toBe('yours');
    expect(kind('mastodon')).toBe('yours');
    expect(kind('vercel')).toBe('yours');
    expect(kind('netlify')).toBe('taken');
    expect(kind('lovable')).toBe('taken');
    expect(kind('fly')).toBe('free');
    expect(kind('pages')).toBe('taken');
    expect(kind('youtube')).toBe('free');
    expect(kind('x')).toBe('link');
    expect(v.rows.find((r) => r.platform === 'x')?.url).toBe('https://x.com/clipfen');
    expect(v.rows.find((r) => r.platform === 'github')?.created_at).toBe(Date.parse('2021-03-04T00:00:00Z'));
    expect(v.yours).toBe(4);
    expect(v.checked).toBe(v.total);
    // The token, when there is one, goes to GitHub and nowhere else.
    expect(
      asked.filter((a) => a.headers?.Authorization).every((a) => a.url.startsWith('https://api.github.com/')),
    ).toBe(true);
    expect(asked.some((a) => a.headers?.Authorization === 'Bearer test-token')).toBe(true);

    // A fresh answer is not asked again.
    internet();
    await h.handlesView(site);
    await h.drainHandles();
    expect(
      asked.filter((a) => !Object.keys(KNOWN).includes(a.url) && !a.url.startsWith('dns:') && !a.url.includes('zq')),
    ).toEqual([]);

    // The owner: the npm package is theirs after all; the Netlify one is not related.
    await h.markHandle(site.id, 'npm', 'clipfen', 'mine');
    await h.markHandle(site.id, 'netlify', 'clipfen', 'hide');
    const after = await h.handlesView(site);
    expect(after.rows.find((r) => r.platform === 'npm')?.kind).toBe('yours');
    expect(after.rows.some((r) => r.platform === 'netlify')).toBe(false);
    expect(after.hidden).toBe(1);
    expect(await h.siteHandles(site)).toContainEqual({ platform: 'netlify', name: 'clipfen' });

    // A deleted site takes what its owner said with it; what a name is on a platform stays for everyone.
    const { purgeAppData } = await import('../sites/purge');
    await purgeAppData(site.id);
    expect(await db.get('SELECT 1 AS x FROM site_handles WHERE site_id = ?', site.id)).toBeNull();
    expect(await db.get("SELECT 1 AS x FROM handle_checks WHERE platform = 'npm' AND name = 'clipfen'")).not.toBeNull();
  });

  test('"couldn\'t tell" is asked again after 6 hours, a clear answer after a week', async () => {
    const site = await createSite({ domain: 'retryname.com', timezone: 'UTC' });
    await changeNames(site.id, ['Retryname']);
    const now = Date.parse('2026-12-21T12:00:00Z');
    await db.run(
      "INSERT INTO handle_checks (platform, name, state, checked_at) VALUES ('github', 'retryname', 'unknown', ?), ('npm', 'retryname', 'taken', ?), ('pypi', 'retryname', 'free', ?)",
      now - 7 * 3_600_000,
      now - 6 * 86_400_000,
      now - 8 * 86_400_000,
    );
    internet();
    await h.handlesView(site, now);
    await h.drainHandles();
    const askedFor = (part: string) => asked.some((a) => a.url.includes(part));
    expect(askedFor('api.github.com/users/retryname')).toBe(true);
    expect(askedFor('registry.npmjs.org/retryname')).toBe(false);
    expect(askedFor('pypi.org/pypi/retryname')).toBe(true);
  });
});
