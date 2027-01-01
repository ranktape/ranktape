import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-guard-'));

const { createApp } = await import('./app');
const { createSite, db } = await import('./db/app');
const { createApiKey, createSession, createTeam, createUser } = await import('./auth/accounts');
const { config } = await import('./config');

const PUBLIC: Record<string, string> = {
  'POST /api/event': "visits from the tag on customers' sites",
  'OPTIONS /api/event': 'the browser asks before sending a visit',
  'OPTIONS /api/rec': 'the browser asks before sending a locked piece of a recording',
  'POST /api/bot': 'search robots seen by the tag',
  'OPTIONS /api/bot': 'the browser asks before sending',
  'GET /api/bot.gif': 'the no-script beacon',
  'OPTIONS /api/view/:token': 'the browser asks before a live page view',
  'OPTIONS /mcp': 'AI apps ask before connecting',
  'POST /api/screen-error': 'a dashboard screen that failed to draw tells us, rate-limited',
  'GET /api/proof': 'the public proof page as JSON: shares and days for all sites together, nothing about one site',
  'GET /mcp/server-card': 'who we are and where to connect, for AI apps: the same words as in the public MCP registry',
  'OPTIONS /mcp/server-card': 'the browser asks before reading it',
  'GET /.well-known/ai-catalog.json': 'where that card is, for an AI app that knows only our domain',
  'GET /.well-known/mcp.json': 'the card again, where AI apps looked before the standard was settled',
  'GET /.well-known/mcp/server-card.json': 'the same',
  'GET /.well-known/agent-skills/index.json': 'the three skills our plugins carry, with a fingerprint each',
  'GET /.well-known/agent-skills/:name/SKILL.md': 'one of those files',
  'GET /.well-known/security.txt': 'sends to the page that says where to report a hole',
  'GET /.well-known/oauth-protected-resource': 'how AI apps find our sign-in',
  'GET /.well-known/oauth-protected-resource/mcp': 'the same, for the MCP address',
  'GET /.well-known/oauth-authorization-server': "the sign-in server's description",
  'GET /api/auth/me': 'says nobody is signed in',
  'POST /api/auth/logout': 'signing out works even when already signed out',
  'POST /api/auth/signup': 'anyone may make an account (rate-limited per address)',
  'POST /api/auth/magic': 'a sign-in code by email; always says "sent", so nobody can learn who has an account',
  'POST /api/auth/passkey/start':
    'a random question for a passkey to sign; says nothing about who has one (rate-limited per address)',
  'POST /api/auth/forgot': 'always says "sent", so nobody can learn who has an account',
  'GET /api/letters/off': 'the page an "no more letters" link opens; opening it changes nothing',
  'POST /api/letters/off': "no more letters, by a key only that person's mail has; the same answer for a wrong one",
  'POST /api/letters/heard': 'our mail service telling what became of a mail; anything it did not sign is refused',
  'GET /api/auth/code/mail':
    'what became of the code this very browser asked for (its own cookie); nothing for anyone else',
  'GET /api/auth/today':
    "what Google Search is doing today, from Google's own public page: shown beside the sign-in form",
  'GET /api/rewind':
    'tells anyone how a website was built, from public old copies of the web (rate-limited, whole domains only); it holds nothing of ours or of a customer',
  'GET /api/rewind/today':
    'opens the first page of a public website, as any browser could, and says which questions it answers (rate-limited by who asks and by website); it holds nothing of ours or of a customer',
  'GET /api/human': 'how many robots were sent to the test shop and what became of them: seven numbers, nobody named',
  'GET /api/human/me': 'tells whoever asks what our door sees of them, as any website could; nothing is kept',
  'POST /api/human':
    'opens a test shop for a day, for anyone (rate-limited, 5,000 at once); it holds nothing of ours or of a customer',
  'GET /api/human/room/:key': 'who came to one test shop, for whoever holds its long random key; no addresses in it',
  'POST /api/human/room/:key': 'the holder of that key says what a visitor to their test shop really was',
  'POST /api/human/hit/:id':
    'our tag inside a test shop (rate-limited per address and in all, 64 KB at most); kept in memory for a day',
  'GET /h/:id/:page?': 'the test shop itself: three small pages for robots, and everybody else is sent to ranktape.com',
  'GET /api/google-file':
    "a website's WordPress plugin asks whether a file name it was asked for is the one Google gave for that website; whoever asks must have the name already, and it is made to be published (rate-limited by who asks)",
  'GET /api/gaps':
    'what people type about a thing and how many websites have made that page, for anyone (rate-limited by who asks, one at a time); it holds nothing of ours or of a customer',
  'GET /api/road':
    'the shortest road between two websites on the public map of the web, for anyone (rate-limited by who asks, a few at once); it holds nothing of ours or of a customer',
  'GET /api/road/closer':
    'which public websites link to others like it and not to it, from the same map and with the same limits',
  'GET /api/first-links':
    'says which public directories link to any website on the public map of the web, for anyone, with the limits of the strength below; it holds nothing of ours or of a customer',
  'GET /api/strength':
    'says where any website stands on the public map of the web and who links to it, for anyone (rate-limited by who asks and in all); it holds nothing of ours or of a customer',
  'GET /api/peek':
    'opens a public web page for anyone and says what a reader without JavaScript gets (rate-limited, private addresses refused); it holds nothing of ours or of a customer',
  'GET /api/move/:token':
    'a whole website on its way to another RankTape: the long random link its owner made is the key, it is good for a day and for that website alone, only its print is kept, and a wrong one gets a 404',
  'POST /api/report/:token/reply':
    "a client's answer on their report: the long secret in the link is the key, and a wrong one gets a 404",
  'POST /api/waitlist': 'anyone may ask for a place on the waitlist (rate-limited); the answer never says who is on it',
  'POST /api/waitlist/leave': "off the list, by a key only that person's mail has; the same answer for a wrong one",
  'OPTIONS /api/waitlist': 'the browser asks before our website sends an email address',
  'OPTIONS /api/waitlist/confirm': 'the same',
  'OPTIONS /api/waitlist/leave': 'the same',
  'POST /api/cli/device': 'the CLI starts a sign-in the person approves in their browser',
  'POST /oauth/revoke': 'ending a token always answers OK (RFC 7009)',
  'GET /oauth/ranktape.json':
    'who we are, for companies that read it from our own address: names and addresses, no secret',
  'POST /api/github/webhook':
    "GitHub's messages: nothing is read before its signature, made with our app's webhook secret, is checked",
  'POST /api/vercel/webhook':
    "Vercel's deliveries: nothing is read before its signature, made with our Vercel client secret, is checked",
  'POST /api/posthog/deliveries/:id/:token':
    "PostHog's deliveries of the events an owner chose: nothing is read before its Standard Webhooks signature (or, unsigned, the address's long secret part) is checked",
  'POST /api/vercel/drain/:id':
    "Vercel's log drain: nothing is read before its signature, made with that connection's drain secret, is checked",
};

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

test('a stranger gets nothing from any address that is not public on purpose', async () => {
  const stamp = Date.now().toString(36);
  const user = await createUser({
    email: `guard-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Guard team', user.id);
  made.teams.push(team.id);
  const site = await createSite({ domain: `guard-${stamp}.example`, teamId: team.id });
  const key = await createApiKey(team.id, 'guard', 'read', user.id);
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

  const seen = new Set<string>();
  const answered: string[] = [];
  const unguarded: string[] = [];
  for (const r of app.routes) {
    const name = `${r.method} ${r.path}`;
    if (seen.has(name) || !/^\/(api|mcp|oauth|\.well-known)/.test(r.path) || r.path.includes('*')) continue;
    seen.add(name);
    const path = r.path
      .replace(/(\/api\/sites\/):[a-zA-Z_]+/, `$1${site.id}`)
      .replace(/(\/api\/teams\/):[a-zA-Z_]+/, `$1${team.id}`)
      .replace(/\/:(keyId|key)\b/, `/${key.apiKey.id}`)
      .replace(/:[a-zA-Z_]+(\{[^}]*\})?/g, 'x1y2z3');
    const body = JSON.stringify({
      domain: `guard-${stamp}.example`,
      teamId: team.id,
      name: 'x',
      email: `x-${stamp}@example.com`,
    });
    for (const method of r.method === 'ALL' ? ['GET', 'POST'] : [r.method]) {
      const res = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
      });
      const shown = `${method} ${r.path}`;
      if (res.status < 300 && !PUBLIC[shown]) answered.push(`${res.status} ${shown}`);
      if (/^\/api\/(sites|teams)\/:/.test(r.path) && res.status !== 401 && res.status !== 403)
        unguarded.push(`${res.status} ${shown}`);
      if (shown === 'GET /api/auth/me') expect((await res.json()).user ?? null).toBeNull();
    }
  }
  expect(seen.size).toBeGreaterThan(250);
  expect(answered).toEqual([]);
  expect(unguarded).toEqual([]);
});

test("a key from another workspace gets nothing from any of a site's addresses", async () => {
  const stamp = Date.now().toString(36) + 'w';
  const owner = await createUser({
    email: `owner-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const other = await createUser({
    email: `other-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(owner.id, other.id);
  const team = await createTeam('Owner team', owner.id);
  const otherTeam = await createTeam('Other team', other.id);
  made.teams.push(team.id, otherTeam.id);
  const site = await createSite({ domain: `owned-${stamp}.example`, teamId: team.id });
  const key = await createApiKey(otherTeam.id, 'other', 'write', other.id);
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

  const seen = new Set<string>();
  const answered: string[] = [];
  for (const r of app.routes) {
    const name = `${r.method} ${r.path}`;
    if (seen.has(name) || !/^\/api\/sites\/:/.test(r.path) || r.path.includes('*')) continue;
    seen.add(name);
    const path = r.path
      .replace(/(\/api\/sites\/):[a-zA-Z_]+/, `$1${site.id}`)
      .replace(/:[a-zA-Z_]+(\{[^}]*\})?/g, 'x1y2z3');
    const body = JSON.stringify({ domain: `owned-${stamp}.example`, name: 'x', email: `x-${stamp}@example.com` });
    for (const method of r.method === 'ALL' ? ['GET', 'POST'] : [r.method]) {
      const res = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key.key}` },
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
      });
      const text = await res.text();
      if (res.status < 300 || ![401, 403, 404].includes(res.status) || text.includes(site.id))
        answered.push(`${res.status} ${method} ${r.path}`);
    }
  }
  expect(seen.size).toBeGreaterThan(150);
  expect(answered).toEqual([]);
});

const LOOKING: Record<string, string> = {
  'POST /api/sites/:site/funnels/run': 'counts a funnel and gives the numbers back; nothing is saved',
  'POST /api/sites/:site/links/suggest': 'proposes the words of a link; making one needs a member',
  'POST /api/sites/:site/grow/sitemap/freshen':
    'opening the Pages screen has our own list compared again, at most every ten minutes',
  'POST /api/sites/:site/keys/shares':
    "puts the recording key behind their own passkey; somebody else's needs an admin (rec/keys.ts)",
  'DELETE /api/sites/:site/keys/shares/:id':
    "takes their own passkey off again; somebody else's needs an admin (rec/keys.ts)",
};

test('somebody from another workspace, and somebody who may only look, can change nothing', async () => {
  const stamp = Date.now().toString(36) + 'v';
  const person = async (name: string) => {
    const user = await createUser({
      email: `${name}-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    made.users.push(user.id);
    return { id: user.id, cookie: `omh_s=${await createSession(user.id)}` };
  };
  const [owner, looks, other] = [await person('boss'), await person('looks'), await person('elsewhere')];
  const team = await createTeam('Boss team', owner.id);
  made.teams.push(team.id, (await createTeam('Elsewhere team', other.id)).id);
  await db.run(
    "INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    team.id,
    looks.id,
    Date.now(),
  );
  const site = await createSite({ domain: `boss-${stamp}.example`, teamId: team.id });
  const key = await createApiKey(team.id, 'boss', 'read', owner.id);
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

  const seen = new Set<string>();
  const wrong: string[] = [];
  for (const r of app.routes) {
    const name = `${r.method} ${r.path}`;
    if (seen.has(name) || !/^\/api\/(sites|teams)\/:/.test(r.path) || r.path.includes('*') || r.method === 'ALL')
      continue;
    seen.add(name);
    const path = r.path
      .replace(/(\/api\/sites\/):[a-zA-Z_]+/, `$1${site.id}`)
      .replace(/(\/api\/teams\/):[a-zA-Z_]+/, `$1${team.id}`)
      .replace(/\/:(keyId|key)\b/, `/${key.apiKey.id}`)
      .replace(/:[a-zA-Z_]+(\{[^}]*\})?/g, 'x1y2z3');
    const reads = r.method === 'GET' || r.method === 'HEAD';
    const body = reads
      ? undefined
      : JSON.stringify({ domain: `boss-${stamp}.example`, name: 'x', email: `x-${stamp}@example.com`, role: 'owner' });
    const ask = (cookie: string) =>
      app.request(path, {
        method: r.method,
        headers: { 'content-type': 'application/json', origin: config.appOrigin, cookie },
        body,
      });
    const far = await ask(other.cookie);
    const said = await far.text();
    if (![403, 404].includes(far.status) || said.includes(site.id) || said.includes(owner.id))
      wrong.push(`elsewhere: ${far.status} ${name}`);
    if (reads || LOOKING[name]) continue;
    const near = await ask(looks.cookie);
    if (near.status !== 403) wrong.push(`only looks: ${near.status} ${name}`);
  }
  expect(seen.size).toBeGreaterThan(170);
  expect(wrong).toEqual([]);
}, 60_000);
