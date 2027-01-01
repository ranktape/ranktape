import { appendFile, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { tell } from '../lib/fellback';

const LIVE = /^([a-z_]+)\.jsonl$/;
const SENDING = /^([a-z_]+)\.\d+\.\d+\.sending$/;
const BATCH = /^([a-z_]+)\.\d+\.\d+\.([A-Za-z0-9-]{1,64})\.batch$/;

export class Spool {
  private turn = 0;
  onUnreadable: (table: string, n: number) => void = () => {};

  constructor(
    private dir: string,
    private batch = 20_000,
    private mostBytes = 20 * 1024 ** 3,
  ) {}

  async add(table: string, rows: unknown[], token?: string): Promise<void> {
    if (!rows.length) return;
    mkdirSync(this.dir, { recursive: true });
    if ((await this.bytes()) >= this.mostBytes)
      throw new Error(`the disk limit is reached: ${rows.length} rows for ${table} were not kept`);
    const text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    if (!token) {
      const path = join(this.dir, `${table}.jsonl`);
      return appendFile(path, ((await endsCut(path)) ? '\n' : '') + text);
    }
    const name = `${table}.${Date.now()}.${++this.turn}.${token}.batch`;
    await writeFile(join(this.dir, `${name}.part`), text);
    await rename(join(this.dir, `${name}.part`), join(this.dir, name));
  }

  private async names(): Promise<string[]> {
    return readdir(this.dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') tell('[spool] reading the waiting rows', this.dir, e);
      return [] as string[];
    });
  }

  async bytes(): Promise<number> {
    let total = 0;
    for (const name of await this.names())
      total += await stat(join(this.dir, name)).then(
        (s) => s.size,
        () => 0,
      );
    return total;
  }

  async waiting(): Promise<boolean> {
    return (await this.names()).some((n) => LIVE.test(n) || SENDING.test(n) || BATCH.test(n));
  }

  async send(deliver: (table: string, rows: unknown[], token?: string) => Promise<void>): Promise<void> {
    for (const name of await this.names()) {
      const table = LIVE.exec(name)?.[1];
      if (table) await rename(join(this.dir, name), join(this.dir, `${table}.${Date.now()}.${++this.turn}.sending`));
    }
    const files = (await this.names())
      .filter((n) => SENDING.test(n) || BATCH.test(n))
      .sort((a, b) => order(a) - order(b));
    for (const name of files) {
      const batch = BATCH.exec(name);
      if (batch) await this.sendBatch(name, batch[1]!, batch[2]!, deliver);
      else await this.sendFile(name, SENDING.exec(name)![1]!, deliver);
    }
  }

  private async sendBatch(
    name: string,
    table: string,
    token: string,
    deliver: (table: string, rows: unknown[], token?: string) => Promise<void>,
  ): Promise<void> {
    const path = join(this.dir, name);
    const rows: unknown[] = [];
    let bad = 0;
    for (const text of (await readFile(path, 'utf8')).split('\n')) {
      if (!text) continue;
      try {
        rows.push(JSON.parse(text));
      } catch {
        bad++;
      }
    }
    if (rows.length) await deliver(table, rows, token);
    if (bad) {
      console.error(`[spool] skipped ${bad} unreadable lines in ${name}`);
      this.onUnreadable(table, bad);
    }
    await rm(path, { force: true });
  }

  private async sendFile(
    name: string,
    table: string,
    deliver: (table: string, rows: unknown[]) => Promise<void>,
  ): Promise<void> {
    const path = join(this.dir, name);
    const mark = `${path}.done`;
    const already =
      Number(
        await readFile(mark, 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') tell('[spool] reading how far a file was sent', name, e);
          return '0';
        }),
      ) || 0;
    let line = 0;
    let rows: unknown[] = [];
    let bad = 0;
    const flush = async () => {
      if (!rows.length && !bad) return;
      if (rows.length) await deliver(table, rows);
      rows = [];
      await writeFile(mark, String(line));
      if (bad) {
        console.error(`[spool] skipped ${bad} unreadable lines in ${name}`);
        this.onUnreadable(table, bad);
        bad = 0;
      }
    };
    const input = createReadStream(path);
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const text of lines) {
        line++;
        if (line <= already || !text) continue;
        try {
          rows.push(JSON.parse(text));
        } catch {
          bad++;
        }
        if (rows.length >= this.batch) await flush();
      }
      await flush();
    } finally {
      lines.close();
      input.destroy();
    }
    await rm(path, { force: true });
    await rm(mark, { force: true });
  }
}

async function endsCut(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!file) return false;
  try {
    const { size } = await file.stat();
    if (!size) return false;
    const last = Buffer.alloc(1);
    await file.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    await file.close();
  }
}

const order = (name: string): number => {
  const [, at, turn] = name.split('.');
  return Number(at) * 1000 + Number(turn);
};
