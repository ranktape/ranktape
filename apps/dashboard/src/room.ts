const KEY = 'omh_room';
const NEAR = 48;
const USUAL: Record<string, [wide: number, phone: number, laptop?: number]> = {
  climb: [561, 561],
  'climb-rings': [136, 190],
  'climb-road': [364, 359],
  platforms: [202, 411, 212],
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
