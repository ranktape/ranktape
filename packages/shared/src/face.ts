const SKIN = ['#FFE3D1', '#F9D0B4', '#EDB892', '#D39770', '#A86F4C', '#74482F'];
const HAIR = ['#2A1D16', '#3F2A1F', '#6B4029', '#A8652F', '#E2BA6D', '#9EA4AB', '#E4798A', '#5C7FE6'];
const HAIR_WEIGHT = [6, 6, 5, 3, 3, 1, 1, 1];

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same colour, darker (k < 1). Safari won't filter parts of an SVG, so shades are worked out here. */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.round(Math.max(0, Math.min(255, v * k)));
  return `rgb(${c((n >> 16) & 255)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}

function weighted(r: number, weights: number[]): number {
  const total = weights.reduce((s, w) => s + w, 0);
  let x = r * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i]!;
    if (x < 0) return i;
  }
  return weights.length - 1;
}

/** What is on the head: hair, or a hat over it. */
type Head = 'crop' | 'quiff' | 'bun' | 'curls' | 'part' | 'long' | 'afro' | 'bob' | 'buzz' | 'beanie' | 'cap';
const HEADS: Array<[Head, number]> = [
  ['crop', 5],
  ['quiff', 5],
  ['bun', 4],
  ['curls', 4],
  ['part', 4],
  ['long', 5],
  ['afro', 3],
  ['bob', 4],
  ['buzz', 2],
  ['beanie', 3],
  ['cap', 3],
];
/** Hats and clothes in a few good colours that sit well together, never one more random hue. */
const CLOTH = ['#1F2937', '#F4F5F7', '#2F5DFF', '#E5484D', '#0F9D74', '#7A5AF8', '#F2994A', '#11A7B8'];

/** The wall behind them, lit and in shadow: soft colours that let the face stand out, on the blue planet too. */
const WALL: Array<[string, string]> = [
  ['#B4CCFF', '#6F8FF0'],
  ['#BDE6F4', '#5FB2D6'],
  ['#CFC3FF', '#8B79EA'],
  ['#FFCDBD', '#EE8C78'],
  ['#FFC9DA', '#E27FA5'],
  ['#C3EBDA', '#5FBB9A'],
  ['#E8ECF3', '#A5B1C6'],
  ['#F5E0CF', '#D6A583'],
];

interface Parts {
  wall: number;
  cloth: string;
  hat: string;
  wear: 'tee' | 'hoodie' | 'jacket';
  skin: string;
  hair: string;
  head: Head;
  eyes: 'open' | 'smile' | 'wink';
  mouth: 'smile' | 'grin' | 'smirk';
  on: 'none' | 'glasses' | 'shades' | 'headphones';
  beard: boolean;
}

export function faceParts(seed: string): Parts {
  const r = rng(seed || 'rt');
  const pick = <T>(of: Array<[T, number]>): T =>
    of[
      weighted(
        r(),
        of.map((x) => x[1]),
      )
    ]![0];
  const cloth = Math.floor(r() * CLOTH.length);
  const head = pick(HEADS);
  const hair = weighted(r(), HAIR_WEIGHT);
  return {
    wall: Math.floor(r() * WALL.length),
    cloth: CLOTH[cloth]!,
    hat: CLOTH[(cloth + 1 + Math.floor(r() * (CLOTH.length - 1))) % CLOTH.length]!,
    wear: pick([
      ['tee', 4],
      ['hoodie', 4],
      ['jacket', 3],
    ]),
    skin: SKIN[Math.floor(r() * SKIN.length)]!,
    hair: HAIR[hair]!,
    head,
    eyes: pick([
      ['open', 8],
      ['smile', 3],
      ['wink', 1],
    ]),
    mouth: pick([
      ['smile', 5],
      ['grin', 4],
      ['smirk', 2],
    ]),
    on: pick([
      ['none', 58],
      ['glasses', 14],
      ['shades', 15],
      ['headphones', ['afro', 'bun', 'cap'].includes(head) ? 0 : 13],
    ]),
    beard: ['crop', 'quiff', 'part', 'buzz', 'beanie', 'cap'].includes(head) && hair !== 4 && hair < 6 && r() < 0.34,
  };
}

/** Hair behind the head and shoulders. */
function behind(p: Parts): string {
  const c = p.hair;
  if (p.head === 'long')
    return `<path fill="${shade(c, 0.86)}" d="M15.6 27C14.6 11 24 5.4 32.2 5.4S49.4 11 48.4 27c-.3 6 .2 13.4 3 20.4 1.4 3.4-2.6 5.8-6.2 5.8H18.8c-3.6 0-7.6-2.4-6.2-5.8 2.8-7 3.3-14.4 3-20.4Z"/>`;
  if (p.head === 'bob')
    return `<path fill="${shade(c, 0.86)}" d="M15.4 27C14.6 11.4 24 5.8 32 5.8S49.4 11.4 48.6 27c-.2 4.6.6 8.4 1.8 11.6.8 2.4-1.6 4.2-4.4 4.2H18c-2.8 0-5.2-1.8-4.4-4.2 1.2-3.2 2-7 1.8-11.6Z"/>`;
  if (p.head === 'afro')
    return `<circle cx="32" cy="21" r="18.6" fill="${c}"/><circle cx="17.4" cy="28.4" r="6.4" fill="${c}"/><circle cx="46.6" cy="28.4" r="6.4" fill="${c}"/>`;
  if (p.head === 'bun')
    return `<circle cx="32" cy="7.8" r="6" fill="${c}"/><path d="M28.4 4.8c1.4-1.4 3.8-1.8 5.6-1" fill="none" stroke="#fff" stroke-opacity="0.22" stroke-width="1.6" stroke-linecap="round"/>`;
  return '';
}

/** Hair over the forehead, or the hat. A light stroke on top is where the light falls. */
function over(p: Parts): string {
  const c = p.hair;
  const light = (d: string) =>
    `<path d="${d}" fill="none" stroke="#fff" stroke-opacity="0.2" stroke-width="1.7" stroke-linecap="round"/>`;
  switch (p.head) {
    case 'crop':
      return `<path fill="${c}" d="M17.7 28.4C15.2 14.6 22.4 7.6 32.4 7.6S48.8 14.6 46.3 28.4c-.7-4-1.7-7-3.5-9-4 1.9-14.6 2.2-20.4-.7-2.4 2.2-4 5.6-4.7 9.7Z"/>${light('M23.4 12.6c3-2.2 7.4-3 11.6-2.2')}`;
    case 'quiff':
      return `<path fill="${c}" d="M17.9 28c-2.4-7.6-1-13.2 3.6-16C23 5.6 33.6 2.4 41.4 5.6c6.8 2.8 7.6 12 4.8 22.4-.6-4-1.5-6.6-3-8.4-7.2 1-14.4-.8-18.8-4.4-3.4 3-5.7 7.2-6.5 12.8Z"/>${light('M26.4 9.4c3.8-2.6 9-3.2 13.2-1.4')}`;
    case 'bun':
      return `<path fill="${c}" d="M17.6 28.6C15.6 14.8 22.8 8 32 8s16.4 6.8 14.4 20.6C44.6 21.4 39.6 16 32 16s-12.6 5.4-14.4 12.6Z"/>${light('M23 13.4c2.6-2 5.8-3 9-3')}`;
    case 'curls':
      return `<g fill="${c}"><circle cx="19" cy="25" r="5.6"/><circle cx="21.6" cy="16.6" r="6.4"/><circle cx="29.6" cy="11.4" r="6.8"/><circle cx="38.6" cy="12.2" r="6.6"/><circle cx="44.6" cy="18.6" r="6"/><circle cx="46" cy="26" r="4.8"/><circle cx="28" cy="17.6" r="4.6"/><circle cx="36" cy="17.6" r="4.6"/></g>${light('M26.4 8.2c1.8-1.4 4-1.6 5.8-.8')}${light('M19 14.4c.6-1.6 1.8-2.6 3.2-3')}`;
    case 'part':
      return `<path fill="${c}" d="M17.6 29.4C14.8 14 23.6 6.6 34 7.4c10 .8 14.6 9 12.3 22-1.7-7.2-5.6-11-12.7-12l-6.4 3.4c-4.8 1.4-8.2 4.6-9.6 8.6Z"/>${light('M34.4 10.6c4 .4 7 2.4 8.8 5.4')}`;
    case 'long':
      return `<path fill="${c}" d="M16.6 31C14 14 22.6 6.4 32 6.4S50 14 47.4 31c-1.2-8.2-6-13.6-13-15.4-4 5.4-10.4 8.6-15 9.4-1.4 1.6-2.4 3.6-2.8 6Z"/>${light('M22.8 13c2.4-2.4 6-3.8 9.4-3.8')}`;
    case 'bob':
      return `<path fill="${c}" d="M16.6 31.4C14.2 14.6 22.8 6.8 32 6.8s17.8 7.8 15.4 24.6c-.5-4-1.4-7.2-2.8-9.6-7.4 1.4-17.8 1.4-25.2 0-1.4 2.4-2.3 5.6-2.8 9.6Z"/>${light('M22.4 13.6c2.4-2.4 6-3.8 9.6-3.8')}`;
    case 'afro':
      return `<path fill="${c}" d="M17.4 28.4C16.6 14 23 8.6 32 8.6s15.4 5.4 14.6 19.8c-2.6-6-8-9-14.6-9s-12 3-14.6 9Z"/>${light('M20.6 9.6c2.8-3 7-4.8 11.4-4.8')}`;
    case 'buzz':
      return `<path fill="${c}" fill-opacity="0.78" d="M18 27.4C16.6 14.8 23.6 9.6 32 9.6s15.4 5.2 14 17.8c-1.2-5-3.4-8.4-6-9.4-5.4-1.2-10.6-1.2-16 0-2.6 1-4.8 4.4-6 9.4Z"/>`;
    case 'beanie':
      return `<path fill="${p.hat}" d="M17.2 24.6C16.6 10 24 4.8 32 4.8S47.4 10 46.8 24.6Z"/><path fill="${shade(p.hat, 0.84)}" d="M15.8 21.6c0-1.4 1.2-2.4 2.6-2.2 9 1.2 18.2 1.2 27.2 0 1.4-.2 2.6.8 2.6 2.2v2.8c0 1.3-1 2.3-2.3 2.4-9.2 1.1-18.6 1.1-27.8 0-1.3-.1-2.3-1.1-2.3-2.4Z"/>${light('M23.4 10.6c2.4-2 5.4-2.8 8.6-2.8')}`;
    default:
      return `<path fill="${p.hat}" d="M17.2 23.4C16.8 10.4 23.8 5.2 32 5.2s15.2 5.2 14.8 18.2Z"/><path fill="${shade(p.hat, 0.78)}" d="M15.8 24.6c-1.6-.2-1.6-2.4 0-2.8 9.6-3 24-3.2 33.4-.6 4.4 1.2 7.8 3.2 8.2 5 .2 1.2-1.2 1.6-2.4 1.2-11.2-3.4-26.6-3.6-39.2-2.8Z"/><circle cx="32" cy="5.6" r="1.5" fill="${shade(p.hat, 0.78)}"/>${light('M23.6 11.2c2.2-2 5.2-2.9 8.2-2.9')}`;
  }
}

function clothes(p: Parts): string {
  const c = p.cloth;
  const body = `<path fill="${c}" d="M5 66c.8-10.6 7.8-15.6 18.6-17.4 5.4 3.6 11.4 3.6 16.8 0C51.2 50.4 58.2 55.4 59 66Z"/>`;
  if (p.wear === 'hoodie')
    return `<path fill="${shade(c, 0.8)}" d="M17 53.4c-.6-5.4 4-9.4 9.4-9.8h11.2c5.4.4 10 4.4 9.4 9.8-4.6 5-25.4 5-30 0Z"/>${body}<path d="M23.6 48.6c2 5 5.2 7.6 8.4 7.6s6.4-2.6 8.4-7.6" fill="none" stroke="${shade(c, 0.74)}" stroke-width="2"/><path d="M28.2 55.4v6M35.8 55.4v6" stroke="#fff" stroke-opacity="0.85" stroke-width="1.3" stroke-linecap="round"/>`;
  if (p.wear === 'jacket')
    return `${body}<path fill="#fff" d="M25.4 48.2 32 58l6.6-9.8c-4.2 2.4-9 2.4-13.2 0Z"/><path fill="${shade(c, 0.76)}" d="m23.6 48.2 2.6-1.8L32 60l-3.6 5.4ZM40.4 48.2l-2.6-1.8L32 60l3.6 5.4Z"/>`;
  return `${body}<path d="M24 48.8c4.8 4.6 11.2 4.6 16 0" fill="none" stroke="${shade(c, 0.8)}" stroke-width="2" stroke-linecap="round"/>`;
}

/** What stands inside `<svg viewBox="0 0 64 64">`, to be shown round. */
export function faceInner(seed: string): string {
  const p = faceParts(seed);
  const s = p.skin;
  const line = '#241c1b';
  const [lit, dim] = WALL[p.wall]!;
  // Lit from the upper left, like a good portrait: the wall is brighter behind the head and falls into shadow
  // below.
  const back = `<circle cx="32" cy="32" r="33" fill="${dim}"/><circle cx="18" cy="14" r="42" fill="${lit}" fill-opacity="0.5"/><circle cx="16" cy="12" r="28" fill="${lit}" fill-opacity="0.75"/>`;
  const neck = `<path fill="${s}" d="M26 38h12v9.4c0 6.6-12 6.6-12 0Z"/><path fill="${shade(s, 0.76)}" fill-opacity="0.9" d="M26 40.6c3.4 3.6 8.6 3.6 12 0v4.2c-3.6 3.2-8.4 3.2-12 0Z"/>`;
  const ears = `<ellipse cx="17.8" cy="29.8" rx="3" ry="3.8" fill="${s}"/><ellipse cx="46.2" cy="29.8" rx="3" ry="3.8" fill="${shade(s, 0.92)}"/><path d="M17 28.4c1.2.4 1.6 1.6 1 3M47 28.4c-1.2.4-1.6 1.6-1 3" fill="none" stroke="${shade(s, 0.74)}" stroke-width="0.9" stroke-linecap="round"/>`;
  const skull = `<path fill="${s}" d="M18 26.6C18 16.6 24 11 32 11s14 5.6 14 15.6c0 9.4-5.6 17.8-14 17.8s-14-8.4-14-17.8Z"/><path fill="${shade(s, 0.86)}" fill-opacity="0.55" d="M40.6 14.8c3.6 2.6 5.4 6.8 5.4 11.8 0 9.4-5.6 17.8-14 17.8 7.6-3.4 12.6-14 8.6-29.6Z"/>`;
  const beard = p.beard
    ? `<path fill="${shade(p.hair, 0.95)}" fill-opacity="0.9" d="M18.2 29.6c1.8 3.4 3.8 5 6.6 5.2 2.4-1.4 12-1.4 14.4 0 2.8-.2 4.8-1.8 6.6-5.2-.4 9.2-6 15.8-13.8 15.8s-13.4-6.6-13.8-15.8Z"/>`
    : '';
  const brow = shade(p.hair, 0.7);
  const hidden = p.on === 'shades';
  const brows =
    hidden || ['beanie', 'cap'].includes(p.head)
      ? ''
      : `<path d="M23.2 25.4c1.5-1.2 3.5-1.5 5.2-.7M40.8 25.4c-1.5-1.2-3.5-1.5-5.2-.7" fill="none" stroke="${brow}" stroke-width="1.5" stroke-linecap="round"/>`;
  const eye = (x: number) =>
    `<ellipse cx="${x}" cy="29.7" rx="2.05" ry="2.5" fill="${line}"/><circle cx="${x + 0.75}" cy="28.8" r="0.8" fill="#fff"/>`;
  const shut = (x: number) =>
    `<path d="M${x - 2.4} 30.4q2.4-2.9 4.8 0" fill="none" stroke="${line}" stroke-width="1.7" stroke-linecap="round"/>`;
  const eyes = hidden
    ? ''
    : p.eyes === 'open'
      ? eye(26) + eye(38)
      : p.eyes === 'wink'
        ? eye(26) + shut(38)
        : shut(26) + shut(38);
  const blush = `<ellipse cx="22.6" cy="34.2" rx="2.7" ry="1.7" fill="#ff7d8c" fill-opacity="0.3"/><ellipse cx="41.4" cy="34.2" rx="2.7" ry="1.7" fill="#ff7d8c" fill-opacity="0.3"/>`;
  const nose = `<path d="M31.3 33.2c.5.5 1.3.5 1.8 0" fill="none" stroke="${shade(s, 0.66)}" stroke-width="1.2" stroke-linecap="round"/>`;
  const mouth =
    p.mouth === 'grin'
      ? `<path d="M27.6 36.6q4.4 1 8.8 0c-.4 3.2-2.2 4.7-4.4 4.7s-4-1.5-4.4-4.7Z" fill="#5b2326"/><path d="M28.2 36.9q3.8.8 7.6 0l-.3 1.3q-3.5.7-7 0Z" fill="#fff"/>`
      : `<path d="${p.mouth === 'smirk' ? 'M28.8 38.4q3.6 1.2 6.4-1.3' : 'M28.2 37.2q3.8 3.5 7.6 0'}" fill="none" stroke="${p.beard ? shade(s, 0.98) : '#5b2b28'}" stroke-width="1.6" stroke-linecap="round"/>`;
  const on =
    p.on === 'glasses'
      ? `<g fill="#fff" fill-opacity="0.14" stroke="#20232a" stroke-width="1.4"><rect x="20.8" y="25.4" width="10" height="8.8" rx="4.2"/><rect x="33.2" y="25.4" width="10" height="8.8" rx="4.2"/></g><path d="M30.8 28.8q1.2-.8 2.4 0M20.8 28.6l-2.6-.8M43.2 28.6l2.6-.8" fill="none" stroke="#20232a" stroke-width="1.3" stroke-linecap="round"/>`
      : p.on === 'shades'
        ? `<path fill="#14161c" d="M19.4 25.8c4-.9 8-.8 11.2.2.9.3 1.9.3 2.8 0 3.2-1 7.2-1.1 11.2-.2.8.2 1.1.9 1 1.6-.5 4.3-2.5 7-6.1 7-3.5 0-5.2-2.2-6-5.2-.3-1.2-2.7-1.2-3 0-.8 3-2.5 5.2-6 5.2-3.6 0-5.6-2.7-6.1-7-.1-.7.2-1.4 1-1.6Z"/><path d="M22.4 27.6l3.4 4.2M36.4 27.6l3.4 4.2" stroke="#fff" stroke-opacity="0.42" stroke-width="1.5" stroke-linecap="round"/>`
        : p.on === 'headphones'
          ? `<path d="M16.6 28C15 11.8 23.4 4.8 32 4.8S49 11.8 47.4 28" fill="none" stroke="#20242d" stroke-width="2.6" stroke-linecap="round"/><rect x="12.8" y="24.6" width="6.4" height="11.4" rx="3.2" fill="#20242d"/><rect x="44.8" y="24.6" width="6.4" height="11.4" rx="3.2" fill="#20242d"/><path d="M14.9 27.4v4.8" stroke="#fff" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>`
          : '';
  return `${back}<g transform="translate(-3.2 -2.6) scale(1.1)">${behind(p)}${neck}${clothes(p)}${ears}${skull}${beard}${brows}${eyes}${p.beard ? '' : blush}${nose}${mouth}${over(p)}${on}</g>`;
}
