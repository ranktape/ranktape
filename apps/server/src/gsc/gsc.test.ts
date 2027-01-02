import { describe, expect, test } from 'bun:test';
import { googleWhy, listProperties } from './gsc';

/** Why listProperties failed, when Google (or the road to it) answers this way. */
async function whyFrom(answer: () => Promise<Response>): Promise<string> {
  try {
    await listProperties('token', answer as unknown as typeof fetch);
  } catch (e) {
    return googleWhy(e);
  }
  return 'no failure';
}

describe('why Google said no, as a code the page turns into words', () => {
  test('each answer Google gives has its own reason', async () => {
    const status = (n: number) => async () => new Response('{}', { status: n });
    expect(await whyFrom(status(401))).toBe('signin');
    expect(await whyFrom(status(403))).toBe('refused');
    expect(await whyFrom(status(429))).toBe('busy');
    expect(await whyFrom(status(503))).toBe('google');
    expect(await whyFrom(status(400))).toBe('answer');
    expect(await whyFrom(async () => new Response('{"siteEntry":[]}'))).toBe('no failure');
  });

  test('no answer at all is told apart from a slow one', async () => {
    expect(
      await whyFrom(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      }),
    ).toBe('slow');
    // A port or an address in the error is not an answer from Google.
    expect(
      await whyFrom(async () => {
        throw new Error('connect ECONNREFUSED 142.250.180.10:443');
      }),
    ).toBe('unreachable');
    expect(
      await whyFrom(async () => {
        throw new TypeError('fetch failed');
      }),
    ).toBe('unreachable');
    expect(googleWhy('something else')).toBe('unreachable');
  });
});
