import { describe, expect, test } from 'bun:test';
import { builderAsk, GUIDES, guideFor, stepsText, tagFor } from './install-guides';

const TAG = '<script defer src="https://rt.example.com/js/rt.js" data-site="clipfen.com"></script>';

describe('where the tag goes, platform by platform', () => {
  test('each platform has steps, and each ends with the change live', () => {
    for (const g of GUIDES) {
      const steps = g.steps('clipfen.com');
      expect(steps.length).toBeGreaterThanOrEqual(2);
      for (const s of steps) expect(s.text.length).toBeGreaterThan(3);
    }
    // The AI builders only show a change on the live site after publishing: the last step says so.
    for (const id of ['lovable', 'bolt', 'replit'] as const)
      expect(guideFor(id).steps('x.com').at(-1)!.text).toMatch(/Publish|Update/);
  });

  test("what we couldn't tell gets the plain way, never a guessed platform", () => {
    expect(guideFor(null).id).toBe('html');
    expect(guideFor('something-new').id).toBe('html');
    expect(guideFor('bolt').name).toBe('Bolt');
  });

  test("a builder's request holds the tag exactly, and asks for nothing else", () => {
    const ask = builderAsk(TAG);
    expect(ask.endsWith(TAG)).toBe(true);
    expect(ask).toContain('<head>');
    expect(ask).toContain('Change nothing else');
  });

  test('Next.js gets its own Script form; everyone else the tag as it is', () => {
    expect(tagFor('nextjs', TAG)).toContain(
      '<Script src="https://rt.example.com/js/rt.js" data-site="clipfen.com" strategy="afterInteractive" />',
    );
    expect(tagFor('webflow', TAG)).toBe(TAG);
    expect(tagFor('html', TAG, true)).toContain('data-attribution="true"');
  });

  test('steps for a message are numbered, with their links', () => {
    expect(stepsText(guideFor('wordpress'), 'clipfen.com')).toContain(
      '2. Plugins → Add New Plugin → Upload Plugin (https://clipfen.com/wp-admin/plugin-install.php?tab=upload)',
    );
  });
});
