import { beforeAll, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite } from '../db/app';
import { HOUR, hourOf, Ledger, ledger } from './ledger';
import { receiptFrom } from './receipt';

/**
 * The receipt under Home's numbers (receipt.ts): hits through the real door, read back the way the endpoint
 * reads them (the saved rows plus what this server has not saved yet).
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
let ip = 0;
const send = (body: unknown, ua = UA) =>
  app.fetch(
    new Request('http://localhost:3300/api/event', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'text/plain',
        'user-agent': ua,
        'x-forwarded-for': `198.19.${(++ip >> 8) & 255}.${ip & 255}`,
      },
    }),
  );
let site = '';
beforeAll(async () => {
  site = (await createSite({ domain: 'receipt.test', timezone: 'UTC' })).id;
});
const none = { neverArrived: null, newest: null, since: null };

test('hits through the door make a receipt whose parts add up to what arrived', async () => {
  const page = {
    s: 'receipt.test',
    t: 'pageview',
    u: 'https://receipt.test/',
    vid: 'rcptvisitor01',
    i: 'rcpthit00001',
  };
  await send(page);
  await send(page);
  await send({ ...page, i: 'rcpthit00002' }, 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)');
  await send({ ...page, t: 'ping', i: 'rcpthit00003' });
  await send({ ...page, u: 'https://receipt.test/pricing', i: 'rcpthit00004' });
  await send({ ...page, u: 'https://copy-of-receipt.test/', i: 'rcpthit00005' });
  const now = Date.now();
  const r = receiptFrom(ledger.unsaved(site, now - HOUR, now + HOUR, now), { from: 0, to: 0, ...none });
  expect([r.arrived, r.repeats, r.pings, r.counted, r.off]).toEqual([6, 1, 1, 2, 0]);
  // A tie keeps the ledger's own order (REFUSALS).
  expect(r.keptOut.map((k) => [k.reason, k.n])).toEqual([
    ['host', 1],
    ['bot', 1],
  ]);
});

test('kept-out reasons come biggest first, in words; a part that went missing shows as off, never hidden', () => {
  const r = receiptFrom(
    { received: 10, 'refused:bot': 3, 'refused:stale': 1, repeat: 1, pings: 1, taken: 4, lost: 0 },
    { from: 0, to: 0, ...none },
  );
  expect(r.keptOut).toEqual([
    { reason: 'bot', words: 'a bot', n: 3 },
    { reason: 'stale', words: 'for a visit that had ended', n: 1 },
  ]);
  expect(r.off).toBe(0);
  expect(receiptFrom({ received: 10, taken: 7 }, { from: 0, to: 0, ...none }).off).toBe(3);
  // Nothing at all: zeros, not a crash.
  expect(receiptFrom({}, { from: 0, to: 0, ...none })).toMatchObject({ arrived: 0, counted: 0, keptOut: [], off: 0 });
});

test("what this server hasn't saved is read for the asked hours only, and a save moves it to the database", () => {
  const l = new Ledger();
  const now = Date.UTC(2026, 11, 22, 15, 20);
  const row = {};
  l.hit('s1', 'bot', now - 2 * HOUR);
  l.taken('s1', row, now);
  l.hit('s2', 'repeat', now);
  expect(l.unsaved('s1', hourOf(now), now + HOUR, now)).toEqual({ received: 1, taken: 1 });
  expect(l.unsaved('s1', now - 3 * HOUR, now + HOUR, now)).toEqual({ received: 2, 'refused:bot': 1, taken: 1 });
  // A day that ended before these hours sees none of them.
  expect(l.unsaved('s1', now - 30 * HOUR, now - 3 * HOUR, now)).toEqual({});
  l.drain();
  expect(l.unsaved('s1', now - 3 * HOUR, now + HOUR, now)).toEqual({});
});
