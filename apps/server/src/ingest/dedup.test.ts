import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite } from '../db/app';
import { eventBuffer } from '../db/clickhouse';
import { remember, takenRecently } from './dedup';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const domain = 'resend.example';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const send = async (body: Record<string, unknown>, ip = '203.0.113.20'): Promise<Response> =>
  app.request('/api/event', {
    method: 'POST',
    body: JSON.stringify({ t: 'pageview', s: domain, u: `https://${domain}/pricing`, r: '', ...body }),
    headers: { 'content-type': 'text/plain', origin: `https://${domain}`, 'x-forwarded-for': ip, 'user-agent': UA },
  });

beforeAll(async () => {
  await createSite({ domain });
});

const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await work();
  } finally {
    console.error = was;
  }
};

describe('a visit sent again never counts twice', () => {
  test('ids are remembered', () => {
    expect(takenRecently('abcdefgh1234')).toBe(false);
    remember('abcdefgh1234');
    expect(takenRecently('abcdefgh1234')).toBe(true);
  });

  test('the same hit sent again (our answer got lost) is taken once', async () => {
    const before = eventBuffer.size;
    expect((await send({ i: 'Resend00001A', pid: 'p-resend-1' })).status).toBe(202);
    // The repeat is looked up among saved visits first; with no database here that look-up fails, and the hit
    // is still recognised from memory.
    expect(
      (await quietly(() => send({ i: 'Resend00001A', pid: 'p-resend-1', rt: 1, at: Date.now() - 5000 }))).status,
    ).toBe(202);
    expect(eventBuffer.size).toBe(before + 1);
  });

  test('a hit held in the browser while we were out of reach arrives once, later', async () => {
    const before = eventBuffer.size;
    expect(
      (
        await quietly(() =>
          send({ i: 'Resend00002B', pid: 'p-resend-2', rt: 3, at: Date.now() - 10 * 60_000 }, '203.0.113.21'),
        )
      ).status,
    ).toBe(202);
    expect(eventBuffer.size).toBe(before + 1);
  });

  test('hits without an id (older trackers) are taken as before', async () => {
    const before = eventBuffer.size;
    await send({ pid: 'p-old-1' }, '203.0.113.22');
    await send({ pid: 'p-old-2' }, '203.0.113.22');
    expect(eventBuffer.size).toBe(before + 2);
  });
});
