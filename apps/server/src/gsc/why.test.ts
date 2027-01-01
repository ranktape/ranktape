import { describe, expect, test } from 'bun:test';
import {
  PARTS,
  receipt,
  rhythm,
  shareOut,
  splitSearch,
  wholeLines,
  type PartId,
  type SearchPair,
  type WhyIn,
} from './why';

function dice(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  const count = (mean: number): number => {
    if (mean > 50) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
    const end = Math.exp(-mean);
    let k = 0;
    for (let p = u(); p > end; p *= u()) k++;
    return k;
  };
  return { u, count };
}

const DAY = 86_400_000;
const day = (n: number) => new Date(Date.parse('2026-10-26T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const WEEK = [1.2, 1.25, 1.2, 1.15, 1, 0.55, 0.65];
const rate = (p: number) => 0.3 * p ** -1.1;

interface World {
  people?: number;
  slip?: number;
  press?: number;
  part?: number;
  drops?: boolean;
  searches?: number;
  mood?: number;
}

function world(seed: number, w: World = {}): { given: WhyIn; truth: Record<PartId, number> } {
  const { u, count } = dice(seed);
  const truth: Record<PartId, number> = { left: 0, place: 0, press: 0, demand: 0, joined: 0, small: 0 };
  const days = Array.from({ length: 56 }, (_, n) => ({ date: day(n), clicks: 0 }));
  const mood = days.map(() => Math.exp((w.mood ?? 0) * (u() - 0.5) * 2));
  const searches: SearchPair[] = [];
  const places: WhyIn['places'] = [];
  let gone = { c0: 0, c1: 0 };
  for (let k = 0; k < (w.searches ?? 60); k++) {
    const people = 20 + 400 * u() ** 3;
    const p0 = 1 + 8 * u();
    const pull = 0.6 + 0.8 * u();
    const hit = u() < (w.part ?? 1);
    const page = w.drops && k < 8 ? 'a.example/dropped' : `a.example/p${k % 12}`;
    const dropped = page.endsWith('dropped');
    const p1 = hit ? Math.min(10, Math.max(1, p0 + (w.slip ?? 0))) : p0;
    const many = hit ? (w.people ?? 1) : 1;
    const less = hit ? (w.press ?? 1) : 1;
    const [i0, i1] = [people * 4, people * 4 * many];
    if (dropped) truth.left -= i0 * rate(p0) * pull;
    else {
      const [a, b, c] = shareOut(i0, i1, rate(p0), rate(p1), pull, pull * less);
      truth.demand += a;
      truth.place += b;
      truth.press += c;
    }
    const s = { query: `q${k}`, page, c0: 0, c1: 0, i0: 0, i1: 0, p0, p1 };
    for (let n = 0; n < 56; n++) {
      const late = n >= 28;
      if (late && dropped) continue;
      const shown = count(((people * (late ? many : 1)) / 7) * WEEK[n % 7]! * mood[n]!);
      let clicks = 0;
      const r = rate(late ? p1 : p0) * pull * (late ? less : 1);
      for (let x = 0; x < shown; x++) if (u() < r) clicks++;
      days[n]!.clicks += clicks;
      s[late ? 'c1' : 'c0'] += clicks;
      s[late ? 'i1' : 'i0'] += shown;
    }
    places.push({ position: p0, clicks: s.c0, impressions: s.i0 }, { position: p1, clicks: s.c1, impressions: s.i1 });
    if (dropped) gone = { c0: gone.c0 + s.c0, c1: gone.c1 + s.c1 };
    else if (s.c0 + s.c1) searches.push(s);
  }
  return {
    given: {
      days,
      from: day(28),
      searches,
      moved: w.drops ? [{ page: 'a.example/dropped', to: 'left', ...gone }] : [],
      places,
    },
    truth,
  };
}

const line = (r: ReturnType<typeof receipt>, id: PartId) => r.lines.find((l) => l.id === id)?.clicks ?? 0;

describe('what each thing did', () => {
  test('three things moving at once: their parts add up to the whole, whatever moved', () => {
    const { u } = dice(1);
    for (let n = 0; n < 500; n++) {
      const v = Array.from({ length: 6 }, () => (u() < 0.15 ? 0 : 10 * u()));
      const [a0, a1, b0, b1, c0, c1] = v as [number, number, number, number, number, number];
      expect(shareOut(a0, a1, b0, b1, c0, c1).reduce((x, y) => x + y, 0)).toBeCloseTo(a1 * b1 * c1 - a0 * b0 * c0, 8);
    }
    expect(shareOut(10, 5, 2, 2, 3, 3)).toEqual([-30, 0, 0]);
  });

  const s = (o: Partial<SearchPair>): SearchPair => ({
    query: 'q',
    page: 'p',
    c0: 0,
    c1: 0,
    i0: 0,
    i1: 0,
    p0: 1,
    p1: 1,
    ...o,
  });
  const none: Array<number | null> = Array(21).fill(null);

  test('one search, one cause', () => {
    expect(splitSearch(s({ c0: 100, c1: 50, i0: 1000, i1: 500, p0: 3, p1: 3 }), none)).toEqual({
      demand: -50,
      place: 0,
      press: 0,
      small: 0,
    });
    expect(splitSearch(s({ c0: 100, c1: 50, i0: 1000, i1: 1000, p0: 3, p1: 3 }), none)).toMatchObject({
      demand: 0,
      place: 0,
    });
    const slip = splitSearch(s({ c0: 160, c1: 60, i0: 1000, i1: 1000, p0: 2, p1: 5 }), none);
    expect([slip.demand, Math.round(slip.place), Math.round(slip.press)]).toEqual([0, -100, 0]);
  });

  test('a search that climbed and is pressed more can still fall short, and is told against what its new place brings', () => {
    const days = [
      { date: '2026-11-01', clicks: 38 },
      { date: '2026-12-01', clicks: 80 },
    ];
    const r = receipt({
      days,
      from: '2026-12-01',
      searches: [s({ c0: 38, c1: 80, i0: 1000, i1: 1000, p0: 8, p1: 4 })],
      moved: [],
      places: [],
    });
    const press = r.lines.find((l) => l.id === 'press')!;
    expect(press.clicks).toBeLessThan(0);
    expect(press.searches[0]!.expected!).toBeGreaterThan(8);
    expect(r.lines.find((l) => l.id === 'place')!.searches[0]!.expected).toBeNull();
    for (let seed = 1; seed <= 20; seed++) {
      const { given } = world(seed, { people: 0.8, slip: 1.5, press: 0.8, part: 0.6 });
      for (const x of receipt(given).lines.find((l) => l.id === 'press')?.searches ?? []) {
        const got = (x.clicks[1] / x.shown[1]) * 100;
        if (Math.abs(got - x.expected!) > 0.2)
          expect(Math.sign(got - x.expected!)).toBe(Math.sign(x.did || got - x.expected!));
      }
    }
  });

  test('off the first page, shown less because it slipped: that is the slip, not fewer people', () => {
    const r = splitSearch(s({ c0: 40, c1: 2, i0: 1000, i1: 200, p0: 7, p1: 14 }), none);
    expect(r.demand).toBe(0);
    expect(r.place).toBeLessThan(-30);
    expect(splitSearch(s({ c0: 10, c1: 6, i0: 1000, i1: 500, p0: 14, p1: 9 }), none).demand).toBeLessThan(0);
  });

  test('seen on one side only: a place lost when it was shown often, a small search when not', () => {
    expect(splitSearch(s({ c0: 9, i0: 300, p0: 4 }), none)).toEqual({ demand: 0, place: -9, press: 0, small: 0 });
    expect(splitSearch(s({ c1: 2, i1: 3, p1: 4 }), none)).toEqual({ demand: 0, place: 0, press: 0, small: 2 });
    expect(splitSearch(s({ c0: 1, i0: 300, p0: 45 }), none).small).toBe(-1);
  });

  test('whole numbers that still add up', () => {
    const { u } = dice(2);
    for (let n = 0; n < 300; n++) {
      const p = Object.fromEntries(PARTS.map((k) => [k, (u() - 0.5) * 40])) as Record<PartId, number>;
      const sum = PARTS.reduce((a, k) => a + p[k], 0);
      p.small += Math.round(sum) - sum;
      const w = wholeLines(p, Math.round(sum));
      expect(PARTS.reduce((a, k) => a + w[k], 0)).toBe(Math.round(sum) + 0);
      for (const k of PARTS) expect(Math.abs(w[k] - p[k])).toBeLessThan(1.0001);
    }
  });
});

describe('the receipt, on made-up websites whose truth is known', () => {
  test('its lines add up to the change, to the click, even with searches Google keeps private', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { given } = world(seed, { people: 0.8, slip: 1.5, press: 0.9, part: 0.6, drops: seed % 2 === 0 });
      given.days = given.days.map((d) => ({ ...d, clicks: Math.round(d.clicks * 1.25) }));
      const r = receipt(given);
      expect(r.lines.reduce((a, l) => a + l.clicks, 0)).toBe(r.change);
      expect(r.now - r.before).toBe(r.change);
    }
  });

  const cases: Array<[string, World, PartId]> = [
    ['three in ten people stopped searching', { people: 0.7 }, 'demand'],
    ['every page slipped two places', { slip: 2 }, 'place'],
    ['a third fewer press at the same place', { press: 0.65 }, 'press'],
    ['Google dropped a page', { drops: true, searches: 30 }, 'left'],
    ['a third more people', { people: 1.35 }, 'demand'],
    ['every page climbed a place and a half', { slip: -1.5 }, 'place'],
  ];
  for (const [name, w, id] of cases) {
    test(`${name}: named as the main reason, and within a tenth of the truth`, () => {
      let named = 0;
      let off = 0;
      let of = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const { given, truth } = world(seed, w);
        const r = receipt(given);
        if (r.top === id) named++;
        off += Math.abs(line(r, id) - truth[id]);
        of += Math.abs(truth[id]);
      }
      expect(named).toBeGreaterThanOrEqual(38);
      expect(off / of).toBeLessThan(0.1);
    });
  }

  test('two reasons at once are told apart', () => {
    let off = 0;
    let of = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const { given, truth } = world(seed, { people: 0.8, slip: 1.2 });
      const r = receipt(given);
      for (const k of ['demand', 'place'] as const) {
        off += Math.abs(line(r, k) - truth[k]);
        of += Math.abs(truth[k]);
      }
    }
    expect(off / of).toBeLessThan(0.12);
  });

  test('nothing happened: it says so 19 times in 20, on calm sites and on moody ones', () => {
    for (const mood of [0, 0.35])
      for (const searches of [6, 60]) {
        let cried = 0;
        for (let seed = 1; seed <= 200; seed++)
          if (receipt(world(seed + 1000 * searches, { mood, searches }).given).real) cried++;
        expect([mood, searches, cried <= 16]).toEqual([mood, searches, true]);
      }
  });

  test('30 days hold other weekdays than the 30 before: the calendar is not a drop', () => {
    let cried = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const { count } = dice(seed);
      const days = Array.from({ length: 60 }, (_, n) => ({
        date: day(n + (seed % 7)),
        clicks: count(2000 * [1.2, 1.25, 1.2, 1.15, 1.1, 0.35, 0.35][(n + (seed % 7)) % 7]!),
      }));
      if (receipt({ days, from: days[30]!.date, searches: [], moved: [], places: [] }).real) cried++;
    }
    expect(cried).toBeLessThanOrEqual(8);
    const even = Array.from({ length: 60 }, (_, n) => ({ date: day(n + 5), clicks: 0 })).map((d) => ({
      ...d,
      clicks: [0, 6].includes(new Date(`${d.date}T00:00:00Z`).getUTCDay()) ? 40 : 100,
    }));
    const r = receipt({ days: even, from: even[30]!.date, searches: [], moved: [], places: [] });
    expect([r.change, r.calendar, r.real]).toEqual([120, 120, false]);
  });

  test('good and bad days that come in runs are fewer days than they look: still no crying', () => {
    let cried = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const { u, count } = dice(seed);
      let mood = 0;
      const days = Array.from({ length: 56 }, (_, n) => {
        mood = 0.5 * mood + 0.35 * (u() - 0.5);
        return { date: day(n), clicks: count(400 * WEEK[n % 7]! * Math.exp(mood)) };
      });
      if (receipt({ days, from: day(28), searches: [], moved: [], places: [] }).real) cried++;
    }
    expect(cried / 300).toBeLessThan(0.1);
  });

  const evenly = (all: number) =>
    Array.from({ length: 28 }, (_, n) => Math.floor(((n + 1) * all) / 28) - Math.floor((n * all) / 28));
  const steady = [...evenly(430), ...evenly(370)].map((clicks, n) => ({ date: day(n), clicks }));
  const at = (query: string, c: [number, number], i: [number, number]): SearchPair => ({
    query,
    page: 'p',
    c0: c[0],
    c1: c[1],
    i0: i[0],
    i1: i[1],
    p0: 2,
    p1: 2,
  });

  test('fewer pressing, by no more than chance: not named as the reason', () => {
    const r = receipt({
      days: steady,
      from: day(28),
      searches: [at('a', [300, 255], [2000, 2000]), at('b', [130, 115], [1300, 1150])],
      moved: [],
      places: [],
    });
    expect([r.change, r.real, line(r, 'press'), line(r, 'demand')]).toEqual([-60, true, -45, -15]);
    expect(r.top).toBeNull();
  });

  test('a line shows the searches that went its way, the largest first', () => {
    const r = receipt({
      days: steady,
      from: day(28),
      searches: [
        at('up', [50, 70], [500, 700]),
        at('down', [100, 80], [1000, 800]),
        at('further down', [280, 220], [2800, 2200]),
      ],
      moved: [],
      places: [],
    });
    expect(r.lines.find((l) => l.id === 'demand')?.searches.map((x) => [x.query, x.did])).toEqual([
      ['further down', -60],
      ['down', -20],
    ]);
  });

  test('when it was nothing, no reason is given', () => {
    const { given } = world(3, { searches: 6 });
    const r = receipt(given);
    expect([r.real, r.top]).toEqual([false, null]);
    expect(r.lines.reduce((a, l) => a + l.clicks, 0)).toBe(r.change);
  });

  test('a site with no clicks at all: no change, no line, no crash', () => {
    const r = receipt({
      days: [
        { date: '2026-12-01', clicks: 0 },
        { date: '2026-12-02', clicks: 0 },
      ],
      from: '2026-12-02',
      searches: [],
      moved: [],
      places: [],
    });
    expect(r).toEqual({ before: 0, now: 0, change: 0, real: false, usual: 0, calendar: 0, lines: [], top: null });
    expect(rhythm([], '2026-12-02')).toEqual({ chance: 0, calendar: 0 });
  });
});
