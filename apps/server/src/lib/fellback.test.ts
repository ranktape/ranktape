import { describe, expect, spyOn, test } from 'bun:test';
import { orElse, tell } from './fellback';

/** Everything written to console.error while `run` runs, and nothing reaches the real log. */
function heard(run: () => void): string[] {
  const said = spyOn(console, 'error').mockImplementation(() => {});
  try {
    run();
    return said.mock.calls.map((c) => String(c[0]));
  } finally {
    said.mockRestore();
  }
}

describe('saying what failed', () => {
  test('the same failure is written once every 10 seconds, with how many more there were in between', () => {
    const what = `[test] the quiet limit ${Math.random()}`;
    const t0 = 1_000_000;
    const lines = heard(() => {
      tell(what, 'a.example', new Error('down'), t0);
      tell(what, 'b.example', new Error('down'), t0 + 1_000);
      tell(what, 'c.example', new Error('down'), t0 + 9_999);
      tell(what, 'd.example', new Error('still down'), t0 + 10_000);
      tell(what, 'e.example', new Error('up again'), t0 + 20_000);
    });
    expect(lines).toEqual([
      `${what} failed for a.example: down`,
      `${what} failed for d.example: still down (and 2 more like it in the 10s before)`,
      // Nothing held back since the last line: no count.
      `${what} failed for e.example: up again`,
    ]);
  });

  test('a different failure is never held back by another one', () => {
    const what = `[test] one thing ${Math.random()}`;
    const lines = heard(() => {
      tell(what, 'a.example', new Error('down'), 5_000);
      tell(`${what} and another`, 'a.example', new Error('down'), 5_001);
    });
    expect(lines).toHaveLength(2);
  });

  test('a fallback says what failed, then stands in', () => {
    const what = `[test] the fallback ${Math.random()}`;
    let got: number | null = -1;
    const lines = heard(() => {
      got = orElse(null, what, 'b.example')(new Error('no answer'));
    });
    expect(got).toBeNull();
    expect(lines).toEqual([`${what} failed for b.example: no answer`]);
  });

  test('a long error fits on one line', () => {
    const what = `[test] a long error ${Math.random()}`;
    const [line] = heard(() => tell(what, 'c.example', new Error(`first line\n${'x'.repeat(1000)}`), 1));
    expect(line).not.toContain('\n');
    expect(line!.length).toBeLessThan(what.length + 400);
  });
});
