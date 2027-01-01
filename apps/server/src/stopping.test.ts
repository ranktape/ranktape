import { describe, expect, test } from 'bun:test';
import { stopInOrder } from './stopping';

const quietly = async (run: () => Promise<void>) => {
  const error = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.join(' '));
  try {
    await run();
  } finally {
    console.error = error;
  }
  return said;
};

describe('the order a server stops in', () => {
  test('no new connections, then the loops, then the visits, and only then the snapshots', async () => {
    const steps: string[] = [];
    await stopInOrder({
      stopTaking: () => void steps.push('door'),
      loops: [() => void steps.push('loop')],
      visits: async () => void steps.push('visits'),
      snapshots: [['open visits', async () => void steps.push('sessions')]],
      close: async () => void steps.push('close'),
    });
    expect(steps).toEqual(['door', 'loop', 'visits', 'sessions', 'close']);
  });

  test('a snapshot that hangs is left behind after its time, and the rest still happens', async () => {
    const steps: string[] = [];
    const t = performance.now();
    const said = await quietly(() =>
      stopInOrder(
        {
          stopTaking: () => {},
          loops: [],
          visits: async () => void steps.push('visits'),
          snapshots: [
            ['the open visits', () => new Promise(() => {})],
            ['the usage counts', async () => void steps.push('usage')],
          ],
          close: async () => void steps.push('close'),
        },
        50,
      ),
    );
    expect(performance.now() - t).toBeLessThan(1000);
    expect(steps).toEqual(['visits', 'usage', 'close']);
    expect(said.join('\n')).toContain('the open visits took over 0.05 s');
  });

  test('a failure anywhere is said, and never stops the steps after it', async () => {
    const steps: string[] = [];
    const said = await quietly(() =>
      stopInOrder({
        stopTaking: () => {},
        loops: [() => Promise.reject(new Error('loop'))],
        visits: () => Promise.reject(new Error('disk full')),
        snapshots: [['the live visitors', () => Promise.reject(new Error('database away'))]],
        close: async () => void steps.push('close'),
      }),
    );
    expect(steps).toEqual(['close']);
    expect(said.join('\n')).toContain('putting the visits away failed: disk full');
    expect(said.join('\n')).toContain('the live visitors could not be saved: database away');
  });
});
