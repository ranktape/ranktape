import { expect, test } from 'bun:test';
import { atOnce, gently } from './gently';

function* sum(ms: number): Generator<undefined, number, undefined> {
  const until = performance.now() + ms;
  let steps = 0;
  while (performance.now() < until) {
    for (const step = performance.now() + 1; performance.now() < step; );
    steps++;
    yield;
  }
  return steps;
}

/** The longest anybody waited for this server: one who asks as the work starts, and more all the while. */
async function longestWait(work: () => unknown): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response('ok') });
  const wait = async () => {
    const from = performance.now();
    await (await fetch(server.url)).text();
    return performance.now() - from;
  };
  await wait();
  const waits = [wait()];
  const asking = setInterval(() => waits.push(wait()), 20);
  await work();
  clearInterval(asking);
  const all = await Promise.all(waits);
  await server.stop(true);
  return Math.max(...all);
}

test('a long sum lets whoever is waiting in, and comes to the same answer', async () => {
  expect(await longestWait(() => atOnce(sum(700)))).toBeGreaterThan(500);
  expect(await longestWait(() => gently(sum(700)))).toBeLessThan(250);
  function* three(): Generator<undefined, number, undefined> {
    yield;
    yield;
    return 3;
  }
  expect([atOnce(three()), await gently(three())]).toEqual([3, 3]);
});

test('a sum that fails says so, however far it got', async () => {
  function* broken(): Generator<undefined, number, undefined> {
    yield;
    throw new Error('no such page');
  }
  await expect(gently(broken())).rejects.toThrow('no such page');
});
