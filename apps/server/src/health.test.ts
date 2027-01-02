import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createApp } from './app';
import { createSession, createUser } from './auth/accounts';
import { config } from './config';

/**
 * Anyone may ask how this server is, so any monitor can watch it without a key. How much it is used is its
 * owner's alone: visits, people online and calls would tell a rival how big they are, day by day.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '', idJs: '' });
const OURS = ['visits', 'refusedBy', 'sessions', 'liveListeners', 'reads', 'jobs', 'boughtData'];
/** What a monitor may want to watch. */
const ALARM = [
  'ok',
  'sqlMistakes',
  'pendingRows',
  'lostRows',
  'unbalanced',
  'lastSaveMs',
  'copies',
  'stood',
  'memMB',
  'endpoints',
];

const health = async (headers: Record<string, string>) =>
  (await (await app.fetch(new Request('http://server.internal/api/health', { headers }))).json()) as Record<
    string,
    unknown
  > & { endpoints: Record<string, unknown> };
const OUTSIDE = { 'x-forwarded-for': '8.8.8.8', 'x-door-ip': '8.8.8.8' };

const owners = [...config.ownerEmails];
let owner = '';
let customer = '';
beforeAll(async () => {
  config.ownerEmails.push('health-owner@example.com');
  const login = async (email: string) =>
    `rt_s=${await createSession((await createUser({ email, password: 'a long enough password', verified: true })).id)}`;
  owner = await login('health-owner@example.com');
  customer = await login('health-customer@example.com');
});
afterAll(() => {
  config.ownerEmails.splice(0, config.ownerEmails.length, ...owners);
});

test('a stranger, and a customer, read how well we are and never how much we are used', async () => {
  // Each door in front writes down who calls in its own way: nginx may only say X-Real-IP, a tunnel
  // CF-Connecting-IP.
  const doors: Array<Record<string, string>> = ['x-forwarded-for', 'x-real-ip', 'x-door-ip', 'cf-connecting-ip'].map(
    (h) => ({ [h]: '8.8.8.8' }),
  );
  for (const headers of [
    OUTSIDE,
    ...doors,
    { via: '1.1 proxy' },
    { ...OUTSIDE, cookie: customer },
    { ...OUTSIDE, cookie: 'rt_s=made-up' },
  ]) {
    const h = await health(headers);
    for (const key of OURS) expect(h).not.toHaveProperty(key);
    expect(Object.keys(h.endpoints).sort()).toEqual(['failing', 'guessing']);
    for (const key of ALARM) expect(h).toHaveProperty(key);
  }
});

test('the owner, signed in, and the server itself read everything', async () => {
  for (const headers of [{ ...OUTSIDE, cookie: owner }, {}] as Array<Record<string, string>>) {
    const h = await health(headers);
    for (const key of [...OURS, ...ALARM]) expect(h).toHaveProperty(key);
    expect(h.endpoints).toHaveProperty('routes');
  }
});
