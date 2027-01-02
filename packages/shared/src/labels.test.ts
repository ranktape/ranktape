import { expect, test } from 'bun:test';
import { identityLabel, userKey } from './identity';
import { openShare, personalKey } from './passkey';
import { boxLabel, fromB64, keysFromCode, openBox } from './seal';

/**
 * Made once and written down here. Whoever changes a word in labels.ts, or anything else about the lock,
 * closes every box that was ever made, on every server: then these no longer open.
 */
const CODE = '0C51-260Z-4RPK-8ET2-9585-EQK5-DHSQ-N0C8-HYB9-V95B-PAWW-1HYE-TQE0';
const LOCK = 'BNvs_Zh8uRdUUvHaTE8c6p0neGTMRdIemmw11tBKouTgWggYlbMe80jlcMqBPQxBuk0LwoVWN09Fk1v-8f3o6v8';
const BOX =
  'BBL8gHAaFWa5-I5gvlMf4ryISqRe2Tbbt_csHyg7dPSg1yqCFozmB7-qxmlE4egUN53cNJGv7XNN4YCqX3RFd_q9KDwWk_GlnCBGqkpOf5FrwZzoJ504jA';
const PERSON =
  'BMe-y1N4IiUMePwEcdfT0a3w00TPs2qjUGfBkF-aQLaBa445D8IqAwM8_eNkz-sWaA8eOkVvMboSAg5_TROHPtVpLWoOfnHplzNF9xz2GPuWunD8';
const USER_42 = '23d21297c52be5fb02fcff764d6e6ebde95ac3abac2425aa2f257aa99dc08166';
const SHARE =
  'BO6CnUjURjmA1wYMGCXT6mAtDgmu3gT1acn51UH2ys6A4t7bdGHtbwea-ffkg1DxyK_fZZrBr6UXMog3UNl4j9Ves2Pxn1TYUns_qhGXkWVpJ-BoWs1MwEtHXy_rKUDa2G265kcOF7yKPdu_tPERK70';

const text = (b: Uint8Array) => new TextDecoder().decode(b);

test('a code stands for the same key for ever', async () => {
  expect((await keysFromCode(CODE))!.publicKey).toBe(LOCK);
});

test('a recording locked long ago still opens, and only as the piece it was', async () => {
  const { pair } = (await keysFromCode(CODE))!;
  expect(text(await openBox(pair, fromB64(BOX), boxLabel('example.com', 'load-1', 3)))).toBe('a visit');
  expect(openBox(pair, fromB64(BOX), boxLabel('example.com', 'load-1', 4))).rejects.toThrow();
  expect(openBox(pair, fromB64(BOX), boxLabel('other.com', 'load-1', 3))).rejects.toThrow();
});

test('a signed-in person keeps their fingerprint, and the box with their name still opens', async () => {
  const { pair } = (await keysFromCode(CODE))!;
  expect(await userKey('user_42')).toBe(USER_42);
  expect(text(await openBox(pair, fromB64(PERSON), identityLabel(USER_42)))).toBe('ann');
});

test('a code locked to a passkey still opens with that passkey', async () => {
  const holder = await personalKey(Uint8Array.from({ length: 32 }, (_, i) => 200 - i));
  expect((await openShare(holder, SHARE, 'site-1', LOCK)).code).toBe(CODE);
});
