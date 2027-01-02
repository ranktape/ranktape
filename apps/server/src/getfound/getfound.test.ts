import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { FetchResult, Fetcher } from '@ranktape/engine';
import { createSite, db, type Site } from '../db/app';
import { cacheAccessToken } from '../gsc/gsc';
import { integrationFor, integrationSecret, saveIntegration } from '../revenue/integrations';
import { agentPlan } from './agent';
import {
  askTokens,
  bearer,
  buildSitemap,
  checkAndVerify,
  dnsHost,
  foundStatus,
  googleTags,
  hasMeta,
  hasScopes,
  lookForProof,
  MAX_URLS,
  sitemapXml,
  startFound,
  trackOf,
  type Proof,
  type TrackInput,
} from './getfound';
import { lookAgain, readWaiting } from './proofs';
import { GIVE_UP, nextLook, waiting } from './waiting';

/**
 * Get found, against stand-ins for Google, the site and DNS that answer the way their references say:
 * developers.google.com/site-verification/v1/invoking (token, webResource insert), .../webResource/getToken
 * (FILE and META for SITE, DNS_TXT for INET_DOMAIN), developers.google.com/webmaster-tools/v1/sites/add (PUT
 * sites/{siteUrl}). Nothing here reaches the real Google, a real site or a real DNS server.
 */

const page = (url: string, status: number, text = '', finalUrl = url): FetchResult => ({
  status,
  url: finalUrl,
  headers: new Headers(),
  text,
  ms: 1,
  redirected: finalUrl !== url,
});

/** A site: each address answers what the map says, anything else is a 404, and every address asked is noted. */
function siteAt(map: Record<string, { status: number; text?: string; finalUrl?: string }>) {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url) => {
    asked.push(url);
    const hit = map[url];
    return hit ? page(url, hit.status, hit.text ?? '', hit.finalUrl ?? url) : page(url, 404, 'Not found');
  };
  return { fetcher, asked };
}

const FILE = 'google12cfc68677988bb4.html';
const META = '-dhsoFQadgDKJR7BsB6bc1j5yfqjUpg_b-1pFjr7o3x';
const DNS = 'google-site-verification=hW9e1nV4c0E1lbmEtJ3x2T9z';

/** Google: the three tokens, the proof (webResource insert) and adding a property. Every call is written down. */
function google(
  opts: {
    refuse?: Partial<Record<'FILE' | 'META' | 'DNS_TXT' | 'ANALYTICS' | 'TAG_MANAGER', number>>;
    props?: Array<{ siteUrl: string; permissionLevel: string }>;
    addStatus?: number;
  } = {},
) {
  const calls: Array<{ method: string; url: string; body: any; auth: string | null }> = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init?.method ?? 'GET', url, body, auth: new Headers(init?.headers).get('authorization') });
    if (url === 'https://www.googleapis.com/webmasters/v3/sites') return Response.json({ siteEntry: opts.props ?? [] });
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo')
      return Response.json({ sub: '1', email: 'owner@example.com', email_verified: true });
    if (url === 'https://www.googleapis.com/siteVerification/v1/token') {
      const m = body.verificationMethod as 'FILE' | 'META' | 'DNS_TXT';
      if (opts.refuse?.[m]) return new Response('{"error":{"message":"no"}}', { status: opts.refuse[m] });
      const token =
        m === 'FILE' ? FILE : m === 'META' ? `<meta name="google-site-verification" content="${META}" />` : DNS;
      return Response.json({ token, method: m });
    }
    if (url.startsWith('https://www.googleapis.com/siteVerification/v1/webResource?verificationMethod=')) {
      const m = url.split('=')[1] as 'FILE' | 'META' | 'DNS_TXT' | 'ANALYTICS' | 'TAG_MANAGER';
      if (opts.refuse?.[m])
        return new Response(
          JSON.stringify({
            error: { code: 400, message: 'The necessary verification token could not be found on your site.' },
          }),
          { status: opts.refuse[m] },
        );
      return Response.json({
        id: encodeURIComponent(body.site.identifier),
        site: body.site,
        owners: ['owner@example.com'],
      });
    }
    if (url.startsWith('https://www.googleapis.com/webmasters/v3/sites/') && init?.method === 'PUT')
      return new Response(null, { status: opts.addStatus ?? 204 });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, calls, toGoogle: () => calls.filter((c) => c.url.includes('googleapis.com')) };
}

const noTxt = async () => {
  throw Object.assign(new Error('queryTxt ENODATA'), { code: 'ENODATA' });
};

let n = 0;
async function newSite(domain = `found-${Date.now().toString(36)}-${n++}.example`): Promise<Site> {
  return createSite({ domain });
}

/** A site that signed in to Google and was given its three ways to prove it. */
async function asked(site: Site, extra: Partial<Proof> = {}) {
  const found: Proof = {
    site: `https://${site.domain}/`,
    domain: site.domain,
    file: FILE,
    meta: META,
    dns: DNS,
    askedAt: 1,
    verifiedBy: null,
    verifiedAt: null,
    seen: null,
    ...extra,
  };
  const i = await saveIntegration(site.id, 'gsc', {
    secret: 'refresh-token',
    config: {
      via: 'oauth',
      property: null,
      properties: [],
      canSubmit: true,
      initialSyncDone: false,
      lastSyncAt: 0,
      found,
    },
  });
  cacheAccessToken(i.id, 'access-token', 3600);
  return found;
}

describe('the Google sign-in for a new site', () => {
  test('it needs both permissions: adding a property and proving a site; read-only is not enough', () => {
    expect(
      hasScopes(
        'openid https://www.googleapis.com/auth/webmasters https://www.googleapis.com/auth/siteverification.verify_only',
      ),
    ).toBe(true);
    expect(
      hasScopes('https://www.googleapis.com/auth/webmasters https://www.googleapis.com/auth/siteverification'),
    ).toBe(true);
    expect(
      hasScopes(
        'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/siteverification.verify_only',
      ),
    ).toBe(false);
    expect(hasScopes('https://www.googleapis.com/auth/webmasters')).toBe(false);
    expect(hasScopes(undefined)).toBe(false);
  });

  test('Google is asked for a file and a tag for the address, and a TXT record for the whole domain', async () => {
    const g = google();
    const got = await askTokens(bearer('tok', g.fetcher), {
      site: 'https://www.shop.example/',
      domain: 'shop.example',
    });
    expect(got).toEqual({ file: FILE, meta: META, dns: DNS });
    expect(g.calls.map((c) => [c.body.verificationMethod, c.body.site])).toEqual([
      ['FILE', { type: 'SITE', identifier: 'https://www.shop.example/' }],
      ['META', { type: 'SITE', identifier: 'https://www.shop.example/' }],
      ['DNS_TXT', { type: 'INET_DOMAIN', identifier: 'shop.example' }],
    ]);
    expect(g.calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  test('one way refused still leaves the others; none at all is an error, not an empty success', async () => {
    expect(
      await askTokens(bearer('tok', google({ refuse: { FILE: 403 } }).fetcher), {
        site: 'https://a.example/',
        domain: 'a.example',
      }),
    ).toEqual({ file: null, meta: META, dns: DNS });
    await expect(
      askTokens(bearer('tok', google({ refuse: { FILE: 403, META: 403, DNS_TXT: 403 } }).fetcher), {
        site: 'https://a.example/',
        domain: 'a.example',
      }),
    ).rejects.toThrow(/no way to prove/);
  });

  test("a file name that isn't a plain name never becomes a path in the owner's project", async () => {
    const odd = (async (input: string | URL, init?: RequestInit) => {
      const m = JSON.parse(String(init?.body)).verificationMethod;
      return Response.json({
        token:
          m === 'FILE'
            ? '../../etc/passwd.html'
            : m === 'META'
              ? '<meta name="google-site-verification" content="x" />'
              : DNS,
      });
    }) as unknown as typeof fetch;
    expect(await askTokens(bearer('tok', odd), { site: 'https://a.example/', domain: 'a.example' })).toEqual({
      file: null,
      meta: null,
      dns: DNS,
    });
  });

  test('no property for this site: the three ways are kept, with our own sign-in and the refresh token encrypted', async () => {
    const site = await newSite();
    const g = google({ props: [{ siteUrl: 'sc-domain:other.example', permissionLevel: 'siteOwner' }] });
    const home = siteAt({
      [`https://${site.domain}/`]: { status: 200, text: '<html></html>', finalUrl: `https://www.${site.domain}/` },
    });
    const after: string[] = [];
    const r = await startFound(
      site,
      { access_token: 'acc', refresh_token: 'ref', expires_in: 3600, scope: 'x' },
      'u1',
      { google: g.fetcher, fetcher: home.fetcher, now: 5, after: async (s) => void after.push(s.id) },
    );
    expect(r).toBe('found');
    const i = (await integrationFor(site.id, 'gsc'))!;
    expect(await integrationSecret(i.id)).toBe('ref');
    expect(i.config.via).toBe('oauth');
    expect(i.config.property).toBeNull();
    expect(i.config.canSubmit).toBe(true);
    // The home page moves to www, so that is the address Google is asked about.
    expect(i.config.found).toEqual({
      site: `https://www.${site.domain}/`,
      domain: site.domain,
      file: FILE,
      meta: META,
      dns: DNS,
      askedAt: 5,
      verifiedBy: null,
      verifiedAt: null,
      seen: null,
      platform: null,
    });
    expect(after).toEqual([]);
    // From here on we look for the proof by ourselves (proofs.ts).
    expect(waiting.get(site.id)).toEqual({ asked: 5, looked: 5 });
  });

  test('a property this account already has for the site is used as it is, and nothing is asked for', async () => {
    const site = await newSite();
    const g = google({ props: [{ siteUrl: `sc-domain:${site.domain}`, permissionLevel: 'siteOwner' }] });
    const after: string[] = [];
    expect(
      await startFound(site, { access_token: 'acc', refresh_token: 'ref', expires_in: 3600, scope: 'x' }, 'u1', {
        google: g.fetcher,
        fetcher: siteAt({}).fetcher,
        after: async (s) => void after.push(s.id),
      }),
    ).toBe('gsc');
    expect((await integrationFor(site.id, 'gsc'))!.config.property).toBe(`sc-domain:${site.domain}`);
    expect(g.calls.some((c) => c.url.includes('siteVerification'))).toBe(false);
    expect(after).toEqual([site.id]);
  });
});

describe("Google's own tag is on the site already", () => {
  const GTAG =
    '<html><head><script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4"></script></head><body></body></html>';
  const GTM =
    "<html><head><script>(function(w,d,s,l,i){j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;})(window,document,'script','dataLayer','GTM-ABC1234');</script></head><body></body></html>";
  const yes = { access_token: 'acc', refresh_token: 'ref', expires_in: 3600, scope: 'x' };
  const verified = (g: ReturnType<typeof google>) =>
    g.calls.filter((c) => c.url.includes('/webResource?')).map((c) => [c.url.split('=')[1], c.body.site]);

  test('only a tag in the head, as the page is sent, counts', () => {
    expect(googleTags(GTAG)).toEqual(['ANALYTICS']);
    expect(googleTags(GTM)).toEqual(['TAG_MANAGER']);
    expect(
      googleTags(
        '<head></head><body><script src="https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4"></script></body>',
      ),
    ).toEqual([]);
    expect(
      googleTags('<head><!-- <script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script> --></head>'),
    ).toEqual([]);
    expect(googleTags('<head><link rel="preconnect" href="https://www.googletagmanager.com"></head>')).toEqual([]);
    expect(googleTags('')).toEqual([]);
  });

  test('it proves the site at once: into Search Console, and the owner has nothing to add', async () => {
    for (const [html, method] of [
      [GTAG, 'ANALYTICS'],
      [GTM, 'TAG_MANAGER'],
    ] as const) {
      const site = await newSite();
      const g = google();
      const after: string[] = [];
      const home = siteAt({ [`https://${site.domain}/`]: { status: 200, text: html } });
      expect(
        await startFound(site, yes, 'u1', {
          google: g.fetcher,
          fetcher: home.fetcher,
          now: 7,
          after: async (s) => void after.push(s.id),
        }),
      ).toBe('gsc');
      expect(verified(g)).toEqual([[method, { type: 'SITE', identifier: `https://${site.domain}/` }]]);
      expect(
        g.calls.some((c) => c.method === 'PUT' && c.url.endsWith(encodeURIComponent(`https://${site.domain}/`))),
      ).toBe(true);
      const i = (await integrationFor(site.id, 'gsc'))!;
      expect(i.config.property).toBe(`https://${site.domain}/`);
      expect(i.config.found).toMatchObject({ verifiedBy: method, verifiedAt: 7 });
      expect(after).toEqual([site.id]);
      expect(waiting.has(site.id)).toBe(false);
    }
  });

  test("somebody else's tag: Google says no, and the owner gets the line to add as before", async () => {
    const site = await newSite();
    const g = google({ refuse: { ANALYTICS: 400 } });
    const home = siteAt({ [`https://${site.domain}/`]: { status: 200, text: GTAG } });
    expect(await startFound(site, yes, 'u1', { google: g.fetcher, fetcher: home.fetcher, now: 7 })).toBe('found');
    expect((await integrationFor(site.id, 'gsc'))!.config.property).toBeNull();
    expect(waiting.has(site.id)).toBe(true);
  });

  test('no tag on the site: Google is not asked for nothing', async () => {
    const site = await newSite();
    const g = google();
    expect(
      await startFound(site, yes, 'u1', {
        google: g.fetcher,
        fetcher: siteAt({ [`https://${site.domain}/`]: { status: 200, text: '<head></head>' } }).fetcher,
      }),
    ).toBe('found');
    expect(verified(g)).toEqual([]);
  });

  test('what the site is built with is kept, so the owner is told the one place where the line goes', async () => {
    const site = await newSite();
    const home = siteAt({
      [`https://${site.domain}/`]: { status: 200, text: '<html data-wf-site="1"><head></head></html>' },
    });
    await startFound(site, yes, 'u1', { google: google().fetcher, fetcher: home.fetcher });
    const s = await foundStatus(site, { admin: true, ns: async () => [] });
    expect(s.proof!.way).toMatchObject({
      platform: 'webflow',
      name: 'Webflow',
      paste: `<meta name="google-site-verification" content="${META}" />`,
    });
    expect((await foundStatus(site, { admin: false })).proof).toBeNull();
  });
});

describe('the proof is looked for without anybody pressing Check', () => {
  const at = (asked: number, looked = asked) => ({ asked, looked });
  const MIN = 60_000;

  test('often in the first hour, then less and less', () => {
    expect(nextLook(at(0)) / MIN).toBe(2);
    expect((nextLook(at(0, 2 * 60 * MIN)) - 2 * 60 * MIN) / MIN).toBe(15);
    expect((nextLook(at(0, 3 * 1440 * MIN)) - 3 * 1440 * MIN) / MIN).toBe(240);
  });

  test('it keeps looking while it is not there, and stops the moment it is', async () => {
    waiting.clear();
    const site = await newSite();
    waiting.set(site.id, at(0));
    const answers = ['not-there', 'verified'] as const;
    let k = 0;
    const deps = {
      tired: () => false,
      check: async () =>
        answers[k++] === 'verified'
          ? { state: 'verified' as const, property: 'p', method: 'META' as const }
          : {
              state: 'not-there' as const,
              seen: { at: 1, file: 'missing' as const, meta: 'missing' as const, dns: 'missing' as const },
            },
    };
    expect(await lookAgain(MIN, deps)).toBe(0);
    expect(await lookAgain(2 * MIN, deps)).toBe(1);
    expect(waiting.get(site.id)).toEqual({ asked: 0, looked: 2 * MIN });
    expect(await lookAgain(3 * MIN, deps)).toBe(0);
    expect(await lookAgain(4 * MIN, deps)).toBe(1);
    expect(waiting.has(site.id)).toBe(false);
  });

  test('one website that fails does not stop the others, a busy server waits, and three weeks is enough', async () => {
    waiting.clear();
    const [a, b, old] = [await newSite(), await newSite(), await newSite()];
    waiting.set(a.id, at(0)).set(b.id, at(0));
    const looked: string[] = [];
    const check = async (s: Site) => {
      looked.push(s.id);
      if (s.id === a.id) throw new Error('Google did not answer');
      return { state: 'already' as const, property: 'p' };
    };
    expect(await lookAgain(2 * MIN, { check, tired: () => true })).toBe(0);
    expect(looked).toEqual([]);
    await lookAgain(2 * MIN, { check, tired: () => false });
    expect(looked.sort()).toEqual([a.id, b.id].sort());
    expect([...waiting.keys()]).toEqual([a.id]);
    waiting.set(old.id, at(0, 0));
    await lookAgain(GIVE_UP + MIN, {
      check: async () => {
        throw new Error('never asked');
      },
      tired: () => false,
    });
    expect(waiting.has(old.id)).toBe(false);
  });

  test('after a restart the server knows again who was waiting, and leaves out those who are done', async () => {
    const [open, done, gone] = [await newSite(), await newSite(), await newSite()];
    const now = Date.now();
    await asked(open, {
      askedAt: now - 1000,
      seen: { at: now - 500, file: 'missing', meta: 'missing', dns: 'missing' },
    });
    await asked(done, { askedAt: now - 1000 });
    await saveIntegration(done.id, 'gsc', { config: { property: `sc-domain:${done.domain}` } });
    await asked(gone, { askedAt: now - 1000 });
    await saveIntegration(gone.id, 'gsc', { secret: null });
    waiting.clear();
    await readWaiting(now);
    expect(waiting.get(open.id)).toEqual({ asked: now - 1000, looked: now - 500 });
    expect(waiting.has(done.id)).toBe(false);
    expect(waiting.has(gone.id)).toBe(false);
  });
});

describe('looking for the proof before asking Google', () => {
  const p: Proof = {
    site: 'https://a.example/',
    domain: 'a.example',
    file: FILE,
    meta: META,
    dns: DNS,
    askedAt: 1,
    verifiedBy: null,
    verifiedAt: null,
    seen: null,
  };

  test('the file counts only with its exact words: a site that shows its home page for every address says 200 too', async () => {
    const look = async (map: Parameters<typeof siteAt>[0]) =>
      (await lookForProof(p, { fetcher: siteAt(map).fetcher, txt: noTxt, now: 1 })).file;
    expect(
      await look({ [`https://a.example/${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}\n` } }),
    ).toBe('there');
    expect(
      await look({ [`https://a.example/${FILE}`]: { status: 200, text: '<!doctype html><div id="root"></div>' } }),
    ).toBe('wrong');
    expect(await look({})).toBe('missing');
    expect(
      await lookForProof(p, { fetcher: async (u) => page(u, 0), txt: noTxt }).then((s) => [s.file, s.meta]),
    ).toEqual(['unreachable', 'unreachable']);
  });

  test('the tag counts only in the head, with exactly this content, however its attributes are written', () => {
    expect(hasMeta(`<html><head><meta name="google-site-verification" content="${META}" /></head>`, META)).toBe(true);
    expect(hasMeta(`<head><meta content='${META}' name='google-site-verification'></head>`, META)).toBe(true);
    expect(hasMeta(`<head><meta name=google-site-verification content=${META}></head>`, META)).toBe(true);
    expect(hasMeta(`<head></head><body><meta name="google-site-verification" content="${META}"></body>`, META)).toBe(
      false,
    );
    expect(hasMeta(`<head><meta name="google-site-verification" content="${META}x"></head>`, META)).toBe(false);
  });

  test('the DNS record: there, not yet there, or DNS not answering are three different things', async () => {
    const at = (txt: (n: string) => Promise<string[][]>) =>
      lookForProof({ ...p, file: null, meta: null }, { fetcher: siteAt({}).fetcher, txt }).then((s) => s.dns);
    expect(
      await at(async (name) =>
        name === 'a.example' ? [['v=spf1 -all'], ['google-site-verification=', 'hW9e1nV4c0E1lbmEtJ3x2T9z']] : [],
      ),
    ).toBe('there');
    expect(await at(async () => [['v=spf1 -all']])).toBe('missing');
    expect(await at(noTxt)).toBe('missing');
    expect(
      await at(async () => Promise.reject(Object.assign(new Error('queryTxt ETIMEOUT'), { code: 'ETIMEOUT' }))),
    ).toBe('unreachable');
  });
});

describe('proving the site and adding it to Search Console', () => {
  test('nothing on the site yet: "not there yet", and Google is never asked', async () => {
    const site = await newSite();
    await asked(site);
    const g = google();
    const r = await checkAndVerify(site, {
      google: g.fetcher,
      fetcher: siteAt({}).fetcher,
      txt: noTxt,
      after: async () => {},
    });
    expect(r.state).toBe('not-there');
    expect(g.toGoogle()).toEqual([]);
    expect(((await integrationFor(site.id, 'gsc'))!.config.found as Proof).seen?.file).toBe('missing');
  });

  test('the file is live: Google proves it, the address is added as a property, and its first import starts', async () => {
    const site = await newSite();
    const proof = await asked(site);
    const g = google();
    const after: string[] = [];
    const live = siteAt({ [`${proof.site}${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}` } });
    const r = await checkAndVerify(site, {
      google: g.fetcher,
      fetcher: live.fetcher,
      txt: noTxt,
      now: 9,
      after: async (s) => void after.push(s.id),
    });
    expect(r).toEqual({ state: 'verified', property: `https://${site.domain}/`, method: 'FILE' });
    expect(g.toGoogle().map((c) => [c.method, c.url, c.body])).toEqual([
      [
        'POST',
        'https://www.googleapis.com/siteVerification/v1/webResource?verificationMethod=FILE',
        { site: { type: 'SITE', identifier: `https://${site.domain}/` } },
      ],
      ['PUT', `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(`https://${site.domain}/`)}`, null],
    ]);
    const i = (await integrationFor(site.id, 'gsc'))!;
    const f = i.config.found as Proof;
    expect([i.config.property, f.verifiedBy, f.verifiedAt, i.config.initialSyncDone]).toEqual([
      `https://${site.domain}/`,
      'FILE',
      9,
      false,
    ]);
    expect(after).toEqual([site.id]);
    // Asked again: it is done, and Google isn't asked again.
    expect((await checkAndVerify(site, { google: g.fetcher, fetcher: live.fetcher, txt: noTxt })).state).toBe(
      'already',
    );
    expect(g.toGoogle().length).toBe(2);
  });

  test('the DNS record proves the whole domain, so it goes first and makes a Domain property', async () => {
    const site = await newSite();
    const proof = await asked(site);
    const g = google();
    const live = siteAt({ [`${proof.site}${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}` } });
    const r = await checkAndVerify(site, {
      google: g.fetcher,
      fetcher: live.fetcher,
      txt: async () => [[DNS]],
      after: async () => {},
    });
    expect(r).toEqual({ state: 'verified', property: `sc-domain:${site.domain}`, method: 'DNS_TXT' });
    expect(g.toGoogle()[0]!.body).toEqual({ site: { type: 'INET_DOMAIN', identifier: site.domain } });
  });

  test('Google says no to the file: its words are passed on, the next proof is tried, and nothing is saved as done', async () => {
    const site = await newSite();
    const proof = await asked(site);
    const g = google({ refuse: { FILE: 400 } });
    const live = siteAt({ [`${proof.site}${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}` } });
    const r = await checkAndVerify(site, {
      google: g.fetcher,
      fetcher: live.fetcher,
      txt: noTxt,
      after: async () => {},
    });
    expect(r.state).toBe('google-said-no');
    expect(r.state === 'google-said-no' && r.message).toBe(
      'The necessary verification token could not be found on your site.',
    );
    expect((await integrationFor(site.id, 'gsc'))!.config.property).toBeNull();
    // With the tag in the head as well, the tag is tried after the file and it works.
    const both = siteAt({
      [`${proof.site}${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}` },
      [proof.site]: { status: 200, text: `<head><meta name="google-site-verification" content="${META}"></head>` },
    });
    expect(
      await checkAndVerify(site, { google: g.fetcher, fetcher: both.fetcher, txt: noTxt, after: async () => {} }),
    ).toEqual({ state: 'verified', property: `https://${site.domain}/`, method: 'META' });
  });

  test('proved but not added (Google failed in between): an error to retry, and the site is not marked done', async () => {
    const site = await newSite();
    const proof = await asked(site);
    const live = siteAt({ [`${proof.site}${FILE}`]: { status: 200, text: `google-site-verification: ${FILE}` } });
    await expect(
      checkAndVerify(site, {
        google: google({ addStatus: 500 }).fetcher,
        fetcher: live.fetcher,
        txt: noTxt,
        after: async () => {},
      }),
    ).rejects.toThrow(/didn't add it/);
    expect((await integrationFor(site.id, 'gsc'))!.config.property).toBeNull();
  });

  test('before any Google sign-in there is nothing to check', async () => {
    const site = await newSite();
    expect(await checkAndVerify(site, { google: google().fetcher, fetcher: siteAt({}).fetcher, txt: noTxt })).toEqual({
      state: 'not-asked',
    });
  });
});

describe('no sitemap? make one from the real pages', () => {
  test('home page first, then by visits; only pages that answered 200; private pages, files, queries and other hosts left out', async () => {
    const site = await newSite();
    const o = `https://${site.domain}`;
    const live = siteAt({
      [`${o}/`]: { status: 200, text: '<html>home</html>' },
      [`${o}/pricing`]: { status: 200 },
      [`${o}/blog/a&b`]: { status: 200 },
      [`${o}/moved`]: { status: 200, finalUrl: `${o}/elsewhere` },
      [`${o}/hidden`]: { status: 200, text: '<meta name="robots" content="noindex">' },
    });
    const b = await buildSitemap(site, {
      origin: o,
      fetcher: live.fetcher,
      opened: async () => [
        { path: '/blog/a&b', views: 10 },
        { path: '/pricing', views: 50 },
        { path: '/pricing/', views: 4 },
        { path: '/checkout', views: 99 },
        { path: '/app/settings', views: 30 },
        { path: '/style.css', views: 9 },
        { path: '//evil.example/x', views: 9 },
        { path: '/search?q=x', views: 9 },
        { path: '/old', views: 3 },
        { path: '/moved', views: 2 },
        { path: '/hidden', views: 2 },
      ],
    });
    expect(b.xml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${o}/</loc></url>\n  <url><loc>${o}/pricing</loc></url>\n  <url><loc>${o}/blog/a&amp;b</loc></url>\n</urlset>\n`,
    );
    expect([b.count, b.left]).toEqual([3, { broken: 1, moved: 1, hidden: 1, unchecked: 0, over: 0 }]);
    expect(b.robotsLine).toBe(`Sitemap: ${o}/sitemap.xml`);
    // Never opened: what isn't a page of this site.
    expect(live.asked.some((u) => /checkout|settings|style\.css|evil|search/.test(u))).toBe(false);
  });

  test("pages the sitemap or site check already opened aren't opened again, and their answer counts", async () => {
    const site = await newSite();
    const o = `https://${site.domain}`;
    const check = {
      state: 'done',
      startedAt: 1,
      finishedAt: Date.now(),
      found: false,
      sources: [],
      problems: [],
      total: 0,
      checked: 2,
      pages: [
        { path: '/listed', state: 'ok', code: 200, google: 'unknown' },
        { path: '/gone', state: 'broken', code: 404, google: 'unknown' },
      ],
      missing: [],
      robotsPoints: false,
      bing: { ready: false, told: 0, waiting: 0 },
      google: {
        connected: false,
        canSubmit: false,
        property: null,
        sitemap: null,
        inspected: 0,
        listed: 0,
        consoleUrl: null,
      },
    };
    await db.run(
      'INSERT INTO grow_sitemap (site_id, result, finished_at) VALUES (?, ?, ?)',
      site.id,
      JSON.stringify(check),
      check.finishedAt,
    );
    await db.run(
      "INSERT INTO audits (id, site_id, status, trigger, started_at, finished_at, pages_limit) VALUES (?, ?, 'done', 'manual', ?, ?, 100)",
      `a-${site.id}`,
      site.id,
      Date.now(),
      Date.now(),
    );
    await db.run(
      'INSERT INTO audit_pages (audit_id, url, status, final_url) VALUES (?, ?, 200, ?), (?, ?, 500, ?)',
      `a-${site.id}`,
      `${o}/about`,
      `${o}/about`,
      `a-${site.id}`,
      `${o}/broken`,
      `${o}/broken`,
    );
    const live = siteAt({ [`${o}/`]: { status: 200 } });
    const b = await buildSitemap(site, { origin: o, fetcher: live.fetcher, opened: async () => [] });
    expect(b.xml.match(/<loc>[^<]+<\/loc>/g)).toEqual([
      `<loc>${o}/</loc>`,
      `<loc>${o}/about</loc>`,
      `<loc>${o}/listed</loc>`,
    ]);
    expect(live.asked).toEqual([`${o}/`]);
    expect(b.left.broken).toBe(2);
  });

  test('pages nothing could open in time are left out and counted, never put in unchecked', async () => {
    const site = await newSite();
    const o = `https://${site.domain}`;
    const b = await buildSitemap(site, {
      origin: o,
      fetcher: siteAt({}).fetcher,
      deadlineMs: -1,
      opened: async () => [{ path: '/a', views: 1 }],
    });
    expect([b.count, b.left.unchecked]).toEqual([0, 2]);
  });

  test('at most 50,000 addresses in one file, as the sitemaps protocol says', () => {
    const xml = sitemapXml(
      'https://a.example',
      Array.from({ length: MAX_URLS + 5 }, (_, i) => `/p${i}`),
    );
    expect(xml.match(/<loc>/g)?.length).toBe(MAX_URLS);
  });
});

describe('the four steps', () => {
  const base: TrackInput = {
    domain: 'a.example',
    sitemap: { checked: true, running: false, found: false, total: 0, sentToGoogle: false },
    google: { available: true, asked: false, property: null },
    bing: { indexnow: false, said: false },
  };
  const states = (t: TrackInput) => trackOf(t).map((s) => `${s.id}:${s.state}`);

  test('a brand new site: the sitemap and Google can start now; the proof and Bing wait', () => {
    expect(states(base)).toEqual(['sitemap:next', 'google:next', 'proof:waiting', 'bing:waiting']);
  });
  test('signed in to Google: the proof is next', () => {
    expect(states({ ...base, google: { ...base.google, asked: true } })).toEqual([
      'sitemap:next',
      'google:done',
      'proof:next',
      'bing:waiting',
    ]);
  });
  test('proven: Bing is next, and IndexNow or the owner saying so makes it done', () => {
    const proven = {
      ...base,
      sitemap: { ...base.sitemap, found: true, total: 12, sentToGoogle: true },
      google: { available: true, asked: true, property: 'sc-domain:a.example' },
    };
    expect(states(proven)).toEqual(['sitemap:done', 'google:done', 'proof:done', 'bing:next']);
    expect(trackOf(proven)[0]!.line).toBe('Google has your list of 12 pages.');
    expect(states({ ...proven, bing: { indexnow: true, said: false } }).at(-1)).toBe('bing:done');
    expect(states({ ...proven, bing: { indexnow: false, said: true } }).at(-1)).toBe('bing:done');
  });
  test('no sitemap on the site, but we keep a map: that step is done, with nothing to add', () => {
    expect(trackOf({ ...base, map: { pages: 38, sent: false } })[0]).toEqual({
      id: 'sitemap',
      state: 'done',
      line: 'We keep it for you: 38 pages. No file to add.',
    });
    expect(trackOf({ ...base, map: { pages: 1, sent: true } })[0]!.line).toBe('Google has our map of your 1 page.');
    // An empty map helps nobody.
    expect(trackOf({ ...base, map: { pages: 0, sent: false } })[0]!.state).toBe('next');
    // The site's own list comes first when it has one.
    expect(
      trackOf({ ...base, sitemap: { ...base.sitemap, found: true, total: 12 }, map: { pages: 38, sent: true } })[0]!
        .line,
    ).toBe('Your sitemap lists 12 pages.');
  });
  test("a sitemap check that couldn't read the site doesn't say there is no sitemap", () => {
    expect(trackOf({ ...base, sitemap: { ...base.sitemap, failed: true } })[0]).toEqual({
      id: 'sitemap',
      state: 'next',
      line: "We couldn't read your site. Check again.",
    });
  });
  test('Google sign-in not switched on: the Google step waits and says why', () => {
    expect(trackOf({ ...base, google: { ...base.google, available: false } })[1]).toEqual({
      id: 'google',
      state: 'waiting',
      line: "Google sign-in isn't switched on here yet.",
    });
  });
});

describe("where the domain's DNS is changed", () => {
  test('known nameservers name their place; a subdomain is looked up at its parent; unknown ones give nothing', async () => {
    const ns = (map: Record<string, string[]>) => async (name: string) => {
      if (map[name]) return map[name]!;
      throw Object.assign(new Error('queryNs ENODATA'), { code: 'ENODATA' });
    };
    expect(
      await dnsHost('cf.example', ns({ 'cf.example': ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] })),
    ).toEqual({ name: 'Cloudflare', url: 'https://dash.cloudflare.com/?to=/:account/:zone/dns/records' });
    expect(await dnsHost('blog.nc.example', ns({ 'nc.example': ['dns1.registrar-servers.com.'] }))).toEqual({
      name: 'Namecheap',
      url: 'https://ap.www.namecheap.com/Domains/DomainControlPanel/blog.nc.example/advancedns',
    });
    expect(await dnsHost('own.example', ns({ 'own.example': ['ns1.own.example'] }))).toBeNull();
  });
});

describe('get_found, for the owner AI', () => {
  const plan = (site: Site, deps: Parameters<typeof agentPlan>[2] = {}, deployed = false) =>
    agentPlan(
      site,
      { deployed, signInLink: 'https://app.example/?found=google', dashboard: 'https://app.example/' },
      {
        ns: async () => [],
        sitemap: async () => ({
          origin: `https://${site.domain}`,
          url: `https://${site.domain}/sitemap.xml`,
          xml: '<urlset/>',
          count: 3,
          left: { broken: 0, moved: 0, hidden: 0, unchecked: 0, over: 0 },
          robotsLine: `Sitemap: https://${site.domain}/sitemap.xml`,
          builtAt: Date.now(),
        }),
        indexKey: async () => ({ key: 'k123', keyFileUrl: `https://${site.domain}/k123.txt`, verified: false }),
        indexVerify: async () => ({ ok: false, message: 'The file returned status 404.' }),
        live: async () => ({
          live: false,
          url: `https://${site.domain}/sitemap.xml`,
          robots: false,
          why: 'It answers 404: not deployed yet.',
        }),
        ...deps,
      },
    );

  // Google sign-in is switched on for these, the way a server with GOOGLE_CLIENT_ID has it.
  const had = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
  const put = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = 'test-client';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  });
  afterAll(() => {
    put('GOOGLE_CLIENT_ID', had.id);
    put('GOOGLE_CLIENT_SECRET', had.secret);
  });

  test('before the Google sign-in: one link for the owner, and the files it can add already', async () => {
    const site = await newSite();
    const r = await plan(site);
    expect(r.owner_step).toContain('https://app.example/?found=google');
    expect(r.files_to_add.map((f) => [f.path, f.contents])).toEqual([
      ['public/sitemap.xml', '<urlset/>'],
      ['public/k123.txt', 'k123'],
    ]);
    expect(r.robots_txt_line).toBe(`Sitemap: https://${site.domain}/sitemap.xml`);
    // Google's file comes after the sign-in, so the AI waits for it: one deploy, not two.
    expect(r.then).toContain('Send the owner the link');
  });

  test('we keep a map of the site: no sitemap file and no robots line are handed over', async () => {
    const site = await newSite();
    await db.run(
      'INSERT INTO site_maps (site_id, key, origin, count, built_at) VALUES (?, ?, ?, 7, ?)',
      site.id,
      `key-${site.id}`,
      `https://${site.domain}`,
      Date.now(),
    );
    const r = await plan(site);
    expect(r.steps[0]).toEqual({
      step: 'sitemap',
      state: 'done',
      line: 'We keep it for you: 7 pages. No file to add.',
    });
    expect(r.files_to_add.map((f) => f.path)).toEqual(['public/k123.txt']);
    expect(r.robots_txt_line).toBeUndefined();
    // Deployed: it doesn't go looking for a sitemap nobody was asked to add.
    expect((await plan(site, {}, true)).checked?.sitemap).toBeUndefined();
  });

  test("Google sign-in not switched on here: it says so, and still hands over what doesn't need Google", async () => {
    const site = await newSite();
    process.env.GOOGLE_CLIENT_ID = '';
    try {
      const r = await plan(site);
      expect(r.owner_step).toContain("isn't switched on");
      expect(r.files_to_add.map((f) => f.path)).toEqual(['public/sitemap.xml', 'public/k123.txt']);
    } finally {
      process.env.GOOGLE_CLIENT_ID = 'test-client';
    }
  });

  test("after it: Google's file comes with the others, so everything goes out in one deploy", async () => {
    const site = await newSite();
    await asked(site);
    const r = await plan(site);
    expect(r.owner_step).toBeUndefined();
    expect(r.files_to_add.map((f) => f.path)).toEqual(['public/sitemap.xml', 'public/k123.txt', `public/${FILE}`]);
    expect(r.files_to_add[2]!.contents).toBe(`google-site-verification: ${FILE}`);
    expect(r.or_instead_of_google_file?.dns_txt_record).toEqual({ name: site.domain, value: DNS });
    expect(r.then).toContain('deployed: true');
  });

  test('deployed, and the sitemap is live: it is not handed over again', async () => {
    const site = await newSite();
    await asked(site);
    const r = await plan(
      site,
      {
        google: google().fetcher,
        fetcher: siteAt({}).fetcher,
        txt: noTxt,
        after: async () => {},
        live: async () => ({ live: true, url: `https://${site.domain}/sitemap.xml`, robots: true, why: null }),
      },
      true,
    );
    expect(r.checked?.sitemap).toBe(
      `Live at https://${site.domain}/sitemap.xml. Reading it now, then it goes to Google and IndexNow by itself.`,
    );
    expect(r.files_to_add.map((f) => f.path)).toEqual(['public/k123.txt', `public/${FILE}`]);
    expect(r.robots_txt_line).toBeUndefined();
  });

  test('deployed: it looks at the live site itself and says what is not there yet', async () => {
    const site = await newSite();
    await asked(site);
    const r = await plan(
      site,
      { google: google().fetcher, fetcher: siteAt({}).fetcher, txt: noTxt, after: async () => {} },
      true,
    );
    expect(r.checked).toEqual({
      sitemap: 'Not live yet: It answers 404: not deployed yet.',
      bing: 'IndexNow file not live yet: The file returned status 404.',
      google: 'Not there yet. Add the file (or the DNS record), deploy, then check again.',
    });
  });
});
