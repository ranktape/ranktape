import { describe, expect, test } from 'bun:test';
import { everyday, fitter, neverFor, type Asked, type Product } from './fit';

/**
 * A clipboard app that also takes screenshots, as its owner's AI wrote it down; its rivals under made-up
 * names.
 */
const CLIP: Product = {
  areas: [
    {
      name: 'clipboard manager',
      searches: ['clipboard manager mac', 'best clipboard manager', 'what is a clipboard manager'],
      rivals: [{ name: 'Paste' }],
    },
    { name: 'app launcher', searches: ['contoso alternative', 'contoso for windows'], rivals: [{ name: 'Contoso' }] },
    {
      name: 'screenshot tool',
      searches: ['screenshot tool', 'copy text from image'],
      rivals: [{ name: 'Fabrikam X' }],
    },
    { name: 'pdf tools', searches: ['pdf tools'], rivals: [] },
  ],
  shown: [],
  names: ['Acme', 'Paste', 'Contoso', 'Fabrikam X'],
};
const why = (q: string, more: Partial<Asked> = {}, p = CLIP) =>
  fitter(p)!({ q, you: false, rivals: 1, pages: [], finds: false, ...more });
const page = (title: string, url = 'https://contoso.example/x') => ({ pages: [{ title, url }] });

describe('does a search belong to the product?', () => {
  test('it says what the product is, in the product’s own words', () => {
    expect(why('clipboard history mac')).toEqual({ kind: 'about', with: 'clipboard manager' });
    expect(why('shortcut key for screenshot in mac')).toEqual({ kind: 'about', with: 'screenshot tool' });
    // All the words of a phrase, in any order.
    expect(why('how to copy text from an image')).toEqual({ kind: 'about', with: 'screenshot tool' });
  });

  test('a word that stands in every second product decides nothing', () => {
    for (const q of [
      'password manager',
      'mac apps free download',
      'text editor',
      'uninstall app mac',
      'movie database search',
    ])
      expect(why(q)).toBeNull();
  });

  test('"for windows" is no kind of product', () => {
    expect(why('window animation', page('Animated Window Manager Extension for Contoso'))).toBeNull();
  });

  test('the rival’s page speaks for a search only when it knows every word of it', () => {
    expect(why('print screen shortcut mac', page('How to Screenshot on Mac: Shortcuts, Options and Tips'))).toEqual({
      kind: 'page',
      with: 'screenshot tool',
    });
    expect(why('copy paste app', page('Paste — Clipboard Manager for Mac'))).toEqual({
      kind: 'page',
      with: 'clipboard manager',
    });
    // Another product's own name: its page says "screenshots" too.
    expect(why('snipwell', page('Take screenshots with Snipwell', 'https://contoso.example/snipwell'))).toBeNull();
    expect(why("copy'em paste", page('Paste — Clipboard Manager for Mac'))).toBeNull();
    // What stands in brackets is said by the way.
    expect(why('pasting file', page('File pasting and storing across devices (PDF, Video, Image)'))).toBeNull();
    // One word and nothing beside it.
    expect(why('paste it', page('Paste — Clipboard Manager for Mac'))).toBeNull();
  });

  test('two rivals say more than one, but not about somebody’s own name', () => {
    expect(why('kill port mac', { rivals: 2 })).toEqual({ kind: 'both', with: '2' });
    expect(why('globex', { rivals: 2, finds: true })).toBeNull();
  });

  test('a device the product never names', () => {
    const on = {
      ...CLIP,
      areas: [...CLIP.areas, { name: 'clipboard manager', searches: ['clipboard manager windows'] }],
    };
    for (const q of ['iphone clipboard history', 'clipboard in ios', 'android clipboard manager'])
      expect(why(q, {}, on)).toBeNull();
    for (const q of [
      'clipboard history mac',
      'clipboard history windows 11',
      'copy paste from iphone to mac clipboard',
      'clipboard history',
    ])
      expect(why(q, {}, on)?.kind).toBe('about');
    // A product that names no device is for everybody.
    const web = { ...CLIP, areas: [{ name: 'invoice app', searches: ['invoice maker'] }] };
    expect(why('invoice app for iphone', {}, web)?.kind).toBe('about');
  });

  test('what Google already shows the website for is always its own', () => {
    expect(why('wiggle wiggle', { you: true })?.kind).toBe('yours');
  });

  test('searches it is shown for add to what is known, and are no product by themselves', () => {
    const shown = [
      { q: 'snap two windows side by side', times: 400 },
      { q: 'yellow kettle', times: 2 },
    ];
    expect(why('side by side windows snap two', {}, { ...CLIP, shown })?.kind).toBe('about');
    expect(why('yellow kettle', {}, { ...CLIP, shown })).toBeNull();
    expect(fitter({ areas: [], shown, names: [] })).toBeNull();
  });

  test('a product in another language, and one with letters that are no Latin ones', () => {
    const p: Product = {
      areas: [
        { name: 'Rechnungsprogramm', searches: ['Rechnung schreiben', 'Rechnung Vorlage'] },
        { name: '請求書 作成', searches: [] },
      ],
      shown: [],
      names: [],
    };
    expect(why('rechnung schreiben kleinunternehmer', {}, p)?.with).toBe('Rechnungsprogramm');
    expect(why('wetter morgen', {}, p)).toBeNull();
    expect(why('請求書 テンプレート', {}, p)?.with).toBe('請求書 作成');
  });

  test('films without paying and adult sites are nobody’s next page', () => {
    for (const q of ['paywall remover ai', 'fmhy', 'watch on 123movies']) expect(neverFor(q)).toBe(true);
    for (const q of ['sussex invoice', 'cracker recipe', 'essex plumber', 'paywall for my blog'])
      expect(neverFor(q)).toBe(false);
  });

  test('a name that is an ordinary word', () => {
    expect([everyday('Paste'), everyday('Mac Tools'), everyday('Contoso')]).toEqual([true, true, false]);
  });
});
