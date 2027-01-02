/**
 * Is a program driving this browser? What the page itself can see of it, as one small number the server
 * weighs with what it knows (apps/server/src/ingest/posing.ts). 0 for nearly everybody, and then nothing is
 * sent.
 */
export const DRIVEN = 1;
export const UTC = 2;
export const MUTE = 4;
export const HAND = 8;
export const MASK = 16;
export const TINY = 32;
export const RULER = 64;

/** What the programs that drive browsers leave lying in a page. */
const TOOLS = [
  '__playwright__binding__',
  '__pwInitScripts',
  '_phantom',
  'callPhantom',
  '__nightmare',
  'domAutomation',
  'domAutomationController',
  '__webdriver_evaluate',
  '__selenium_evaluate',
  '__driver_evaluate',
  'cdc_adoQpoasnfa76pfcZLmcfl_Array',
  'Cypress',
];

type Nav = Navigator & { webdriver?: boolean; userAgentData?: { brands?: Array<{ brand: string; version?: string }> } };

/**
 * Search crawlers that say who they are: the server counts their page view as a read of that page, never as a
 * visit.
 */
export const named = (): boolean => /bot|crawl|spider|Google-InspectionTool/i.test(navigator.userAgent);

export function signs(): number {
  const nav = navigator as Nav;
  if (named()) return 0;
  // Browsers say "webdriver" on the shape all navigators share. On this one alone, somebody painted over it.
  if (
    nav.webdriver ||
    Object.prototype.hasOwnProperty.call(nav, 'webdriver') ||
    nav.userAgentData?.brands?.some((b) => /Headless/.test(b.brand)) ||
    TOOLS.some((t) => t in window || t in document)
  )
    return DRIVEN;
  let n = 0;
  try {
    if (/^(Etc\/)?(UTC|UCT|GMT|Zulu)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone)) n = UTC;
  } catch {}
  // The browser gives its version twice. A robot that wears another browser's line forgets the second one.
  const line = /Chrome\/(\d+)/.exec(nav.userAgent)?.[1];
  const own = nav.userAgentData?.brands?.find((b) => b.brand === 'Chromium')?.version;
  if (line && own && line !== own) n |= MASK;
  // The screen of a browser nobody looks at, unless told otherwise. No computer has been sold with it for
  // twenty years.
  if (screen.width === 800 && screen.height === 600 && !/Mobi|Android/.test(nav.userAgent)) n |= TINY;
  return nav.languages && !nav.languages.length ? n | MUTE : n;
}

/**
 * Calls back once: true when a hand moves the mouse a while, turns the wheel, touches the screen or presses a
 * key; false when the mouse travels like a ruler. A hand never makes ten steps of one length in one
 * direction.
 */
export function onHand(then: (hand: boolean) => void): void {
  const kinds = ['pointermove', 'touchend', 'keydown', 'wheel'];
  let moves = 0;
  let from = 0;
  let same = 0;
  let last = [0, 0, 0, 0];
  const felt = (e: Event) => {
    if (!e.isTrusted) return;
    from ||= e.timeStamp;
    // A program jumps to where it clicks; a hand travels there.
    if (e.type === 'pointermove') {
      const { clientX: x, clientY: y } = e as PointerEvent;
      const [dx, dy] = [x - last[0]!, y - last[1]!];
      const big = Math.abs(dx) + Math.abs(dy) > 6;
      same = big && Math.abs(dx - last[2]!) < 1.1 && Math.abs(dy - last[3]!) < 1.1 ? same + 1 : 0;
      last = [x, y, dx, dy];
      // While the steps are all alike, wait: either a ruler, or a hand about to turn.
      if (++moves < 6 || e.timeStamp - from < 200 || (same > 2 && same < 9)) return;
    }
    for (const k of kinds) removeEventListener(k, felt, true);
    then(same < 9);
  };
  for (const k of kinds) addEventListener(k, felt, { capture: true, passive: true });
}
