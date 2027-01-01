import type { Database } from 'bun:sqlite';
import { existsSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { kvGet, kvSet } from '../db/app';
import { USER_AGENT } from '../growth/safe-fetch';
import { copiesIn, copyNo, openCatalogue } from './catalogue';
import { openShelf } from './rewind';

let shelf: Database | null = null;
let hopes = 100;
export function theShelf(): Database {
  if (!shelf) {
    shelf = openCatalogue(join(config.dataDir, 'rewind.db'));
    openShelf(shelf);
  }
  return shelf;
}

const LIST = 'rewind:copies';
const DAY = 86_400_000;
const LEAVE = 8e9;

export function askedFor(db: Database, site: string, now = Date.now()): void {
  db.query(
    'INSERT INTO asked (site, at) VALUES (?1, ?2) ON CONFLICT (site) DO UPDATE SET at = ?2 WHERE at < ?2 - 86400000',
  ).run(site, now);
}

const SITES = 8_000;
export function trim(db: Database, most = SITES): number {
  const old = (
    db.query('SELECT site FROM asked ORDER BY at DESC LIMIT -1 OFFSET ?').all(most) as { site: string }[]
  ).map((r) => r.site);
  db.transaction(() => {
    for (const site of old)
      for (const t of ['held', 'told', 'today', 'asked']) db.query(`DELETE FROM ${t} WHERE site = ?`).run(site);
  })();
  return old.length;
}

export function wanted(ids: string[]): string[] {
  const nos = ids
    .filter((id) => /^CC-MAIN-20(1[3-9]|[2-9]\d)-\d{2}$/.test(id))
    .map((id) => ({ id, no: copyNo(id) }))
    .sort((a, b) => b.no - a.no);
  return nos.filter(({ no }, i) => no >= 201800 || i % 2 === 0).map(({ id }) => id);
}

async function listOf(now: number): Promise<string[]> {
  const had = await kvGet<{ at: number; ids: string[] }>(LIST);
  if (had && now - had.at < 3 * DAY) return had.ids;
  const r = await fetch('https://index.commoncrawl.org/collinfo.json', {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`the list of copies answered ${r.status}`);
  const ids = ((await r.json()) as Array<{ id: string }>).map((c) => c.id);
  await kvSet(LIST, { at: now, ids });
  return ids;
}

export const ENOUGH = 0.9;
export function filled(): { copies: number; share: number } {
  const copies = copiesIn(theShelf()).length;
  return { copies, share: Math.min(1, copies / hopes) };
}

let filling: ReturnType<typeof Bun.spawn> | null = null;
async function fillShelf(now = Date.now()): Promise<number> {
  if (filling) return 0;
  const want = wanted(await listOf(now));
  const have = new Set(copiesIn(theShelf()));
  const missing = want.filter((id) => !have.has(copyNo(id)));
  const { bavail, bsize } = statfsSync(config.dataDir);
  const room = Math.max(0, Math.floor((bavail * bsize - LEAVE) / 45e6));
  hopes = Math.max(1, have.size + Math.min(missing.length, room));
  if (!missing.length) return 0;
  if (room <= 0) {
    console.warn(`[rewind] the disk is too full for more old copies: ${Math.round((bavail * bsize) / 1e9)} GB left`);
    return 0;
  }
  const cmd = [
    process.execPath,
    '--smol',
    join(import.meta.dir, 'pass.ts'),
    join(config.dataDir, 'rewind.db'),
    USER_AGENT,
    ...missing.slice(0, room),
  ];
  const p = Bun.spawn(existsSync('/usr/bin/nice') ? ['/usr/bin/nice', '-n', '19', ...cmd] : cmd, {
    env: { PATH: process.env.PATH ?? '', NODE_ENV: process.env.NODE_ENV ?? '' },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  filling = p;
  const from = Date.now();
  void p.exited.then((code) => {
    filling = null;
    const n = copiesIn(theShelf()).length - have.size;
    console.log(
      `[rewind] ${n} old copies of the web catalogued in ${Math.round((Date.now() - from) / 1000)}s${code ? `, stopped with ${code}` : ''}`,
    );
    if (code && !stopped) again = setTimeout(tick, 20 * 60_000);
  });
  return missing.length;
}

let stopped = false;
let again: ReturnType<typeof setTimeout> | undefined;
const tick = () =>
  void fillShelf()
    .then(() => trim(theShelf()))
    .catch((e) => console.error('[rewind] shelf', (e as Error).message));

export const shelfSays = (): string =>
  config.webMaps
    ? 'The old copies are still being put on the shelf. Try again in an hour.'
    : 'This server keeps no old copies of the web. WEB_MAPS=1 in its .env switches them on.';

export function startShelf(): () => void {
  if (!config.webMaps || (!config.isProd && process.env.REWIND_FILL !== '1')) return () => {};
  stopped = false;
  again = setTimeout(tick, 90_000);
  const timer = setInterval(tick, 6 * 3_600_000);
  return () => {
    stopped = true;
    clearTimeout(again);
    clearInterval(timer);
    filling?.kill();
  };
}
