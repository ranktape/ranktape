export interface Ladder {
  name: string;
  url: string;
  steps: Array<[usd: number, events: number]>;
  more?: number;
}

const k = 1_000;
const M = 1_000_000;
export const MARKET: Ladder[] = [
  {
    name: 'DataFast',
    url: 'https://datafa.st/',
    steps: [
      [9, 10 * k],
      [19, 100 * k],
      [29, 200 * k],
      [49, 500 * k],
      [69, M],
      [89, 2 * M],
      [129, 5 * M],
      [169, 10 * M],
    ],
  },
  {
    name: 'Plausible',
    url: 'https://plausible.io/',
    steps: [
      [9, 10 * k],
      [19, 100 * k],
      [29, 200 * k],
      [49, 500 * k],
      [69, M],
      [89, 2 * M],
      [129, 5 * M],
      [169, 10 * M],
    ],
  },
  {
    name: 'Fathom',
    url: 'https://usefathom.com/pricing',
    steps: [
      [15, 100 * k],
      [25, 200 * k],
      [45, 500 * k],
      [60, M],
      [100, 2 * M],
      [140, 5 * M],
      [200, 10 * M],
    ],
  },
  {
    name: 'Seline',
    url: 'https://seline.com/pricing',
    steps: [
      [9, 10 * k],
      [14, 25 * k],
      [24, 100 * k],
      [34, 250 * k],
      [59, 500 * k],
      [99, M],
      [169, 2 * M],
      [249, 5 * M],
    ],
  },
  {
    name: 'OpenPanel',
    url: 'https://openpanel.dev/pricing',
    steps: [
      [2.5, 5 * k],
      [5, 10 * k],
      [20, 100 * k],
      [30, 250 * k],
      [50, 500 * k],
      [90, M],
      [180, 2.5 * M],
      [250, 5 * M],
    ],
  },
  {
    name: 'Simple Analytics',
    url: 'https://www.simpleanalytics.com/pricing',
    steps: [
      [20, 100 * k],
      [30, 250 * k],
      [40, 500 * k],
      [60, M],
    ],
  },
  {
    name: 'Umami',
    url: 'https://umami.is/pricing',
    steps: [
      [0, 100 * k],
      [20, M],
      [200, 10 * M],
    ],
    more: 0.03,
  },
  {
    name: 'Databuddy',
    url: 'https://www.databuddy.cc/pricing',
    steps: [
      [9.99, 30 * k],
      [49.99, M],
      [299, 2 * M],
    ],
  },
];

export const BESIDE = {
  name: 'DataFast',
  plan: 'Starter',
  url: 'https://datafa.st/',
  read: '2026-12-31',
  usd: 9,
  events: 10_000,
  websites: 1,
} as const;
export const HOBBY_EVENTS = { inUse: BESIDE.events * 0.6, otherReading: BESIDE.events * 0.4 } as const;

export function givenFor(l: Ladder, usd: number): number {
  const got = l.steps.filter(([price]) => price <= usd * 1.1);
  const last = got.at(-1);
  if (!last) return 0;
  return last[1] + (l.more && last[0] > 0 && usd > last[0] ? Math.round(((usd - last[0]) / l.more) * k) : 0);
}

export function usualFor(usd: number): number {
  const all = MARKET.map((l) => givenFor(l, usd))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  const mid = all.length / 2;
  return all.length % 2 ? all[Math.floor(mid)]! : (all[mid - 1]! + all[mid]!) / 2;
}
