import { expect, test } from 'bun:test';
import { proofAsk, proofWay } from './google-proof';
import { GUIDES } from './install-guides';

const V = 'abc_DEF-123456789';
const TAG = `<meta name="google-site-verification" content="${V}" />`;

test('every builder we know has its own place for the line, and it ends with the site being published or saved', () => {
  for (const g of GUIDES) {
    const w = proofWay(g.id, V, 'shop.example');
    expect([g.id, w.steps.length > 1]).toEqual([g.id, true]);
    expect([g.id, w.ask.includes(TAG)]).toEqual([g.id, true]);
    if (g.id === 'wordpress') expect(w.paste).toBeNull();
    else expect([g.id, w.paste!.includes(V)]).toEqual([g.id, true]);
  }
});

test('Next.js gets it as metadata, because its line of ours went into the body', () => {
  const w = proofWay('nextjs', V, 'shop.example');
  expect(w.paste).toBe(`verification: { google: '${V}' },`);
  expect(w.steps.map((s) => s.text).join(' ')).toContain('metadata');
});

test('Tag Manager can’t carry it (a script adds its tags), and an unknown builder gets the plain way', () => {
  expect(proofWay('gtm', V, 'shop.example').platform).toBe('html');
  expect(proofWay(null, V, 'shop.example').platform).toBe('html');
  expect(proofWay('something-new', V, 'shop.example').paste).toBe(TAG);
});

test('the request for an AI stands on its own: the tag, where, and why a script won’t do', () => {
  const ask = proofAsk(V);
  for (const said of [TAG, '<head>', 'JavaScript', `verification: { google: '${V}' }`]) expect(ask).toContain(said);
  expect(ask).not.toMatch(/RankTape|get_found/);
});
