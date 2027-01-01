export interface Standing {
  place: number | null;
  strength: number | null;
  links: number;
}

export interface Giver {
  host: string;
  place: number;
  gives: number;
  part: number;
  since?: number;
}

export interface Makers {
  from: Giver[];
  rest: { part: number; many: number };
}

export interface FoundLink {
  host: string;
  url: string | null;
  how: 'visit' | 'post' | 'yours';
  state: 'there' | 'came' | 'gone';
  at: number;
  looked: number | null;
  place: number | null;
  share: number;
  quiet?: boolean;
}

export interface NextLink {
  host: string;
  name?: string;
  line?: string;
  page?: { url: string; title: string };
  place: number;
  rivals: string[];
  then: { place: number; strength: number };
}

export interface KeptDomain {
  v: 1;
  at: number;
  host: string;
  map: string;
  of: number;
  base: Standing & { score: number } & Makers;
  now: Standing & Makers;
  found: FoundLink[];
  past: Array<Standing & { map: string; at: number }>;
  places?: Array<{ at: number; place: number | null }>;
  move: 'up' | 'down' | 'as others' | null;
  rivals: Array<Standing & { host: string; name: string }>;
  next: NextLink[];
  sent: Record<string, { people: number; money: number }>;
  together?: { place: number; strength: number; many: number } | null;
  known?: Array<{ host: string; place: number }>;
  pitch?: string;
}

export interface DomainView<N extends NextLink = NextLink> {
  state: 'off' | 'none' | 'working' | 'ready';
  domain: KeptDomain | null;
  week: number | null;
  next: N[];
  together: { place: number; strength: number; many: number } | null;
  noRivals: boolean;
  looking: boolean;
}

export const NEXT_FIRST = 6;

const MONTHS: Record<string, string> = {
  jan: 'January',
  feb: 'February',
  mar: 'March',
  apr: 'April',
  may: 'May',
  jun: 'June',
  jul: 'July',
  aug: 'August',
  sep: 'September',
  oct: 'October',
  nov: 'November',
  dec: 'December',
};

export function mapMonths(id: string): string {
  const year = /\d{4}/.exec(id)?.[0] ?? '';
  const months = id
    .split('-')
    .map((p) => MONTHS[p])
    .filter(Boolean);
  if (!months.length) return year;
  return `${months[0]}${months.length > 1 ? ` to ${months.at(-1)}` : ''} ${year}`.trim();
}

export interface AnyDomain extends Standing {
  host: string;
  of: number;
  map: string;
  on?: string;
  gives: number | null;
  from: Array<Omit<Giver, 'since'>>;
  rest: { part: number; many: number };
  usual: number | null;
  link?: OneLink;
}

export interface PlaceSeen {
  place: number | null;
  of: number;
  links: number;
  from: string[];
  first?: { host: string; place: number };
  others: Array<{ host: string; name: string; place: number }>;
}

export interface OneLink {
  host: string;
  is: 'new' | 'there' | 'hides' | 'unknown';
  place: number | null;
  gives: number | null;
  part?: number;
  then?: { place: number; strength: number };
}
