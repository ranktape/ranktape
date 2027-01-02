import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { createApp } from '../app';
import { createSite } from '../db/app';
import { eventBuffer } from '../db/clickhouse';
import { processHit } from './collect';
import { remember, takenRecently } from './dedup';
import { ledger } from './ledger';

/**
 * The door (app.ts handleIngest) and the ledger, through the real app: every hit is written down once, and
 * the properties a visit count rests on hold for any hits fast-check can think of.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
let ip = 0;
const send = (body: unknown, opts: { ua?: string; origin?: string } = {}) =>
  app.fetch(
    new Request('http://localhost:3300/api/event', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: {
        'content-type': 'text/plain',
        'user-agent': opts.ua ?? UA,
        'x-forwarded-for': `198.18.${(++ip >> 8) & 255}.${ip & 255}`,
        ...(opts.origin ? { origin: opts.origin } : {}),
      },
    }),
  );
// The ledger is the server's own; the hits of this file and of others in the same run all go in it.
const balance = () => ledger.balance(eventBuffer.held());
const delta = <T extends object>(before: T, after: T) =>
  Object.fromEntries(
    Object.entries(after).map(([k, v]) => [
      k,
      typeof v === 'number' ? v - ((before as Record<string, number>)[k] ?? 0) : v,
    ]),
  );

beforeAll(async () => {
  await createSite({ domain: 'door.test', timezone: 'UTC' });
  await createSite({ domain: 'repeats.test', timezone: 'UTC' });
  await createSite({ domain: 'bots.test', timezone: 'UTC' });
});

describe('the door writes every hit in the ledger', () => {
  test('each way a hit can go has its own number, and they add up', async () => {
    const before = balance();
    const page = { s: 'door.test', t: 'pageview', u: 'https://door.test/', vid: 'doorvisitor01', i: 'doorhit00001' };
    expect((await send('{not json')).status).toBe(400);
    await send({ ...page, s: 'nowhere.test', u: 'https://nowhere.test/' });
    await send(page, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)' });
    await send({ ...page, u: 'https://copy-of-door.test/' });
    await send(page);
    await send(page);
    await send({ ...page, t: 'ping', i: 'doorhit00002' });
    await send({ ...page, t: 'engagement', vid: 'doorvisitor02', i: 'doorhit00003', e: { ms: 1000 } });
    await send({ ...page, i: 'doorhit00004' }, { origin: 'https://someone-else.test' });
    const after = balance();
    const d = delta(before, after) as Record<string, number>;
    expect([d.received, d.refused, d.repeat, d.pings, d.taken]).toEqual([9, 6, 1, 1, 1]);
    expect(delta(before.byReason, after.byReason)).toMatchObject({
      bad_json: 1,
      unknown_site: 1,
      bot: 1,
      host: 1,
      stale: 1,
      origin: 1,
    });
    expect(after.unbalanced).toBe(0);
  });
});

describe('properties of the door (fast-check)', () => {
  let run = 0;
  test('a hit sent any number of times counts once, in any order', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ id: fc.integer({ min: 0, max: 4 }), type: fc.constantFrom('pageview', 'event') }), {
          minLength: 1,
          maxLength: 12,
        }),
        async (hits) => {
          const prefix = `rp${++run}x`;
          const before = balance();
          for (const h of hits)
            await send({
              s: 'repeats.test',
              t: h.type,
              n: 'Signup',
              u: 'https://repeats.test/',
              vid: `${prefix}visitor`,
              i: `${prefix}id${h.id}000`,
            });
          const after = balance();
          const ids = new Set(hits.map((h) => h.id));
          const saved = [...eventBuffer.held()].filter((r) => r.eid?.startsWith(prefix)).map((r) => r.eid);
          expect(saved.length).toBe(ids.size);
          expect(new Set(saved).size).toBe(ids.size);
          expect([after.taken - before.taken, after.repeat - before.repeat]).toEqual([
            ids.size,
            hits.length - ids.size,
          ]);
          expect(after.unbalanced).toBe(0);
        },
      ),
      { numRuns: 40 },
    );
  });

  // The memory of ids is two generations of 15 minutes (dedup.ts). Planted: forgetting the older generation
  // when the window turns (`previous = new Set()`); fast-check found a hit sent again 10 seconds later, just
  // after the memory turned over, taken twice.
  test('a repeat within 15 minutes of the first arrival is always caught, whenever the memory turns over', async () => {
    let base = Date.now() + 3_600_000;
    await fc.assert(
      fc.property(
        fc.array(fc.record({ id: fc.integer({ min: 0, max: 3 }), wait: fc.integer({ min: 0, max: 20 * 60_000 }) }), {
          minLength: 1,
          maxLength: 30,
          size: 'max',
        }),
        (arrivals) => {
          base += 10 * 3_600_000;
          const prefix = `dd${base}x`;
          const first = new Map<number, number>();
          let now = base;
          for (const a of arrivals) {
            now += a.wait;
            const caught = takenRecently(prefix + a.id, now);
            const t0 = first.get(a.id);
            if (t0 !== undefined && now - t0 < 15 * 60_000) expect(caught).toBe(true);
            if (!caught) {
              remember(prefix + a.id, now);
              first.set(a.id, now);
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  const BOTS = [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36',
    'curl/8.7.1',
    'python-requests/2.32.3',
    'Go-http-client/2.0',
    '',
  ];
  const humanHit = fc.record({
    t: fc.constantFrom('pageview', 'event', 'engagement', 'identify', 'ping', 'clicks'),
    path: fc.constantFrom('/', '/pricing', '/blog/a'),
    wait: fc.integer({ min: 0, max: 120_000 }),
  });

  // Planted: letting a bot through unless it opens a page (`bot.isBot && p.t === 'pageview'` in collect.ts);
  // fast-check shrank it to Googlebot's live ping keeping a person's visit open.
  test('a bot never becomes a row, whatever it sends, and bots mixed in never change the people', async () => {
    let n = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(humanHit, { minLength: 1, maxLength: 8 }),
        fc.array(fc.record({ at: fc.nat(), ua: fc.constantFrom(...BOTS), hit: humanHit }), { maxLength: 8 }),
        async (people, bots) => {
          const t0 = Date.UTC(2026, 11, 1) + ++n * 86_400_000;
          const rowsOf = async (tag: string, withBots: boolean) => {
            const kinds: string[] = [];
            let now = t0;
            const queue = people.map((h) => ({ h, ua: UA, bot: false }));
            if (withBots)
              for (const b of bots) queue.splice(b.at % (queue.length + 1), 0, { h: b.hit, ua: b.ua, bot: true });
            for (const { h, ua, bot } of queue) {
              now += h.wait;
              const r = await processHit(
                {
                  s: 'bots.test',
                  t: h.t,
                  u: `https://bots.test${h.path}`,
                  vid: `${tag}${n}visitor`,
                  n: 'Signup',
                  id: { k: 'x' },
                  c: [{ s: 'a' }],
                  e: { ms: 1000 },
                },
                { ua, ip: '203.0.113.50', now },
              );
              if (bot) expect(r.ok).toBe(false);
              else if (r.ok) kinds.push(`${r.kind}:${r.event ? 'row' : ''}`);
            }
            return kinds;
          };
          expect(await rowsOf('withbots', true)).toEqual(await rowsOf('alone', false));
        },
      ),
      { numRuns: 60 },
    );
  });
});

/**
 * The tag lets go of a hit only on an answer that can only be ours: taken, "not a hit" (400) or "too big"
 * (413). So the door never says no with any other number: the tag would send that hit again for a day.
 */
test('the door and the tag agree on which answers are final', () => {
  const door = readFileSync(new URL('../app.ts', import.meta.url), 'utf8').match(
    /^async function door\([\s\S]*?^}/m,
  )![0];
  const said = [...new Set([...door.matchAll(/c\.body\(null, (\d+)/g)].map((m) => Number(m[1])))].sort();
  expect(said).toEqual([202, 400, 413, 429]);
  expect(door.match(/c\.(json|text|html|redirect|notFound)\(|new Response\(/g)).toBeNull();
  const tag = readFileSync(new URL('../../../../packages/tracker/src/rt.ts', import.meta.url), 'utf8');
  expect(tag).toContain('if (!r.ok && r.status !== 400 && r.status !== 413) throw 0;');
});
