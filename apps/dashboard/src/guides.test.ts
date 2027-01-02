import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { atOf, findGuides, GUIDES, plainStep, ringSteps } from '@ranktape/shared/src/guides';
import { GROW_BUNCHES } from './pages/grow/nav';
import { SETTINGS_BUNCHES } from './pages/settingsTabs';

// The router reads the address bar at load: a small stand-in browser (as in router.test.ts).
let VIEWS: readonly string[] = [];
let lent = false;
beforeAll(async () => {
  lent = !('window' in globalThis);
  (globalThis as unknown as { window: unknown }).window ??= {
    location: { search: '', pathname: '/' },
    history: { pushState: () => {}, replaceState: () => {} },
    addEventListener: () => {},
    scrollTo: () => {},
  };
  ({ VIEWS } = await import('./router'));
});
// All tests share one process: a database that saw this window took itself to be in a browser, and didn't
// start.
afterAll(() => void (lent && delete (globalThis as { window?: unknown }).window));
const opens = GUIDES.map((g) => Object.fromEntries(new URLSearchParams(g.open)));

describe('every corner of the app has a guide', () => {
  test('every screen', () => {
    const shown = new Set(opens.map((o) => o.view ?? 'overview'));
    expect(VIEWS.filter((v) => !shown.has(v))).toEqual([]);
  });
  test('every tab in Settings', () => {
    // Alerts is a tab with a screen of its own.
    const shown = new Set(opens.map((o) => (o.view === 'settings' ? o.tab : o.view)));
    expect(SETTINGS_BUNCHES.flatMap((b) => b.tabs.map(([t]) => t as string)).filter((t) => !shown.has(t))).toEqual([]);
  });
  test('every place in Grow', () => {
    const shown = new Set(opens.map((o) => (o.view === 'grow' ? o.tab : o.view)));
    expect(
      GROW_BUNCHES.flatMap((b) => b.places.map((p) => (p.view === 'grow' ? p.id : p.view))).filter(
        (t) => !shown.has(t),
      ),
    ).toEqual([]);
  });
  test('every address a guide opens is a real screen', () => {
    expect(opens.filter((o) => o.view && !VIEWS.includes(o.view))).toEqual([]);
  });
});

describe('each guide says what is on the screen', () => {
  test('no two have the same name', () => {
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length);
    expect(new Set(GUIDES.map((g) => g.title)).size).toBe(GUIDES.length);
  });
  test('a step that points at a button says the words on it', () => {
    const wrong: string[] = [];
    for (const g of GUIDES)
      for (const s of g.steps)
        for (const x of s.phone ? [s, s.phone] : [s]) {
          if (!x.at?.startsWith('press:')) continue;
          const { name } = atOf(x.at);
          const said = plainStep(x.do).toLowerCase();
          if (!said.includes(name.toLowerCase())) wrong.push(`${g.id}: "${plainStep(x.do)}" doesn't say "${name}"`);
        }
    expect(wrong).toEqual([]);
  });
  test('a mark a step points at is in the dashboard', async () => {
    const marks = new Set(
      GUIDES.flatMap((g) => g.steps.flatMap((s) => (s.at?.startsWith('mark:') ? [atOf(s.at).name] : []))),
    );
    const source = (
      await Promise.all(
        [...new Bun.Glob('**/*.tsx').scanSync(import.meta.dir)].map((f) => Bun.file(`${import.meta.dir}/${f}`).text()),
      )
    ).join('\n');
    // A part that is drawn many times hands its mark down as `guide`.
    expect(
      [...marks].filter(
        (m) =>
          !source.includes(`data-guide="${m}"`) &&
          !(source.includes(`guide="${m}"`) && source.includes('data-guide={guide}')),
      ),
    ).toEqual([]);
  });
  test('the steps that only lead there come first, and there is one after them', () => {
    for (const g of GUIDES) {
      const ring = ringSteps(g, false);
      expect([g.id, ring.length > 0, g.steps.slice(g.steps.length - ring.length)]).toEqual([g.id, true, ring]);
    }
  });
  test('short enough to read at a glance, and no word is left between two stars', () => {
    for (const g of GUIDES)
      for (const s of [...g.steps.map((x) => x.do), g.then, g.gives]) {
        expect([g.id, plainStep(s).length < 170]).toEqual([g.id, true]);
        expect([g.id, s.split('**').length % 2]).toEqual([g.id, 1]);
      }
  });
});

describe('a question finds its guide, as people really ask', () => {
  const ASKED: Array<[string, string]> = [
    ['like how can i connect the payment', 'connect-payment'],
    ['How do I connect my payments?', 'connect-payment'],
    ['razor pay', 'connect-razorpay'],
    ['connect strpe', 'connect-stripe'],
    ['add my teammate', 'invite'],
    ['turn on session recording', 'recordings'],
    ['change time zone', 'site-details'],
    ['delete my account', 'delete-account'],
    ['add google search console', 'connect-google'],
    ['how to install on lovable', 'install-lovable'],
    ['make a tracked link', 'tracked-link'],
    ['alerts on telegram', 'alert'],
    ['where do i see chatgpt visitors', 'ai-visitors'],
    ['dark mode', 'dark-mode'],
    ['simple mode', 'simple-pro'],
    ['pro view', 'simple-pro'],
    ['show me a tour', 'short-tour'],
    ['make dashboard public', 'share-dashboard'],
    ['send report to client', 'client-report'],
    ['how do I get an API key', 'api-key'],
    ['see one visitor', 'visits'],
    ['connect claude', 'connect-ai'],
    ['domain performance', 'domain-performance'],
    ['how strong is my domain', 'domain'],
    ['unanswered questions', 'unanswered'],
    ['import from plausible', 'old-numbers'],
    ['switch from matomo', 'old-numbers'],
    ['where is my google analytics history', 'old-line'],
  ];
  for (const [q, id] of ASKED) test(q, () => expect(findGuides(q)[0]?.id).toBe(id));
  test('nothing that fits is no guide, never a guess', () => {
    for (const q of ['hello', '', 'what is the weather in Paris', 'export csv'])
      expect([q, findGuides(q).map((g) => g.id)]).toEqual([q, []]);
  });
});
