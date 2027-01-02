#!/usr/bin/env bun
import { basename } from 'node:path';
import { OldFileError } from '../packages/shared/src/old/read';
import { askEveryDay, askOne, dayOf, NEEDED, readDays } from './lib/yours';

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--released');
const stop = (why: string): never => {
  console.error(`\n${why}\n`);
  process.exit(1);
};
if (!file) stop('bun run yours visits.csv [--released 2026-11-03,2026-12-01]');
if (!(await Bun.file(file!).exists())) stop(`There is no ${file} here.`);
const released = args.includes('--released')
  ? (args[args.indexOf('--released') + 1] ?? '')
      .split(',')
      .map((d) => dayOf(d) ?? stop(`"${d}" is no day. Write it as 2026-11-03.`))
  : [];

const colour = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, s: string) => (colour ? `\x1b[${code}m${s}\x1b[0m` : s);
const say = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const share = (x: number) => `${(x * 100).toFixed(1)}%`;

try {
  const days = await readDays(basename(file!), Bun.file(file!));
  const usual = [...days.visits].sort((a, b) => a - b)[days.visits.length >> 1]!;
  const verdicts = released.map((d) => ({ day: d, said: askOne(days, d, released) }));
  const asked = days.visits.length >= NEEDED ? askEveryDay(days, released) : null;
  if (args.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          from: days.from,
          days: days.visits.length,
          counted: days.called,
          usual,
          released: verdicts,
          every_day: asked,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  const until = new Date(Date.parse(days.from) + (days.visits.length - 1) * 86_400_000).toISOString().slice(0, 10);
  console.log(
    `\n${paint(1, basename(file!))}: ${days.visits.length.toLocaleString('en-US')} days, ${say(days.from)} to ${say(until)}, ${usual.toLocaleString('en-US')} ${days.called} on a usual day.\n`,
  );
  if (verdicts.length)
    console.log(
      `${paint(1, 'What you released')}\n${verdicts.map((v) => `  ${say(v.day).padStart(11)}  ${v.said}`).join('\n')}\n`,
    );
  if (!asked)
    console.log(`With ${NEEDED} days it also says how often each way of looking would have been wrong here.\n`);
  else {
    console.log(
      `${paint(1, `As if something had gone live on each of ${asked.days} days. How often would you have heard that it changed something?`)}`,
    );
    console.log(`  ${share(asked.week).padStart(7)}  this week beside last week, more than 10% apart`);
    console.log(`  ${share(asked.test).padStart(7)}  a t-test on the days before and after, looked at every day`);
    console.log(`  ${share(asked.ours).padStart(7)}  RankTape, looked at every day`);
    console.log(paint(2, `           Your website did change on some of them, so not every yes is wrong.\n`));
    if (asked.turns.length) {
      const big = [...asked.turns].sort((a, b) => Math.abs(Math.log1p(b.by)) - Math.abs(Math.log1p(a.by))).slice(0, 8);
      console.log(`${paint(1, 'Where RankTape says that something did change. Do you remember what it was?')}`);
      for (const t of asked.turns.filter((x) => big.includes(x)))
        console.log(
          `  ${say(t.day).padStart(11)}  ${t.by < 0 ? '−' : '+'}${Math.abs(Math.round(t.by * 100))}% in the four weeks after`,
        );
      if (asked.turns.length > big.length)
        console.log(paint(2, `  and ${asked.turns.length - big.length} smaller ones`));
    } else console.log('RankTape sees no day here on which something lasting changed.');
    console.log(
      `\nToday a change that stays would show within four weeks when it is larger than about ${Math.round(asked.smallest * 100)}%.\n`,
    );
  }
} catch (e) {
  if (e instanceof OldFileError) stop(e.message);
  throw e;
}
