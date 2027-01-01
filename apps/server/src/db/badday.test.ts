import { afterAll, describe, expect, setSystemTime, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InsertBuffer, checkDiskOf, deliverFromDisk } from './clickhouse';
import { Spool } from './spool';
import { HOUR, Ledger } from '../ingest/ledger';

type Row = { site_id: string; n: number };
type Mood = 'up' | 'down' | 'flaky' | 'deaf';

const TICK = 10_000;
const START = Date.UTC(2026, 11, 1);
const DAY = 24 * HOUR;
const SITES = 40;

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const onTick = (t: number) => START + Math.floor((t - START) / TICK) * TICK;

function faultsOf(r: () => number) {
  const moods: Array<{ from: number; to: number; mood: Mood }> = [];
  for (let i = 1 + Math.floor(r() * 5); i > 0; i--) {
    const from = onTick(START + r() * DAY);
    moods.push({
      from,
      to: from + Math.round((1 + r() * r() * 180) * 60_000),
      mood: (['down', 'flaky', 'deaf'] as const)[Math.floor(r() * 3)]!,
    });
  }
  const at = (k: number) => Array.from({ length: k }, () => onTick(START + r() * DAY));
  const deploys = at(Math.floor(r() * 5));
  const crashes = at(Math.floor(r() * 3));
  const torn = Array.from({ length: Math.floor(r() * 3) }, () => {
    const m = moods[Math.floor(r() * moods.length)]!;
    return onTick(m.from + r() * (m.to - m.from));
  });
  for (const t of torn) deploys.push(t + TICK * (1 + Math.floor(r() * 7)));
  const full = at(r() < 0.5 ? 1 : 0).map((from) => ({ from, to: from + Math.round(r() * 3 * HOUR) }));
  return { moods, deploys: new Set(deploys), crashes: new Set(crashes), torn: new Set(torn), full };
}

function fakeClickHouse(r: () => number, moodNow: () => Mood) {
  const landed = new Map<number, number>();
  const seen = new Set<string>();
  const window: string[] = [];
  return {
    landed,
    insert: async (_t: string, rows: unknown[], token?: string) => {
      const mood = moodNow();
      if (mood === 'down' || (mood === 'flaky' && r() < 0.4)) throw new Error('refused');
      const key = token ?? 'sum:' + JSON.stringify(rows);
      if (!seen.has(key)) {
        for (const row of rows as Row[]) landed.set(row.n, (landed.get(row.n) ?? 0) + 1);
        seen.add(key);
        window.push(key);
        if (window.length > 1000) seen.delete(window.shift()!);
      }
      if ((mood === 'deaf' && r() < 0.5) || (mood === 'flaky' && r() < 0.15))
        throw new Error('timed out (but it landed)');
    },
  };
}

const rate = (t: number) => 0.35 * (1 + 0.8 * Math.sin((2 * Math.PI * ((t - START) / HOUR - 9)) / 24));

function poisson(r: () => number, mean: number): number {
  const limit = Math.exp(-mean);
  let k = 0;
  for (let p = r(); p > limit; p *= r()) k++;
  return k;
}

interface Day {
  hash: string;
  visits: number;
  landed: number;
  twice: number;
  missing: number[];
  lostInCrashes: number;
  unreadable: number;
  problems: string[];
}

async function simulate(seed: number): Promise<Day> {
  const dir = await mkdtemp(join(tmpdir(), 'omh-badday-'));
  const r = random(seed);
  const faults = faultsOf(random(seed ^ 0x9e3779b9));
  const moodNow = () => faults.moods.find((m) => Date.now() >= m.from && Date.now() < m.to)?.mood ?? 'up';
  const db = fakeClickHouse(random(seed ^ 0x51ed270b), moodNow);
  const trace: string[] = [];
  const problems: string[] = [];
  const maybe = new Set<number>();
  let unreadable = 0;
  let cuts = 0;
  let dying = false;

  const life = () => {
    const ledger = new Ledger();
    const spool = new Spool(join(dir, 'spool'), 25);
    spool.onUnreadable = (table, k) => {
      unreadable += k;
      if (table === 'events') ledger.unreadable(k, Date.now());
      trace.push(`${Date.now()}: unreadable ${k}`);
    };
    const spill = async (table: string, rows: unknown[], token?: string) => {
      if (faults.full.some((f) => Date.now() >= f.from && Date.now() < f.to))
        throw new Error('the disk limit is reached');
      if (!dying) return spool.add(table, rows, token);
      const text = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
      const cut = 1 + Math.floor(r() * (text.length - 1));
      if (token && r() < 0.5) return spool.add(table, rows, token);
      if (token)
        await writeFile(join(dir, 'spool', `${table}.${Date.now()}.999.${token}.batch.part`), text.slice(0, cut));
      else {
        const live = join(dir, 'spool', `${table}.jsonl`);
        const before = await readFile(live, 'utf8').catch(() => '');
        await appendFile(live, (before && !before.endsWith('\n') ? '\n' : '') + text.slice(0, cut));
        let end = 0;
        for (const row of rows as Row[]) {
          end += JSON.stringify(row).length + 1;
          if (end <= cut) written.add(row.n);
          else if (end - JSON.stringify(row).length - 1 < cut) cuts++;
        }
      }
      trace.push(
        `${Date.now()}: died writing ${rows.length} rows ${token ? 'batch' : 'append'} cut ${cut}/${text.length} at end ${JSON.stringify(text.slice(Math.max(0, cut - 20), cut))}`,
      );
      throw new Error('the machine died');
    };
    const buffer = new InsertBuffer<Row>('events', Number.MAX_SAFE_INTEGER, db.insert, spill, ledger);
    return { ledger, spool, buffer, ticks: 0 };
  };
  const written = new Set<number>();
  let now = life();
  const send = () => now.spool.send(deliverFromDisk(db.insert, now.ledger)).catch(() => {});
  const die = (why: string) => {
    let k = 0;
    for (const row of now.buffer.held()) if (!written.has(row.n)) (maybe.add(row.n), k++);
    written.clear();
    trace.push(`${why} ${k}`);
    now = life();
  };
  const balanced = (when: string) => {
    const b = now.ledger.balance(now.buffer.held());
    if (b.unbalanced !== 0) problems.push(`${when}: the ledger is off by ${b.unbalanced}`);
    return b;
  };

  const error = console.error;
  console.error = () => {};
  let visits = 0;
  try {
    await rm(join(dir, 'spool'), { recursive: true, force: true });
    for (let t = START; t < START + DAY; t += TICK) {
      setSystemTime(new Date(t));
      for (let k = poisson(r, (rate(t) * TICK) / 1000); k > 0; k--)
        now.buffer.push({ site_id: `s${Math.floor(r() * SITES)}`, n: visits++ });
      if (now.buffer.size && !(await now.buffer.flush())) trace.push(`${t}: save failed`);
      if (++now.ticks % 3 === 0) {
        const gone = await checkDiskOf(now.spool, now.buffer, now.ledger, send);
        if (gone) problems.push(`${new Date(t).toISOString()}: the disk is short ${gone} rows it said it kept`);
      }
      if ((t - START) % HOUR === 0) {
        now.ledger.drain();
        now.ledger.prune(now.buffer.held(), t);
        balanced(new Date(t).toISOString());
      }
      if (faults.torn.has(t)) {
        dying = true;
        await now.buffer.flush();
        await now.buffer.spillAll();
        dying = false;
        die(`${t}: killed while writing`);
      } else if (faults.crashes.has(t)) die(`${t}: killed`);
      if (faults.deploys.has(t)) {
        await now.buffer.flush();
        await now.buffer.spillAll();
        balanced(`${new Date(t).toISOString()} before a restart`);
        die(`${t}: restarted`);
      }
    }
    faults.moods.length = 0;
    faults.full.length = 0;
    setSystemTime(new Date(START + DAY + HOUR));
    await now.buffer.flush();
    await send();
    await now.buffer.flush();
    const end = balanced('the end of the day');
    if (end.waiting !== 0) problems.push(`${end.waiting} rows still waiting at the end`);
    const left = (await readdir(join(dir, 'spool')).catch(() => [] as string[])).filter((f) => !f.endsWith('.part'));
    if (left.length) problems.push(`left on the disk: ${left.join(', ')}`);
    if (unreadable !== cuts) problems.push(`${cuts} lines were cut short, ${unreadable} counted lost`);
  } finally {
    console.error = error;
    setSystemTime();
    await rm(dir, { recursive: true, force: true });
  }

  let twice = 0;
  const missing: number[] = [];
  for (let n = 0; n < visits; n++) {
    const k = db.landed.get(n) ?? 0;
    if (k > 1) twice++;
    if (k === 0 && !maybe.has(n)) missing.push(n);
  }
  const lostInCrashes = [...maybe].filter((n) => !db.landed.has(n)).length;
  trace.push(
    `visits ${visits} landed ${db.landed.size} twice ${twice} missing ${missing.join(',')} lost ${lostInCrashes} unreadable ${unreadable}`,
    ...problems,
  );
  if (process.env.DAYLOG === String(seed))
    process.stdout.write(trace.filter((l) => !l.includes('save failed')).join('\n') + '\n');
  return {
    hash: createHash('sha256').update(trace.join('\n')).digest('hex'),
    visits,
    landed: db.landed.size,
    twice,
    missing,
    lostInCrashes,
    unreadable,
    problems,
  };
}

const FOUND = [16, 99, 102, 104];
const SEEDS = [
  ...Array.from({ length: Number(process.env.DAYS ?? 24) }, (_, i) => i + 1),
  ...FOUND.filter((s) => s > Number(process.env.DAYS ?? 24)),
];

describe('a simulated day with faults', () => {
  afterAll(() => setSystemTime());

  test('every seed: nothing lands twice, nothing we kept goes missing, the ledger always balances', async () => {
    const bad: string[] = [];
    let visits = 0;
    let lost = 0;
    for (const seed of SEEDS) {
      const d = await simulate(seed);
      visits += d.visits;
      lost += d.lostInCrashes;
      if (d.twice || d.missing.length || d.problems.length)
        bad.push(
          `seed ${seed}: twice ${d.twice}, missing ${d.missing.length} (${d.missing.slice(0, 5).join(', ')}), ${d.problems.slice(0, 3).join('; ')}`,
        );
    }
    expect(bad).toEqual([]);
    expect(visits).toBeGreaterThan(SEEDS.length * 20_000);
    expect(lost).toBeGreaterThan(0);
  }, 120_000);

  test('the same seed is the same day, to the last byte of its story', async () => {
    const a = await simulate(7);
    const b = await simulate(7);
    expect(a.hash).toBe(b.hash);
    expect((await simulate(8)).hash).not.toBe(a.hash);
  }, 60_000);
});
