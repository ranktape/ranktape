import { expect, test } from 'bun:test';
import { drawsByHand, withoutCard } from './card';

/** The names as browsers say them. */
const BY_HAND = [
  'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)',
  'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'llvmpipe (LLVM 15.0.7, 256 bits)',
  'Apple Software Renderer',
];
const CARDS = [
  'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
  'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'Adreno (TM) 610',
  'Mali-G57',
  'Apple GPU',
  'ANGLE (NVIDIA, NVIDIA GeForce GT 710 Direct3D11 vs_5_0 ps_5_0, D3D11)',
];

test('a processor that draws by hand is told from a card', () => {
  for (const name of BY_HAND) expect([name, drawsByHand(name)]).toEqual([name, true]);
  for (const name of CARDS) expect([name, drawsByHand(name)]).toEqual([name, false]);
});

/** A browser: what it says at once, and what it says when asked for more. */
const browser = (first: string, more?: string) => {
  const asked: string[] = [];
  const gl = {
    RENDERER: 1,
    getParameter: (k: number) => (k === 1 ? first : more),
    getExtension: (name: string) => {
      asked.push(name);
      return more ? { UNMASKED_RENDERER_WEBGL: 2 } : null;
    },
  } as unknown as WebGL2RenderingContext;
  return { gl, asked };
};

test('Chrome and Safari are asked for the real name, Firefox is taken at its word', () => {
  expect(withoutCard(browser('WebKit WebGL', BY_HAND[0]).gl)).toBe(true);
  expect(withoutCard(browser('WebKit WebGL', CARDS[0]).gl)).toBe(false);
  // Somebody who hides the name is believed to have a card.
  expect(withoutCard(browser('WebKit WebGL').gl)).toBe(false);
  const firefox = browser('llvmpipe, or similar');
  expect(withoutCard(firefox.gl)).toBe(true);
  expect(firefox.asked).toEqual([]);
});
