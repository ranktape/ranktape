#!/usr/bin/env bun
/**
 * What RankTape says about its own arithmetic, measured again on your computer.
 *
 *   bun run claims                  all of it, side by side: about half a minute
 *   bun run claims --seed 7         other made-up websites. The claims have to hold there too
 *   bun run claims --part release   one part alone: release, wikipedia, model, prediction, alarms, forecast, hidden, clicks, dial, robots, badday
 *   bun run claims --json
 *
 * The websites are made up, because there the truth is known: whether a release changed anything, how many
 * visits an AI sent, which visits were one robot. One part takes real days instead, of 300 Wikipedia
 * articles. All are judged by the same code that judges yours. No database, no network, nothing is sent
 * anywhere.
 *
 * It ends with 1 when a claim doesn't hold.
 */
import { cpus } from 'node:os';
import { join } from 'node:path';
import { receipt } from '../apps/server/src/gsc/why';
import { dice as clickDice, world as clickWorld } from '../apps/server/src/gsc/why.sim';
import { proofEngine, swing } from '../apps/server/src/grow/proof';
import { shopOf, simulate } from '../apps/server/src/grow/proof.sim';
import { GROUPS, noChange, planted, world } from '../apps/server/src/notice/bench';
import { swarmsIn } from '../apps/server/src/robots/swarm';
import { DAY, dice, people, PLACES, START, visit } from '../apps/server/src/robots/swarm.sim';
import { scoreOf } from '../packages/shared/src/forecast';
import { madeUpDays, rng } from '../packages/shared/src/forecast.sim';
import { findHidden } from '../packages/shared/src/hidden';
import { madeUp } from '../packages/shared/src/hidden-sim';
import { dialScore } from '../packages/shared/src/whatif';
import { madeUpSearches } from '../packages/shared/src/whatif.sim';
import { differ, mean, structural } from './lib/usual-ways';
import { DAYS, wikipedia } from './lib/wikipedia';

interface Row {
  what: string;
  got: number;
  /** '%' of them, or a plain number */
  of?: '%';
  /** what we promise: at most, at least, or between */
  most?: number;
  least?: number;
  /** said beside a number that is no promise */
  note?: string;
}
interface Part {
  title: string;
  code: string;
  run: (seed: number) => Row[] | Promise<Row[]>;
}

const PARTS: Record<string, Part> = {
  release: {
    title: 'A release that changed nothing, on websites with 20, 50 and 200 visits a day. Called better or worse by:',
    code: 'apps/server/src/grow/proof.ts',
    run: (seed) => {
      const each = 300;
      let [week, once, test, ours, n] = [0, 0, 0, 0, 0];
      for (const level of [20, 50, 200])
        for (let s = 0; s < each; s++, n++) {
          const { total, release } = simulate({ seed: seed * 1_000_003 + level * 10_000 + s, level, history: 182 });
          const sides = (days: number) =>
            [total.slice(release - days, release), total.slice(release + 1, release + 1 + days)] as const;
          const [before, after] = sides(7);
          if (Math.abs(mean(after) / mean(before) - 1) > 0.1) week++;
          if (differ(...sides(28))) once++;
          for (let days = 7; days <= 28; days++)
            if (differ(...sides(days))) {
              test++;
              break;
            }
          if (proofEngine({ a: total }).prove(release).crossed) ours++;
        }
      const caught = (lift: number) => {
        const [first, later]: [number[], number[]] = [[], []];
        for (const level of [20, 50, 200])
          for (let s = 0; s < 100; s++) {
            const site = simulate({
              seed: seed * 2_000_003 + level * 10_000 + lift * 1000 + s,
              level,
              history: 182,
              lift,
            });
            const { crossed, looks } = proofEngine({ a: site.total }).prove(site.release);
            if (crossed?.dir !== 1) continue;
            first.push(crossed.estimate);
            later.push(looks.at(-1)!.estimate);
          }
        const middle = (x: number[]) => x.sort((a, b) => a - b)[x.length >> 1]!;
        return { share: first.length / 300, first: middle(first), later: middle(later) };
      };
      const half = caught(0.5);
      return [
        { what: 'this week beside last week, more than 10% apart', got: week / n, of: '%' },
        { what: 'a t-test on the 28 days before and after, looked at once', got: once / n, of: '%' },
        { what: 'a t-test on the days before and after, looked at every day', got: test / n, of: '%' },
        { what: 'RankTape, looked at every day', got: ours / n, of: '%', most: 0.05 },
        {
          what: 'And a release that really doubled the visits: noticed within 28 days',
          got: caught(1).share,
          of: '%',
          least: 0.9,
        },
        { what: 'one that brought half as many again', got: half.share, of: '%', least: 0.5 },
        {
          what: 'its size on the day it was noticed, in the middle case',
          got: half.first,
          of: '%',
          note: 'it was 50%: the first look past the line reads high',
        },
        {
          what: 'its size on day 28',
          got: half.later,
          of: '%',
          note: 'so the size is worked out again every day, and only the yes or no stays',
        },
        {
          what: 'one that brought a fifth more',
          got: caught(0.2).share,
          of: '%',
          note: 'mostly too small to tell, and that is what it says',
        },
      ];
    },
  },
  wikipedia: {
    title:
      'Real days: the readers of 300 Wikipedia articles in 2025 and 2026, as if something had gone live on a day picked at random. Called better or worse by:',
    code: 'scripts/fixtures/wikipedia/readers.tsv',
    run: async (seed) => {
      const r = rng(seed * 15_485_863);
      const articles = await wikipedia();
      // Far enough in for every way to have the days it needs before, and four weeks left after.
      const any = () => 84 + Math.floor(r() * (DAYS - 28 - 84));
      const sides = (x: number[], day: number, days: number) =>
        [x.slice(day - days, day), x.slice(day + 1, day + 1 + days)] as const;
      const week = (x: number[], day: number) => {
        const [before, after] = sides(x, day, 7);
        return Math.abs(mean(after) / mean(before) - 1) > 0.1;
      };
      const daily = (x: number[], day: number) =>
        Array.from({ length: 22 }, (_, i) => i + 7).some((days) => differ(...sides(x, day, days)));
      const said = [0, 0, 0, 0];
      let n = 0;
      for (const { views } of articles) {
        const engine = proofEngine({ a: views });
        for (let i = 0; i < 5; i++, n++) {
          const day = any();
          [
            week(views, day),
            differ(...sides(views, day, 28)),
            daily(views, day),
            engine.prove(day).crossed !== null,
          ].forEach((yes, way) => (said[way]! += Number(yes)));
        }
      }
      const noticed = (lift: number) =>
        articles.filter(({ views }) => {
          const day = any();
          return (
            proofEngine({ a: views.map((v, i) => (i > day ? Math.round(v * (1 + lift)) : v)) }).prove(day).crossed
              ?.dir === 1
          );
        }).length / articles.length;
      return [
        { what: 'this week beside last week, more than 10% apart', got: said[0]! / n, of: '%' },
        { what: 'a t-test on the 28 days before and after, looked at once', got: said[1]! / n, of: '%' },
        { what: 'a t-test on the days before and after, looked at every day', got: said[2]! / n, of: '%' },
        { what: 'RankTape, looked at every day', got: said[3]! / n, of: '%', most: 0.07 },
        {
          what: 'And when we doubled the readers from that day on: noticed within 28 days',
          got: noticed(1),
          of: '%',
          least: 0.85,
        },
        { what: 'when we added half as many again', got: noticed(0.5), of: '%', least: 0.6 },
        { what: 'when we added a fifth', got: noticed(0.2), of: '%', note: 'mostly too small to tell' },
      ];
    },
  },
  model: {
    title:
      'The model a statistician would take instead (a level that wanders, weekdays and noise: CausalImpact without a control series), looked at every day too:',
    code: 'scripts/lib/usual-ways.ts',
    run: async (seed) => {
      const r = rng(seed * 32_452_843);
      const more = (x: number[], day: number) => x.map((v, i) => (i > day ? Math.round(v * 1.5) : v));
      const real = (await wikipedia()).flatMap(({ views }) =>
        [1, 2].map(() => {
          const day = 84 + Math.floor(r() * (DAYS - 28 - 84));
          return { day, nothing: views, half: more(views, day) };
        }),
      );
      const made = [20, 50, 200].flatMap((level) =>
        Array.from({ length: 200 }, (_, s) => {
          const of = { seed: seed * 4_000_037 + level * 10_000 + s, level, history: 182 };
          const { total, release } = simulate(of);
          return { day: release, nothing: total, half: simulate({ ...of, lift: 0.5 }).total };
        }),
      );
      const held = (cases: typeof real) => {
        const clearest = (x: number[], day: number, up: boolean) => {
          const z = structural(x.slice(Math.max(0, day - 365), day));
          return Math.max(
            ...Array.from({ length: 22 }, (_, i) => z(x.slice(day + 1, day + 8 + i))).map((v) =>
              up ? v : Math.abs(v),
            ),
          );
        };
        const quiet = cases.map((c) => clearest(c.nothing, c.day, false)).sort((a, b) => b - a);
        const wrong = cases.filter((c) => proofEngine({ a: c.nothing }).prove(c.day).crossed).length;
        const line = quiet[wrong]!;
        const share = (yes: number) => yes / cases.length;
        return {
          usual: share(quiet.filter((z) => z > 1.96).length),
          line,
          notices: share(cases.filter((c) => clearest(c.half, c.day, true) > line).length),
          ours: share(cases.filter((c) => proofEngine({ a: c.half }).prove(c.day).crossed?.dir === 1).length),
        };
      };
      const [articles, websites] = [held(real), held(made)];
      return [
        { what: 'nothing released, said that something had changed: the articles', got: articles.usual, of: '%' },
        {
          what: 'the made-up websites',
          got: websites.usual,
          of: '%',
          note: 'at its usual line of 1.96 standard errors',
        },
        { what: 'the line at which it is wrong as seldom as RankTape: the articles', got: articles.line },
        { what: 'the made-up websites', got: websites.line, note: 'and nobody tells you which one yours needs' },
        {
          what: 'half as many again, noticed at that line: the articles',
          got: articles.notices,
          of: '%',
          note: `RankTape ${number(articles.ours, '%')}`,
        },
        {
          what: 'the made-up websites',
          got: websites.notices,
          of: '%',
          note: `RankTape ${number(websites.ours, '%')}`,
        },
      ];
    },
  },
  prediction: {
    title: '"Up by at least 10% in 14 days", said of a release in shops with 60 to 600 visits a day, and called right:',
    code: 'apps/server/src/grow/predictions.ts',
    run: (seed) => {
      const right = (of: 'google' | 'ai' | 'money', lift: number, levels = [60, 200, 600]) => {
        let [n, yes] = [0, 0];
        for (const level of levels)
          for (let s = 0; s < 300; s++, n++) {
            const at = seed * 3_000_017 + level * 10_000 + lift * 1000 + s;
            const { total, release } = simulate({ seed: at, level, history: 120, lift });
            const x = shopOf(total, at)[of];
            const sum = (from: number) => x.slice(from, from + 14).reduce((a, b) => a + b, 0);
            const r = swing(x, release, 14);
            if (r && sum(release + 1) >= 1.1 * sum(release - 14) && r.z > r.line) yes++;
          }
        return yes / n;
      };
      return [
        { what: 'nothing had happened: visits from Google', got: right('google', 0), of: '%', most: 0.07 },
        { what: 'nothing had happened: visits from AI answers', got: right('ai', 0), of: '%', most: 0.07 },
        { what: 'nothing had happened: money from sales', got: right('money', 0), of: '%', most: 0.07 },
        {
          what: 'the release had doubled the visits: visits from Google',
          got: right('google', 1),
          of: '%',
          least: 0.9,
        },
        {
          what: 'the same seen in the money, with 600 visits a day',
          got: right('money', 1, [600]),
          of: '%',
          least: 0.7,
        },
        {
          what: 'the same with 60 visits a day',
          got: right('money', 1, [60]),
          of: '%',
          note: 'about ten sales a fortnight swing that much by themselves: "can\'t tell"',
        },
      ];
    },
  },
  alarms: {
    title: 'Something is out of the ordinary, on 300 websites with 2 to 3,000 visits a day:',
    code: 'apps/server/src/notice/detect.ts',
    run: (seed) => {
      const sites = world(20261222 + seed, 300);
      const calm = noChange(undefined, 0, sites, seed * 10 + 1);
      const found = planted(undefined, 0, sites, seed * 10 + 3).byGroup;
      const gone = found['visits gone for a day (tracking broke)']!;
      return [
        { what: 'false alarms a month for one website, over visits, Google, AI and sales', got: calm.brain, most: 1 },
        {
          what: 'the script broke for a day, 20 visits a day or more: noticed',
          got: Math.min(...GROUPS.slice(0, 3).map((g) => gone[g]!)) / 100,
          of: '%',
          least: 0.9,
        },
        {
          what: 'three times the visits for a day, where days are alike: noticed',
          got: found['visits ×3 for a day']![GROUPS[0]]! / 100,
          of: '%',
          least: 0.95,
        },
        {
          what: 'the same where days swing wildly',
          got: found['visits ×3 for a day']![GROUPS[2]]! / 100,
          of: '%',
          note: 'such a day is not rare there, so it mostly keeps quiet',
        },
      ];
    },
  },
  forecast: {
    title: 'The next two weeks of visits, drawn from every day of the last eight weeks as if it were today:',
    code: 'packages/shared/src/forecast.ts',
    run: (seed) => {
      const r = rng(seed * 7919);
      let [checked, in80, in95, miss, plain] = [0, 0, 0, 0, 0];
      for (let i = 0; i < 150; i++) {
        const s = scoreOf(madeUpDays(r), 14)!;
        checked += s.checked;
        in80 += s.in80 * s.checked;
        in95 += s.in95 * s.checked;
        miss += s.miss * s.checked;
        plain += s.plainMiss * s.checked;
      }
      return [
        { what: 'the band that promises 80% held the real day', got: in80 / checked, of: '%', least: 0.76, most: 0.84 },
        { what: 'the band that promises 95% held the real day', got: in95 / checked, of: '%', least: 0.92, most: 0.98 },
        {
          what: 'its middle misses by this much of what "same day last week" misses by',
          got: miss / plain,
          of: '%',
          most: 0.9,
        },
      ];
    },
  },
  hidden: {
    title: 'Visits an AI answer sent that arrive without saying so, 200 hidden among 1,500 others:',
    code: 'packages/shared/src/hidden.ts',
    run: (seed) => {
      const sites = 200;
      const at = (i: number) => seed * 100_000 + i;
      let [none, rush, found, held, sum] = [0, 0, 0, 0, 0];
      for (let i = 0; i < sites; i++) {
        if (findHidden(madeUp({ seed: at(i), named: 200 })).state === 'found') none++;
        if (findHidden(madeUp({ seed: at(i), named: 200, spike: 400 })).state === 'found') rush++;
        const r = findHidden(madeUp({ seed: at(i), named: 300, hidden: 200 }));
        if (r.state !== 'found') continue;
        found++;
        sum += r.estimate!.likely;
        if (r.estimate!.low <= 200 && r.estimate!.high >= 200) held++;
      }
      return [
        { what: 'found them', got: found / sites, of: '%', least: 0.9 },
        { what: 'its range held the true number', got: held / found, of: '%', least: 0.9 },
        { what: 'how many it says, on average (the truth is 200)', got: sum / found, least: 180, most: 220 },
        { what: 'none were hidden, and it found some', got: none / sites, of: '%', most: 0.05 },
        {
          what: 'none were hidden, but a post took off and people and AI came at once',
          got: rush / sites,
          of: '%',
          most: 0.05,
        },
      ];
    },
  },
  clicks: {
    title: 'Why clicks from Google changed, on websites where we changed one thing:',
    code: 'apps/server/src/gsc/why.ts',
    run: (seed) => {
      const at = (i: number) => seed * 10_000 + i;
      const cases = [
        [{ people: 0.7 }, 'demand'],
        [{ slip: 2 }, 'place'],
        [{ press: 0.65 }, 'press'],
        [{ drops: true, searches: 30 }, 'left'],
        [{ people: 1.35 }, 'demand'],
        [{ slip: -1.5 }, 'place'],
      ] as const;
      let [right, of, adds, all, quiet, calm] = [0, 0, 0, 0, 0, 0];
      for (const [w, id] of cases)
        for (let i = 0; i < 30; i++) {
          const { given } = clickWorld(at(i), w);
          // Google names about four clicks in five: the lines still have to end at the number on the screen.
          given.days = given.days.map((d) => ({ ...d, clicks: Math.round(d.clicks * 1.25) }));
          const r = receipt(given);
          all++;
          if (r.lines.reduce((a, l) => a + l.clicks, 0) === r.change) adds++;
          of++;
          if (receipt(clickWorld(at(i), w).given).top === id) right++;
        }
      const { u } = clickDice(seed);
      for (let i = 0; i < 300; i++) {
        calm++;
        if (!receipt(clickWorld(at(i) + 5000, { mood: u() * 0.35, searches: i % 2 ? 6 : 60 }).given).real) quiet++;
      }
      return [
        { what: 'its lines add up to the change, to the click', got: adds / all, of: '%', least: 1 },
        { what: 'it names the thing we changed as the main reason', got: right / of, of: '%', least: 0.95 },
        { what: 'nothing changed, and it says so', got: quiet / calm, of: '%', least: 0.9 },
      ];
    },
  },
  dial: {
    title: '“What if this page moved up to #3?”, asked of moves that had already happened:',
    code: 'packages/shared/src/whatif.ts',
    run: (seed) => {
      const r = rng(seed * 104_729);
      let [checked, inside, climbs, climbsIn] = [0, 0, 0, 0];
      for (let i = 0; i < 100; i++) {
        const made = madeUpSearches(r);
        const s = dialScore(made);
        const c = dialScore(made, (v) => v.p0 > 4 && v.p1 <= 3.5);
        if (s) [checked, inside] = [checked + s.checked, inside + s.in80 * s.checked];
        if (c) [climbs, climbsIn] = [climbs + c.checked, climbsIn + c.in80 * c.checked];
      }
      return [
        {
          what: 'the range that promises 80% held what really came',
          got: inside / checked,
          of: '%',
          least: 0.76,
          most: 0.87,
        },
        { what: 'the same for climbs into the top three', got: climbsIn / climbs, of: '%', least: 0.74, most: 0.88 },
      ];
    },
  },
  robots: {
    title: 'One robot that rents home addresses and comes as fourteen people from many countries within 40 seconds:',
    code: 'apps/server/src/robots/swarm.ts',
    run: (seed) => {
      const r = dice(seed * 31 + 5);
      let [caught, all, wrong] = [0, 0, 0];
      const LANDS = ['KH', 'ID', 'NG', 'PE', 'ES', 'IQ', 'CO', 'JP', 'AR', 'VN', 'UA', 'KE', 'MA', 'BO'];
      const tries = 200;
      for (let i = 0; i < tries; i++) {
        const crowd = people(r, 40 + Math.floor(r.next() * 400));
        const from = START + r.next() * 27 * DAY;
        const w = r.pick([1280, 1366, 800, 1024]);
        const robot = Array.from({ length: 14 }, () =>
          visit({
            at: from + r.next() * 40_000,
            country: r.pick(LANDS),
            w,
            entry: r.pick(['/', '/a', '/b', '/c', '/d', '/e']),
          }),
        );
        const taken = new Set(swarmsIn([...crowd, ...robot], 28).flatMap((s) => s.visits.map((v) => v.sid)));
        if (robot.every((v) => taken.has(v.sid))) caught++;
      }
      for (let i = 0; i < 600; i++) {
        const n = Math.round(10 ** (1 + r.next() * 2.2));
        const looks = people(r, n, {
          quiet: 0.15 + r.next() * 0.6,
          bare: 0.2 + r.next() * 0.7,
          inner: r.next() * 0.9,
          pages: 1 + Math.floor(r.next() * 80),
          from: r.chance(0.3) ? [r.pick(PLACES)] : undefined,
        });
        all += n;
        wrong += swarmsIn(looks, 28).reduce((s, x) => s + x.visits.length, 0);
      }
      return [
        { what: 'all fourteen taken out of the numbers', got: caught / tries, of: '%', least: 0.9 },
        {
          what: `people taken for it, in every 10,000 (of ${all.toLocaleString('en-US')}, with no robot among them)`,
          got: (wrong / all) * 10_000,
          most: 2,
        },
      ];
    },
  },
  badday: {
    title: 'Whole days of visits while the database goes down, the server is killed and the disk fills up:',
    code: 'apps/server/src/db/badday.test.ts',
    run: async (seed) => {
      // It turns the clock, which only a test may do.
      const p = Bun.spawn([process.execPath, 'test', join(import.meta.dir, '../apps/server/src/db/badday.test.ts')], {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, FIRST_DAY: String(1 + (seed - 1) * 1000) },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const said = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
      const m =
        /bad days: (\d+), visits: (\d+), days that went wrong: (\d+), lost with the memory of a killed server: (\d+)/.exec(
          said,
        );
      if (!m) throw new Error(said.slice(-600));
      const [days, visits, wrong, lost] = m.slice(1).map(Number) as [number, number, number, number];
      return [
        {
          what: `days of ${days} on which a visit was counted twice, or went missing without being counted as lost`,
          got: wrong,
          most: 0,
        },
        {
          what: `visits of ${visits.toLocaleString('en-US')} that were only in memory when the server was killed`,
          got: lost,
          note: 'lost, as they must be',
        },
      ];
    },
  },
};

const holds = (r: Row): boolean | null =>
  r.most === undefined && r.least === undefined
    ? null
    : r.got <= (r.most ?? Infinity) && r.got >= (r.least ?? -Infinity);
const number = (x: number, of?: '%') =>
  of ? `${(x * 100).toFixed(1)}%` : Number.isInteger(x) ? x.toLocaleString('en-US') : x.toFixed(2);
const promise = (r: Row) =>
  r.most !== undefined && r.least !== undefined
    ? `${number(r.least, r.of)} to ${number(r.most, r.of)}`
    : r.most !== undefined
      ? r.most === 0
        ? 'none'
        : `at most ${number(r.most, r.of)}`
      : r.least !== undefined
        ? r.least === 1 && r.of
          ? 'always'
          : `at least ${number(r.least, r.of)}`
        : (r.note ?? '');

const args = process.argv.slice(2);
const after = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const seed = Number(after('--seed') ?? 1);
if (!Number.isInteger(seed) || seed < 1 || seed > 1_000_000)
  throw new Error('--seed is a whole number from 1 to 1,000,000');
const only = after('--part');
if (only && !PARTS[only]) throw new Error(`--part is one of ${Object.keys(PARTS).join(', ')}`);
const json = args.includes('--json');

/** One part in a program of its own, so they can go side by side. */
async function measure(id: string): Promise<Row[]> {
  const p = Bun.spawn([process.execPath, import.meta.path, '--part', id, '--seed', String(seed), '--json'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const line = out.trim().split('\n').at(-1) ?? '';
  if (!line.startsWith('{')) throw new Error(`${id}: ${err.slice(-600)}`);
  return (JSON.parse(line) as Record<string, Row[]>)[id]!;
}

const started = Date.now();
if (only && json) {
  console.log(JSON.stringify({ [only]: await PARTS[only]!.run(seed) }));
  process.exit(0);
}
const ids = only ? [only] : Object.keys(PARTS);
const got = new Map<string, Promise<Row[]>>();
const waiting = [...ids].sort((a, b) => Number(b === 'alarms') - Number(a === 'alarms'));
const lanes = Math.max(1, Math.min(waiting.length, cpus().length - 1));
const done = new Map(ids.map((id) => [id, Promise.withResolvers<Row[]>()]));
for (const id of ids) got.set(id, done.get(id)!.promise);
for (let i = 0; i < lanes; i++)
  void (async () => {
    for (let id = waiting.shift(); id; id = waiting.shift())
      await measure(id).then(done.get(id)!.resolve, done.get(id)!.reject);
  })();

if (json) {
  const all = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await got.get(id)!])));
  console.log(JSON.stringify(all, null, 2));
  process.exit(
    Object.values(all)
      .flat()
      .every((r) => holds(r as Row) !== false)
      ? 0
      : 1,
  );
}

const colour = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, s: string) => (colour ? `\x1b[${code}m${s}\x1b[0m` : s);
console.log(
  `\nMade-up websites where the truth is known, and real days of Wikipedia, judged by the code that judges yours. Seed ${seed}; try another with --seed.\n`,
);
let [kept, broken] = [0, 0];
for (const id of ids) {
  const rows = await got.get(id)!;
  console.log(`${paint(1, PARTS[id]!.title)}\n${paint(2, PARTS[id]!.code)}`);
  for (const r of rows) {
    const ok = holds(r);
    if (ok === true) kept++;
    if (ok === false) broken++;
    const mark = ok === null ? '   ' : ok ? paint(32, 'ok ') : paint(31, 'NO ');
    console.log(
      `  ${mark} ${number(r.got, r.of).padStart(7)}  ${r.what}${promise(r) ? paint(2, `  (${promise(r)})`) : ''}`,
    );
  }
  console.log('');
}
console.log(
  `${broken ? paint(31, `${broken} of ${kept + broken} claims don't hold`) : kept ? `${kept} of ${kept} claims hold` : 'Nothing is promised in this part'}. ${Math.round((Date.now() - started) / 1000)} seconds.\n`,
);
process.exit(broken ? 1 : 0);
