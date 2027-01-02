/**
 * Nothing on the page jumps while it fills in. A card that waits for its numbers used to be as small as its
 * spinner, and pushed everything under it down when they came: on a slow phone network the reader's line
 * moved away under their eyes. Now it is as tall as it was the last time on this device, or as it usually is
 * when it was never open here. The height only holds while something inside still waits (styles.css,
 * `[data-room]`), so a short list never leaves an empty box. A card that comes out a line or two shorter than
 * the place it held keeps the place (`data-holds`): how many lines four people's sentences take is up to who
 * came last, and one line less moved everything under it.
 */
const KEY = 'rt_room';
/** Two lines of text: that little air nobody misses. */
const NEAR = 48;
/**
 * How tall each card is once it is full: on a wide screen with cards side by side, on a phone, and on a small
 * laptop where that differs.
 */
const USUAL: Record<string, [wide: number, phone: number, laptop?: number]> = {
  climb: [561, 561],
  // Its two halves, each under the number it belongs to (a phone, and Simple).
  'climb-rings': [136, 190],
  'climb-road': [364, 359],
  platforms: [202, 411, 212],
  // The same card with a line of money under each app (the AI screen).
  'platforms-paid': [214, 408, 235],
  source: [419, 436],
  page: [419, 436],
  people: [388, 436],
  goals: [388, 328],
  paid: [398, 398],
  map: [576, 436],
  next: [379, 348],
  readers: [379, 379],
  device: [253, 276],
  journey: [218, 241],
  rings: [505, 793],
  // Simple's four pictures with logos under their columns.
  sources: [296, 372],
  opened: [296, 372],
  earned: [296, 364],
  helpers: [296, 364],
};

type Heights = Record<string, number>;
let kept: Heights | null = null;
function heights(): Heights {
  if (kept) return kept;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    kept = saved && typeof saved === 'object' ? (saved as Heights) : {};
  } catch {
    kept = {};
  }
  return kept;
}
let saving: ReturnType<typeof setTimeout> | undefined;
function note(key: string, h: number): void {
  const all = heights();
  if (Math.abs((all[key] ?? 0) - h) < 2) return;
  all[key] = h;
  clearTimeout(saving);
  saving = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch {}
  }, 1000);
}

const WAITS = '[data-wait], [aria-busy="true"]';
const keyOf = (id: string) => `${innerWidth >= 1024 ? 'w' : 'p'}:${id}`;

/** Hold a card's place while it waits, and remember how tall it gets. Returns the way to stop. */
export function keepRoom(el: HTMLElement, id: string): () => void {
  const [wide, phone, laptop = wide] = USUAL[id] ?? [];
  const px =
    heights()[keyOf(id)] ?? (innerWidth < 1024 ? phone : innerWidth >= 1100 && innerWidth < 1400 ? laptop : wide);
  el.dataset.room = id;
  if (px) el.style.setProperty('--room', `${px}px`);
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  let looks = 0;
  const waits = () => el.matches(WAITS) || Boolean(el.querySelector(WAITS));
  const look = () => {
    clearTimeout(later);
    // Something inside still waits. It may end without changing the size, and then nobody would tell us: look
    // again.
    if (waits()) {
      if (looks++ < 8) later = setTimeout(look, 1500);
      return;
    }
    looks = 0;
    const h = Math.round(el.getBoundingClientRect().height);
    if (h < 40 || 'holds' in el.dataset) return;
    note(keyOf(id), h);
    el.style.setProperty('--room', `${h}px`);
  };
  const sizes = new ResizeObserver(look);
  sizes.observe(el);
  // What came is told here before it is drawn, so a card that would be a little shorter never gets shorter on
  // screen.
  let waited = waits();
  const settle = () => {
    delete el.dataset.holds;
    const room = Number.parseFloat(el.style.getPropertyValue('--room')) || 0;
    const short = room - el.getBoundingClientRect().height;
    if (short >= 2 && short <= NEAR) el.dataset.holds = '';
  };
  const news = new MutationObserver(() => {
    const now = waits();
    if (waited && !now) settle();
    waited = now;
  });
  news.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-wait', 'aria-busy'] });
  // Another tab of the card may hold much less: then it is as tall as that.
  const pressed = (e: Event) => {
    if (e.target instanceof Element && e.target.closest('[role="tab"]'))
      requestAnimationFrame(() => !waits() && settle());
  };
  el.addEventListener('click', pressed);
  return () => {
    clearTimeout(later);
    sizes.disconnect();
    news.disconnect();
    el.removeEventListener('click', pressed);
  };
}
