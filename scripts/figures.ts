#!/usr/bin/env bun
/**
 * Draws the figures in docs/, light and dark, for the two looks of GitHub.
 *
 * The first shows what the code in this folder worked out while the script ran on 300 Wikipedia articles, the
 * next six on made-up websites: seed 1, or the first website after it that is big enough to draw. What came
 * out is what is shown, also where it is a near miss. The others are drawings of how things go.
 *
 *   bun scripts/figures.ts [folder]      default: docs/images
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { receipt } from '../apps/server/src/gsc/why';
import { world as clickWorld } from '../apps/server/src/gsc/why.sim';
import { proofEngine } from '../apps/server/src/grow/proof';
import { simulate } from '../apps/server/src/grow/proof.sim';
import { swarmsIn } from '../apps/server/src/robots/swarm';
import { DAY, dice, people, START, visit } from '../apps/server/src/robots/swarm.sim';
import { coneDays } from '../packages/shared/src/forecast';
import { madeUpDays, rng } from '../packages/shared/src/forecast.sim';
import { findHidden } from '../packages/shared/src/hidden';
import { madeUp } from '../packages/shared/src/hidden-sim';
import { differ, mean } from './lib/usual-ways';
import { DAYS, wikipedia } from './lib/wikipedia';

const OUT = process.argv[2] ?? 'docs/images';
mkdirSync(OUT, { recursive: true });

interface Look {
  ink: string;
  soft: string;
  faint: string;
  rule: string;
  rest: string;
  people: string;
  ai: string;
  wrong: string;
  good: string;
  wash: string;
  paper: string;
}
const LIGHT: Look = {
  ink: '#0b0d0c',
  soft: '#565b58',
  faint: '#6b706d',
  rule: '#dfe1dd',
  rest: '#d5dae0',
  people: '#2b6fd6',
  ai: '#1fb39a',
  wrong: '#dc5347',
  good: '#157347',
  wash: '#eaf1fb',
  paper: '#ffffff',
};
const DARK: Look = {
  ink: '#f0f3f6',
  soft: '#a9b1ba',
  faint: '#8d96a0',
  rule: '#30363d',
  rest: '#3b434c',
  people: '#6ba4f8',
  ai: '#3fd0b6',
  wrong: '#f4796c',
  good: '#4cc38a',
  wash: '#17263d',
  paper: '#0d1117',
};

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const at = (n: number) => String(Math.round(n * 10) / 10);
type Side = 'start' | 'middle' | 'end';
const text = (x: number, y: number, s: string, fill: string, size = 17, o: { side?: Side; bold?: boolean } = {}) =>
  `<text x="${at(x)}" y="${at(y)}" fill="${fill}" font-size="${size}"${o.bold ? ' font-weight="600"' : ''}${o.side && o.side !== 'start' ? ` text-anchor="${o.side}"` : ''}>${esc(s)}</text>`;
const dot = (x: number, y: number, r: number, fill: string, more = '') =>
  `<circle cx="${at(x)}" cy="${at(y)}" r="${r}" fill="${fill}"${more}/>`;
const rule = (x1: number, y1: number, x2: number, y2: number, stroke: string, more = '') =>
  `<line x1="${at(x1)}" y1="${at(y1)}" x2="${at(x2)}" y2="${at(y2)}" stroke="${stroke}"${more}/>`;
const bar = (x: number, y: number, w: number, h: number, fill: string, r = 2) =>
  `<rect x="${at(x)}" y="${at(y)}" width="${at(Math.max(0, w))}" height="${at(Math.max(0, h))}" rx="${r}" fill="${fill}"/>`;
const line = (pts: Array<[number, number]>, stroke: string, width = 2, more = '') =>
  `<path d="M${pts.map(([x, y]) => `${at(x)} ${at(y)}`).join('L')}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"${more}/>`;

/** `says`: the figure in words, for whoever can't see it. */
function figure(name: string, wide: number, high: number, says: string, draw: (l: Look) => string): void {
  for (const [end, l] of [
    ['', LIGHT],
    ['-dark', DARK],
  ] as const)
    writeFileSync(
      join(OUT, `${name}${end}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${wide} ${high}" width="${wide}" height="${high}" font-family="${FONT}" role="img" aria-label="${esc(says)}">\n${draw(l)}\n</svg>\n`,
    );
  console.log(`${name}: ${says}`);
}

// three hundred real articles, and a day when nothing was released
{
  const r = rng(1);
  const WAYS = [
    ['This week beside last week', 'yes when 10% apart'],
    ['A t-test', 'looked at every day'],
    ['RankTape', 'looked at every day'],
  ] as const;
  const ask = (x: number[], day: number) => {
    const sides = (days: number) => [x.slice(day - days, day), x.slice(day + 1, day + 1 + days)] as const;
    const [before, after] = sides(7);
    return [
      Math.abs(mean(after) / mean(before) - 1) > 0.1,
      Array.from({ length: 22 }, (_, d) => d + 7).some((days) => differ(...sides(days))),
      proofEngine({ a: x }).prove(day).crossed?.dir ?? 0,
    ];
  };
  const asked = (await wikipedia()).map(({ views }) => {
    const day = 84 + Math.floor(r() * (DAYS - 28 - 84));
    return {
      asItWas: ask(views, day),
      doubled: ask(
        views.map((v, i) => (i > day ? v * 2 : v)),
        day,
      ),
    };
  });
  const yes = WAYS.map((_, w) => asked.filter((a) => a.asItWas[w]).length);
  const seen = WAYS.map((_, w) => asked.filter((a) => a.doubled[w] === true || a.doubled[w] === 1).length);
  const names = WAYS.map(([w]) => w.replace('This', 'this').replace('A t', 'a t'));
  figure(
    'wikipedia',
    760,
    412,
    `300 Wikipedia articles and a random day for each, on which nothing was released. Said that something had changed: ${names.map((n, w) => `${n}, ${yes[w]}`).join('; ')}. With the readers doubled from that day on: ${names.map((n, w) => `${n}, ${seen[w]}`).join('; ')}.`,
    (l) =>
      [
        text(20, 26, '300 Wikipedia articles, a random day for each. Nothing was released.', l.soft, 17),
        ...WAYS.map(([name, how], w) => {
          const x = 20 + w * 252;
          const dots = asked
            .map((a, i) =>
              dot(x + 5 + (i % 20) * 11.5, 192 + Math.floor(i / 20) * 11.5, 4.2, a.asItWas[w] ? l.wrong : l.rest),
            )
            .join('');
          return `${text(x, 66, name, l.ink, 18, { bold: true })}${text(x, 89, how, l.soft, 16)}${text(x, 150, String(yes[w]), w === 2 ? l.ink : l.wrong, 52, { bold: true })}${text(x + 12 + String(yes[w]).length * 30, 150, 'said it changed', l.soft, 16)}${dots}${text(x, 396, `Readers doubled: ${seen[w]} noticed`, l.soft, 16)}`;
        }),
      ].join('\n'),
  );
}

// a hundred releases that changed nothing
{
  const LEVELS = [20, 50, 200];
  const called = Array.from({ length: 100 }, (_, i) => {
    const level = LEVELS[i % 3]!;
    const { total, release } = simulate({ seed: 1_000_003 + level * 10_000 + i, level, history: 182 });
    const sides = (days: number) =>
      [total.slice(release - days, release), total.slice(release + 1, release + 1 + days)] as const;
    const [before, after] = sides(7);
    return [
      Math.abs(mean(after) / mean(before) - 1) > 0.1,
      Array.from({ length: 22 }, (_, d) => d + 7).some((days) => differ(...sides(days))),
      proofEngine({ a: total }).prove(release).crossed !== null,
    ] as const;
  });
  const WAYS = [
    ['This week beside last week', 'called when 10% apart'],
    ['A t-test', 'looked at every day'],
    ['RankTape', 'looked at every day'],
  ] as const;
  const counts = WAYS.map((_, w) => called.filter((c) => c[w]).length);
  figure(
    'nothing-changed',
    760,
    410,
    `The same hundred releases, none of which changed anything. Called better or worse by: ${WAYS.map((w, i) => `${w[0].replace('This', 'this').replace('A t', 'a t')}, ${counts[i]}`).join('; ')}.`,
    (l) =>
      [
        text(20, 26, 'The same 100 releases. None of them changed anything.', l.soft, 17),
        ...WAYS.map(([name, how], w) => {
          const x = 20 + w * 252;
          const dots = called
            .map((c, i) => dot(x + 8 + (i % 10) * 21, 188 + Math.floor(i / 10) * 21, 6.5, c[w] ? l.wrong : l.rest))
            .join('');
          return `${text(x, 66, name, l.ink, 18, { bold: true })}${text(x, 89, how, l.soft, 16)}${text(x, 150, String(counts[w]), w === 2 ? l.ink : l.wrong, 52, { bold: true })}${text(x + (counts[w]! > 9 ? 70 : 40), 150, `wrong call${counts[w] === 1 ? '' : 's'}`, l.soft, 16)}${dots}`;
        }),
      ].join('\n'),
  );
}

// how one release is judged
{
  const judged = (seed: number) => {
    const site = simulate({ seed, level: 200, history: 182, lift: 0.5 });
    const engine = proofEngine({ a: site.total });
    return { site, engine, p: engine.prove(site.release) };
  };
  let seed = 1;
  while (!judged(seed).p.crossed) seed++;
  const { site, engine, p } = judged(seed);
  const day = p.crossed!.day;
  const look = p.looks.find((x) => x.day === day)!;
  // The same number, taken on each quiet day before: what `prove` holds the release against.
  const quiet = Array.from({ length: site.release - 1 - day - 28 + 1 }, (_, i) => engine.shift(28 + i, day));
  const real = Math.log(1 + look.estimate);
  const edge = look.line * (real / look.z);
  const from = site.release - 49;
  const shown = site.total.slice(from, site.release + day + 1);
  const most = Math.max(...shown);
  const pct = (v: number) => `${v > 0 ? '+' : '−'}${Math.round(Math.abs(Math.exp(v) - 1) * 100)}%`;
  figure(
    'one-release',
    760,
    440,
    `A release judged on day ${day}: visits ${pct(real)}, held against the same change taken on ${quiet.length} quiet days before it. It stands past the line at ${pct(edge)}.`,
    (l) => {
      const X = (i: number) => 24 + (i * 712) / (shown.length - 1);
      const Y = (v: number) => 172 - (v / most) * 118;
      const r = site.release - from;
      const span = Math.max(edge, real) * 1.18;
      const S = (v: number) => 380 + (v / span) * 340;
      const step = (2 * span) / 45;
      const bins = new Map<number, number>();
      for (const v of quiet) bins.set(Math.round(v / step), (bins.get(Math.round(v / step)) ?? 0) + 1);
      const top = Math.max(...bins.values());
      const bars = [...bins]
        .map(([b, n]) => bar(S(b * step) - 6.5, 370 - (n / top) * 104, 13, (n / top) * 104, l.rest))
        .join('');
      const edges = [edge, -edge]
        .map(
          (v) =>
            `${rule(S(v), 254, S(v), 376, l.faint, ' stroke-dasharray="3 4"')}${text(S(v), 396, pct(v), l.soft, 15, { side: 'middle' })}`,
        )
        .join('');
      return `${text(20, 24, 'Visits a day', l.ink, 17, { bold: true })}${rule(20, 172, 740, 172, l.rule)}
${rule(X(r), 40, X(r), 172, l.faint, ' stroke-dasharray="3 4"')}${text(X(r) - 8, 50, 'release', l.soft, 15, { side: 'end' })}
${line(
  shown.slice(0, r + 1).map((v, i) => [X(i), Y(v)]),
  l.faint,
)}${line(
        shown.slice(r).map((v, i) => [X(i + r), Y(v)]),
        l.people,
        2.5,
      )}
${text(20, 224, `Before and after, taken on ${quiet.length} days when nothing went live`, l.ink, 17, { bold: true })}
${bars}${rule(20, 370, 740, 370, l.rule)}${edges}${text(S(0), 396, 'no change', l.soft, 15, { side: 'middle' })}
${dot(S(real), 361, 7.5, l.people)}${text(S(real), 342, pct(real), l.people, 18, { side: 'middle', bold: true })}
${text(20, 430, `Day ${day}: past the line, where none of the quiet days came. We had given it 50% more.`, l.soft, 16)}`;
    },
  );
}

// visits an AI sent that don't say so
{
  const h = findHidden(madeUp({ seed: 1, named: 300, hidden: 200 }));
  const most = Math.max(...h.afterBins, ...h.beforeBins);
  const e = h.estimate!;
  figure(
    'hidden-ai',
    760,
    352,
    `Landings with no trail, by minutes before and after an AI read the same page: ${h.before} before, ${h.after} after. The estimate is ${e.likely} visits, likely ${e.low} to ${e.high}; 200 were hidden.`,
    (l) => {
      const W = 33;
      const Y = (n: number) => (n / most) * 180;
      const before = h.beforeBins.map((n, i) => bar(376 - (i + 1) * W + 3, 258 - Y(n), W - 3, Y(n), l.rest)).join('');
      // As many as came before, minute for minute, are chance. What stands on top came from the answer.
      const after = h.afterBins
        .map((n, i) => {
          const chance = Math.min(n, h.beforeBins[i]!);
          return `${bar(384 + i * W, 258 - Y(chance), W - 3, Y(chance), l.rest)}${n > chance ? bar(384 + i * W, 258 - Y(n), W - 3, Y(n - chance) - 2, l.ai) : ''}`;
        })
        .join('');
      return `${before}${after}${rule(20, 258, 740, 258, l.rule)}${rule(380, 40, 380, 266, l.faint, ' stroke-dasharray="3 4"')}
${text(380, 28, 'an AI reads the page', l.ink, 16, { side: 'middle', bold: true })}
${text(46, 62, `${h.before} landed before`, l.soft, 17)}${text(714, 62, `${h.after} landed after`, l.soft, 17, { side: 'end' })}${text(714, 85, `${h.after - h.before} more than chance`, l.ai, 17, { side: 'end', bold: true })}
${text(46, 280, `${h.minutes} minutes before`, l.faint, 15)}${text(714, 280, `${h.minutes} minutes after`, l.faint, 15, { side: 'end' })}
${text(20, 318, 'Visits that say nothing about where they came from, to the pages an AI had just opened.', l.soft, 16)}
${text(20, 341, `Not every reading is seen, so the estimate is ${e.likely}, likely ${e.low} to ${e.high}. We had hidden 200.`, l.soft, 16)}`;
    },
  );
}

// the forecast
{
  const r = rng(7919);
  let days = madeUpDays(r, 196);
  const shows = (d: number[]) =>
    mean(d.slice(-60)) >= 150 && Math.max(...d.slice(-49, -14)) < 2 * mean(d.slice(-49, -14));
  while (!shows(days)) days = madeUpDays(r, 196);
  const known = days.slice(0, -14);
  const came = days.slice(-14);
  const c = coneDays(known, 14)!;
  const inside = (i: number) => came[i]! >= c[i]!.lo80 && came[i]! <= c[i]!.hi80;
  const held = came.filter((_, i) => inside(i)).length;
  const past = known.slice(-35);
  const most = Math.max(...past, ...came, ...c.map((d) => d.hi95));
  figure(
    'forecast',
    760,
    322,
    `Two weeks ahead, drawn from the days before only. Of the 14 days that came, ${held} fell inside the band that promises 80%.`,
    (l) => {
      const X = (i: number) => 24 + (i * 712) / (past.length + 13);
      const Y = (v: number) => 262 - (v / most) * 214;
      const n = past.length;
      const band = (lo: 'lo80' | 'lo95', hi: 'hi80' | 'hi95', o: number) =>
        `<path d="M${at(X(n - 1))} ${at(Y(past[n - 1]!))}L${c.map((d, i) => `${at(X(n + i))} ${at(Y(d[hi]))}`).join('L')}L${[
          ...c,
        ]
          .reverse()
          .map((d, i) => `${at(X(n + 13 - i))} ${at(Y(d[lo]))}`)
          .join('L')}Z" fill="${l.people}" fill-opacity="${o}"/>`;
      return `${band('lo95', 'hi95', 0.12)}${band('lo80', 'hi80', 0.2)}
${rule(20, 262, 740, 262, l.rule)}${rule(X(n - 1), 30, X(n - 1), 262, l.faint, ' stroke-dasharray="3 4"')}${text(X(n - 1) - 8, 42, 'today', l.soft, 15, { side: 'end' })}
${line(
  past.map((v, i) => [X(i), Y(v)]),
  l.faint,
)}${line(
        c.map((d, i) => [X(n + i), Y(d.mid)]),
        l.people,
        2,
        ' stroke-dasharray="2 5"',
      )}
${came.map((v, i) => dot(X(n + i), Y(v), 4.5, inside(i) ? l.people : l.wrong, ` stroke="${l.paper}" stroke-width="2"`)).join('')}
${text(20, 300, `The dots came later: ${held} of 14 inside the band that promises 80%.`, l.soft, 16)}`;
    },
  );
}

// one robot, fourteen names
{
  const r = dice(1);
  const LANDS = ['KH', 'ID', 'NG', 'PE', 'ES', 'IQ', 'CO', 'JP', 'IQ', 'PE', 'ID', 'KH', 'NG', 'AR'];
  const from = START + 14 * DAY;
  const crowd = people(r, 160);
  const robot = LANDS.map((country, i) =>
    visit({ at: from + i * 2800, country, entry: ['/a', '/b', '/', '/c', '/d', '/e', '/f'][i % 7]!, w: 1280 }),
  );
  const found = swarmsIn([...crowd, ...robot], 28)[0]!;
  const own = new Set(found.visits.map((v) => v.sid));
  const long = Math.round((found.to - found.from) / 1000);
  figure(
    'one-robot',
    760,
    404,
    `Four weeks of visits to a small website. Fourteen of them, from ${found.countries.length} countries, came within ${long} seconds: one robot. The ${crowd.length} people around it stay.`,
    (l) => {
      // A column for every eight hours, one dot a visit.
      const slot = (t: number) => Math.floor((t - START) / (DAY / 3));
      const high = new Map<number, number>();
      const X = (s: number) => 27 + (s * 706) / 83;
      const all = [...crowd, ...robot]
        .sort((a, b) => a.at - b.at)
        .map((v) => {
          const s = slot(v.at);
          const n = high.get(s) ?? 0;
          high.set(s, n + 1);
          return dot(X(s), 206 - n * 9.6, 3.8, own.has(v.sid) ? l.wrong : l.people);
        });
      const Z = (t: number) => 56 + ((t - found.from) / (found.to - found.from)) * 640;
      const mid = X(slot(from));
      return `${text(20, 24, 'Four weeks on a small website, a dot a visit', l.ink, 17, { bold: true })}
${rule(20, 214, 740, 214, l.rule)}${all.join('')}
<path d="M${at(mid - 4)} 220L24 278M${at(mid + 4)} 220L736 278" stroke="${l.rule}" fill="none"/>
${rule(20, 316, 740, 316, l.rule)}${robot.map((v) => dot(Z(v.at), 304, 6, l.wrong)).join('')}${robot.map((v) => text(Z(v.at), 338, v.country, l.soft, 15, { side: 'middle' })).join('')}
${text(20, 366, `${long} seconds of it: ${found.visits.length} “people” from ${found.countries.length} countries, one screen size, and nobody does a thing.`, l.soft, 16)}
${text(20, 389, `Alone each passes for a person. Together they are one robot. The ${crowd.length} blue dots stay.`, l.soft, 16)}`;
    },
  );
}

// where the clicks went
{
  const { given } = clickWorld(1, { people: 0.9, slip: 0.5, drops: true, searches: 60 });
  const r = receipt(given);
  const NAMES: Record<string, string> = {
    left: 'A page left Google',
    place: 'Pages slipped',
    press: 'Same place, pressed less',
    demand: 'Fewer people searched',
    joined: 'New pages',
    small: 'Small searches, come and gone',
  };
  const sign = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n)}`;
  const count = (n: number) => n.toLocaleString('en-US');
  figure(
    'where-clicks-went',
    760,
    62 + r.lines.length * 42 + 58,
    `Clicks from Google went from ${r.before} to ${r.now}. ${r.lines.map((x) => `${NAMES[x.id]}: ${x.clicks}`).join(', ')}. The lines add up to ${r.change}.`,
    (l) => {
      const low = Math.min(r.now, ...r.lines.reduce<number[]>((a, x) => [...a, (a.at(-1) ?? r.before) + x.clicks], []));
      const S = (v: number) => 360 + ((v - low) / (r.before - low)) * 372;
      let run = r.before;
      const rows = r.lines.map((x, i) => {
        const y = 52 + i * 42;
        const [a, b] = [run, run + x.clicks];
        run = b;
        const [left, right] = [S(Math.min(a, b)), S(Math.max(a, b))];
        return `${text(20, y + 18, NAMES[x.id]!, l.ink, 17)}${bar(left, y, Math.max(3, right - left), 24, x.clicks < 0 ? l.wrong : l.good, 3)}${text(left - 10, y + 18, sign(x.clicks), l.soft, 16, { side: 'end' })}${i < r.lines.length - 1 ? rule(S(b), y + 24, S(b), y + 42, l.faint) : ''}`;
      });
      const y = 52 + r.lines.length * 42;
      return `${text(20, 28, `${count(r.before)} clicks from Google in 28 days`, l.ink, 17, { bold: true })}
${rows.join('\n')}
${rule(20, y + 4, 740, y + 4, l.rule)}${text(20, y + 34, `${count(r.now)} in the next 28`, l.ink, 17, { bold: true })}${text(740, y + 34, `${r.lines.map((x) => sign(x.clicks)).join('  ')}  =  ${sign(r.change)}`, l.soft, 16, { side: 'end' })}`;
    },
  );
}

// a release, day by day
figure(
  'a-release',
  760,
  418,
  'An example of one release, day by day. On day 0 it is seen through Vercel, GitHub, the command line or the script, and a prediction can be locked. In the days after, RankTape notes which search engines and AI have read the changed pages again. From day 7 to day 28 it looks once a day, and the first look past the line is the answer.',
  (l) => {
    const X = (d: number) => 372 + d * 12.6;
    const lane = (y: number, name: string, more: string) =>
      `${text(20, y - 8, name, l.ink, 17, { bold: true })}${text(20, y + 13, more, l.soft, 15)}`;
    const looks = Array.from({ length: 22 }, (_, i) => i + 7);
    const read = (d: number, who: string) => `${dot(X(d), 216, 5, l.ai)}${text(X(d) + 11, 221, who, l.soft, 15)}`;
    return `${[-28, 7, 14, 21, 28].map((d) => `${rule(X(d), 30, X(d), 36, l.faint)}${text(X(d), 22, d < 0 ? 'day −28' : d === 28 ? '28' : `day ${d}`, l.faint, 15, { side: d === 28 ? 'end' : d < 0 ? 'start' : 'middle' })}`).join('')}
${rule(20, 36, 740, 36, l.rule)}${bar(X(-28), 42, 28 * 12.6 - 2, 14, l.rest, 3)}${bar(X(0) + 2, 42, 28 * 12.6 - 2, 14, l.people, 3)}
${rule(X(0), 10, X(0), 312, l.faint, ' stroke-dasharray="3 4"')}${text(X(0) + 8, 22, 'live', l.ink, 15, { bold: true })}
${lane(104, 'The release', 'seen through Vercel, GitHub or one command')}${dot(X(0), 100, 7, l.people)}
${lane(162, 'What was said', 'locked with a hash before any result')}${dot(X(0), 158, 7, l.ink)}${text(X(0) + 16, 163, '“visits from Google up 10% in 28 days”', l.soft, 15)}
${lane(220, 'Who has read it again', 'from the robots’ own visits')}${read(2, 'ChatGPT')}${read(9, 'Google')}
${lane(290, 'Did it help?', 'one look a day, beside a year of quiet days')}${looks.map((d) => dot(X(d), 286, d === 16 ? 7 : 4, d === 16 ? l.people : l.rest)).join('')}${text(X(16), 268, 'past the line', l.people, 15, { side: 'middle', bold: true })}
${rule(20, 332, 740, 332, l.rule)}
${text(20, 364, '“Helped: about 31% more visits than in the 4 weeks before, more than this site', l.ink, 16)}
${text(20, 386, 'moves by itself, clear from day 16.”', l.ink, 16)}${text(290, 386, 'Before that it says: no clear change.', l.soft, 16)}`;
  },
);

// the way of one visit
figure(
  'a-visit',
  760,
  420,
  'The way of one visit: the script in the browser, the door, the save queue, ClickHouse. Every hit is written in a ledger. Arrived is kept out, repeats, pings and counted. Counted is saved, waiting and lost. What is left over is an alarm.',
  (l) => {
    const box = (x: number, y: number, w: number, name: string, lines: string[], edge = l.rule) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${46 + lines.length * 21}" rx="8" fill="none" stroke="${edge}" stroke-width="1.5"/>${text(x + 14, y + 28, name, l.ink, 17, { bold: true })}${lines.map((t, i) => text(x + 14, y + 51 + i * 21, t, l.soft, 15)).join('')}`;
    const go = (x1: number, y1: number, x2: number, y2: number) => {
      const [dx, dy] = [Math.sign(x2 - x1), Math.sign(y2 - y1)];
      const tip = dx
        ? `M${x2 - 7 * dx} ${y2 - 5}L${x2} ${y2}L${x2 - 7 * dx} ${y2 + 5}`
        : `M${x2 - 5} ${y2 - 7 * dy}L${x2} ${y2}L${x2 + 5} ${y2 - 7 * dy}`;
      return `<path d="M${x1} ${y1}L${x2} ${y2}${tip}" fill="none" stroke="${l.faint}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    };
    return `${box(20, 20, 158, 'The script', ['numbers each hit', '1, 2, 3 …', 'and keeps it until', 'it was taken'])}
${go(178, 75, 206, 75)}${box(206, 20, 166, 'The door', ['robot? copy of the', 'site? sent twice?', 'whose visit is it,', 'and from where?'])}
${go(372, 75, 400, 75)}${box(400, 20, 158, 'The queue', ['rows wait a', 'moment and go', 'in batches'])}
${go(558, 75, 586, 75)}${box(586, 20, 154, 'ClickHouse', ['the numbers', 'you see'])}
${go(470, 129, 470, 176)}${go(510, 176, 510, 129)}${box(400, 176, 340, 'The disk', ['when the database is down, until it is back'])}
${rule(20, 282, 740, 282, l.rule)}${text(20, 312, 'The ledger, for every website and hour', l.ink, 17, { bold: true })}
${text(20, 342, 'arrived', l.people, 17)}${text(96, 342, '=  kept out, by reason  +  repeats  +  pings  +  counted', l.soft, 17)}
${text(20, 370, 'counted', l.people, 17)}${text(96, 370, '=  saved  +  waiting  +  lost', l.soft, 17)}
${text(20, 402, 'Whatever is left over is an alarm: a visit went missing and nobody wrote it down.', l.soft, 16)}`;
  },
);

// the brain
figure(
  'the-brain',
  760,
  384,
  'The brain, every night for every website: guard, detect, diagnose, doubt, explain, verify. Doubt asks seven questions. The word because is only allowed when the evidence has earned it. Arithmetic and templates; with a key an AI may reword the sentence, and the last step checks it too.',
  (l) => {
    const STEPS: Array<[string, string, string]> = [
      ['1  Guard', 'Is yesterday complete? Did the script run all day?', 'no: it says so, and judges nothing'],
      ['2  Detect', 'Is it out of the ordinary for this website?', 'most nights end here'],
      ['3  Diagnose', 'Which source, page, country or device explains it?', ''],
      [
        '4  Doubt',
        'Robots? A Google update? The weekday? One page? A release?',
        'seven tests: what they can’t rule out is said',
      ],
      ['5  Explain', 'One sentence, made only of the facts left standing', ''],
      ['6  Verify', 'Is every number and name in the facts? Was “because” earned?', 'no: it isn’t shown'],
    ];
    return `${rule(31, 30, 31, 320, l.rule, ' stroke-width="2"')}${STEPS.map(([name, asks, or], i) => {
      const y = 30 + i * 54;
      return `${dot(31, y, 8, i === 3 ? l.people : l.faint, ` stroke="${l.paper}" stroke-width="3"`)}${text(56, y + 6, name, l.ink, 17, { bold: true })}${text(168, y + 6, asks, l.ink, 16)}${or ? text(168, y + 26, or, l.soft, 15) : ''}`;
    }).join('\n')}
${text(20, 368, 'Arithmetic and templates. With a key of yours an AI may reword step 5; step 6 checks it too.', l.soft, 15)}`;
  },
);

// a sale and its visit
figure(
  'a-sale',
  760,
  420,
  'How a payment finds the visit it came from. Tried in this order, the first that holds wins: the reference the checkout carried, a customer known from before, the page they came back to after paying, the email of a signed-in user, the page they landed on as the shop reports it, and last the only visit there was at that time, which is marked likely. If none holds the sale stands in a row of its own, Not tied to a visit.',
  (l) => {
    const WAYS: Array<[string, string]> = [
      ['the reference your checkout carried', 'ranktape.ref()'],
      ['a customer who paid before', 'their first visit'],
      ['the page they came back to', 'its address names the checkout'],
      ['the email of someone signed in', 'kept as a hash'],
      ['the page they landed on, as the shop reports it', 'Shopify'],
    ];
    const Y = (i: number) => 112 + i * 42;
    return `${text(20, 28, 'A payment arrives, signed by Stripe, Paddle or another: $29', l.ink, 17, { bold: true })}
${text(20, 56, 'Which visit brought it? The first answer that holds is taken.', l.soft, 16)}
${rule(31, 84, 31, 352, l.rule, ' stroke-width="2"')}
${WAYS.map(([a, b], i) => `${dot(31, Y(i) - 6, 8, l.good, ` stroke="${l.paper}" stroke-width="3"`)}${text(56, Y(i), a, l.ink, 17)}${text(440, Y(i), b, l.soft, 16)}`).join('\n')}
${dot(31, Y(5) - 6, 8, l.faint, ` stroke="${l.paper}" stroke-width="3"`)}${text(56, Y(5), 'the only visit there was at that time', l.ink, 17)}${text(440, Y(5), 'marked “likely”', l.soft, 16)}
${dot(31, Y(6) - 10, 8, l.wrong, ` stroke="${l.paper}" stroke-width="3"`)}${text(56, Y(6) - 4, 'none of them: a row of its own, “Not tied to a visit”', l.ink, 17)}
${text(20, 404, 'That row is never shared out among the others: what a source earned is what it earned.', l.soft, 16)}`;
  },
);

// what Vercel tells
figure(
  'from-vercel',
  760,
  318,
  'Two signals from Vercel, with nothing added to the website. A production deployment arrives as a signed webhook and becomes a release with its commit. A request from a search or AI robot arrives through a log drain that lets only those through, is checked against the addresses its company publishes, and becomes a reading of that page. Together they say who has read a page since it changed.',
  (l) => {
    const box = (x: number, y: number, w: number, name: string, lines: string[]) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${42 + lines.length * 21}" rx="8" fill="none" stroke="${l.rule}" stroke-width="1.5"/>${text(x + 14, y + 27, name, l.ink, 16, { bold: true })}${lines.map((t, i) => text(x + 14, y + 49 + i * 21, t, l.soft, 15)).join('')}`;
    const go = (x1: number, x2: number, y: number) =>
      `<path d="M${x1} ${y}L${x2} ${y}M${x2 - 7} ${y - 5}L${x2} ${y}L${x2 - 7} ${y + 5}" fill="none" stroke="${l.faint}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    return `${box(20, 14, 206, 'A deployment is live', ['a webhook, signed'])}${go(226, 262, 52)}${box(262, 14, 222, 'A release', ['its commit and message'])}${go(484, 520, 52)}${box(520, 14, 220, 'Did it help?', ['one look a day, from day 7'])}
${box(20, 112, 206, 'A robot asks for a page', ['a log drain that lets', 'only robots’ lines through'])}${go(226, 262, 160)}${box(262, 112, 222, 'Is it who it says?', ['its address against the list', 'its company publishes'])}${go(484, 520, 160)}${box(520, 112, 220, 'A reading', ['which AI, which page,', 'and the answer it got'])}
${rule(20, 234, 740, 234, l.rule)}
${text(20, 266, 'ChatGPT has not read /pricing since you changed it.', l.ink, 17, { bold: true })}
${text(20, 294, 'So it can’t answer from the new page yet. Nothing was added to the website to know that.', l.soft, 15)}`;
  },
);
