import type { Direct, Landing, Read } from './hidden';

/**
 * Made-up sites where the truth is known, to try the finding of hidden AI visits (hidden.ts) on: in its
 * tests, and in `bun run claims`. Never used on a real site's numbers.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FROM = Date.parse('2026-11-01T00:00:00Z');

/** The same numbers every run. */
export function dice(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A moment on some day, busier in the afternoon and on some days than others, for reads and people alike. */
function moment(rand: () => number, days: number, busy: number[]) {
  for (;;) {
    const at = rand() * days * DAY;
    const hour = (at % DAY) / HOUR;
    if (rand() < (0.2 + 0.8 * Math.sin((Math.PI * hour) / 24) ** 2) * busy[Math.floor(at / DAY)]!) return FROM + at;
  }
}

export interface Made {
  seed: number;
  days?: number;
  reads?: number;
  direct?: number;
  named?: number;
  hidden?: number;
  paired?: number;
  spike?: number;
}

export function madeUp({
  seed,
  days = 30,
  reads = 400,
  direct = 1500,
  named = 0,
  hidden = 0,
  paired = 0.5,
  spike = 0,
}: Made) {
  const rand = dice(seed);
  const busy = Array.from({ length: days }, () => 0.4 + 0.6 * rand());
  const pages = ['/pricing', '/guide', '/compare', '/'];
  const page = () => pages[Math.floor(rand() ** 1.6 * pages.length)]!;
  // From the answer to the page: most within a few minutes, some later.
  const wait = () => -Math.log(1 - rand() * 0.98) * 3 * MIN + 5_000;
  const r: Read[] = Array.from({ length: reads }, () => ({
    path: page(),
    at: moment(rand, days, busy),
    app: 'ChatGPT',
  }));
  const d: Direct[] = Array.from({ length: direct }, (_, i) => ({
    path: page(),
    at: moment(rand, days, busy),
    session: `d${i}`,
  }));
  const n: Landing[] = [];
  const sent = (list: Landing[], total: number, tag: string) => {
    for (let i = 0; i < total; i++) {
      const at = moment(rand, days, busy);
      const path = page();
      if (rand() < paired) r.push({ path, at: at - wait(), app: 'ChatGPT' });
      list.push({ path, at, session: `${tag}${i}` } as Direct);
    }
  };
  sent(d, hidden, 'h');
  sent(n, named, 'n');
  // A post takes off: for five hours both people and AI reads pour onto one page.
  if (spike) {
    const start = FROM + 12 * DAY + 9 * HOUR;
    const burst = () => start + 5 * HOUR * rand() ** 1.7;
    for (let i = 0; i < spike; i++) d.push({ path: '/guide', at: burst(), session: `s${i}` });
    for (let i = 0; i < spike / 5; i++) r.push({ path: '/guide', at: burst(), app: 'ChatGPT' });
  }
  return { reads: r, direct: d, named: n, from: FROM, to: FROM + days * DAY };
}
