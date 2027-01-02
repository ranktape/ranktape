export const REFUSALS = [
  'too_big',
  'bad_json',
  'busy',
  'invalid',
  'unknown_site',
  'host',
  'excluded',
  'bot',
  'posing',
  'spam',
  'private',
  'stale',
  'unwatched',
  'wrong_site',
  'origin',
  'error',
] as const;
export type Refusal = (typeof REFUSALS)[number];
/** What the door did with a hit that didn't become a row. */
export type Outcome = Refusal | 'repeat' | 'ping';

/** In plain words, for the receipt (receipt.ts). */
export const REFUSAL_WORDS: Record<Refusal, string> = {
  too_big: 'too big to be a hit',
  bad_json: 'not readable',
  busy: 'too many at once',
  invalid: 'not a hit',
  unknown_site: 'for a site that does not exist',
  host: "from a page that isn't the site's",
  excluded: 'left out by the owner',
  bot: 'a bot',
  posing: 'a robot posing as a person',
  spam: 'a robot sent by a spam link',
  private: 'a private page',
  stale: 'for a visit that had ended',
  unwatched: 'a part the owner does not watch',
  wrong_site: 'for another site',
  origin: "sent by another site's page",
  error: 'our error',
};

export const HOUR = 3_600_000;
export const hourOf = (t: number): number => Math.floor(t / HOUR) * HOUR;

interface Book {
  site: string;
  hour: number;
  received: number;
  refused: Partial<Record<Refusal, number>>;
  repeat: number;
  pings: number;
  taken: number;
  added: number;
  carried: number;
  saved: number;
  lost: number;
  /** rows this server wrote to the disk, and how many of them came back from it */
  written: number;
  delivered: number;
  /** rows the disk said it kept, gone when the disk was found empty */
  gone: number;
}

/** One saved line of the ledger (ClickHouse table `ingest_ledger`, summed per site, hour and kind). */
export interface LedgerRow {
  site_id: string;
  hour: string;
  kind: string;
  n: number;
}

export interface Totals {
  received: number;
  refused: number;
  byReason: Partial<Record<Refusal, number>>;
  repeat: number;
  pings: number;
  taken: number;
  added: number;
  carried: number;
  saved: number;
  waiting: number;
  lost: number;
  unbalanced: number;
}

export interface Balance extends Totals {
  /** the site-hours that don't add up, worst first (at most 20) */
  off: Array<{ site: string; hour: number; unbalanced: number }>;
}

const empty = (): Totals => ({
  received: 0,
  refused: 0,
  byReason: {},
  repeat: 0,
  pings: 0,
  taken: 0,
  added: 0,
  carried: 0,
  saved: 0,
  waiting: 0,
  lost: 0,
  unbalanced: 0,
});

const chHour = (hour: number) => new Date(hour).toISOString().slice(0, 19).replace('T', ' ');

export class Ledger {
  private books = new Map<string, Book>();
  /** what changed since the last save, per book key and kind */
  private todo = new Map<string, Map<string, number>>();
  /** the hour each row in our hands arrived */
  private stamps = new WeakMap<object, number>();
  /** books that were fully accounted for and folded away */
  private closed: Totals = empty();

  private book(site: string, hour: number): Book {
    const key = site + '\u0001' + hour;
    let b = this.books.get(key);
    if (!b) {
      b = {
        site,
        hour,
        received: 0,
        refused: {},
        repeat: 0,
        pings: 0,
        taken: 0,
        added: 0,
        carried: 0,
        saved: 0,
        lost: 0,
        written: 0,
        delivered: 0,
        gone: 0,
      };
      this.books.set(key, b);
    }
    return b;
  }

  private note(b: Book, kind: string, n = 1): void {
    const key = b.site + '\u0001' + b.hour;
    let t = this.todo.get(key);
    if (!t) this.todo.set(key, (t = new Map()));
    t.set(kind, (t.get(kind) ?? 0) + n);
  }

  /** A hit that didn't become a row: refused, a repeat, or a ping. */
  hit(site: string, outcome: Outcome, now: number): void {
    const b = this.book(site, hourOf(now));
    b.received++;
    this.note(b, 'received');
    if (outcome === 'repeat' || outcome === 'ping') {
      b[outcome === 'repeat' ? 'repeat' : 'pings']++;
      this.note(b, outcome === 'repeat' ? 'repeat' : 'pings');
    } else {
      b.refused[outcome] = (b.refused[outcome] ?? 0) + 1;
      this.note(b, 'refused:' + outcome);
    }
  }

  /** A hit the door took: its row goes to the save queue next, in the same moment. */
  taken(site: string, row: object, now: number): void {
    const hour = hourOf(now);
    const b = this.book(site, hour);
    b.received++;
    b.taken++;
    this.note(b, 'received');
    this.note(b, 'taken');
    this.stamps.set(row, hour);
  }

  /**
   * A row entering the save queue. One the door didn't take is the server's own (a sale from a payment
   * company).
   */
  rowIn(row: { site_id: string }, now: number): void {
    if (this.stamps.has(row)) return;
    const hour = hourOf(now);
    this.stamps.set(row, hour);
    const b = this.book(row.site_id, hour);
    b.added++;
    this.note(b, 'added');
  }

  /** The hour a row in our hands arrived (rows from elsewhere count from now). */
  hourOfRow(row: { site_id: string }, now = Date.now()): number {
    let h = this.stamps.get(row);
    if (h === undefined) {
      this.rowIn(row, now);
      h = this.stamps.get(row)!;
    }
    return h;
  }

  private each(rows: Iterable<{ site_id: string }>, kind: 'saved' | 'lost' | 'written'): void {
    for (const r of rows) {
      const b = this.book(r.site_id, this.hourOfRow(r));
      b[kind]++;
      if (kind !== 'written') this.note(b, kind);
    }
  }

  saved(rows: Iterable<{ site_id: string }>): void {
    this.each(rows, 'saved');
  }

  lost(rows: Iterable<{ site_id: string }>): void {
    this.each(rows, 'lost');
  }

  /** The disk has these rows now. */
  written(rows: Iterable<{ site_id: string }>): void {
    this.each(rows, 'written');
  }

  /**
   * Rows sent from the disk to ClickHouse, each with the hour it first arrived (undefined: written by an
   * older version). Rows this server wrote leave the disk's count; rows from before it started come in as
   * `carried`.
   */
  fromDisk(rows: Array<{ site_id: string }>, hours: Array<number | undefined>, now: number): void {
    rows.forEach((r, i) => {
      const h = hours[i];
      const b = this.book(r.site_id, h ?? hourOf(now));
      if (h !== undefined && b.written - b.delivered - b.gone > 0) b.delivered++;
      else b.carried++;
      b.saved++;
      this.note(b, 'saved');
    });
  }

  /**
   * Lines on the disk that couldn't be read (the machine died while writing them): lost, and they were never
   * ours.
   */
  unreadable(n: number, now: number): void {
    if (n <= 0) return;
    const b = this.book('', hourOf(now));
    b.carried += n;
    b.lost += n;
    this.note(b, 'lost', n);
  }

  /** The disk holds nothing: rows it said it kept are not there. Each becomes unbalanced. */
  diskEmpty(): number {
    let gone = 0;
    for (const b of this.books.values()) {
      const left = b.written - b.delivered - b.gone;
      if (left > 0) {
        b.gone += left;
        gone += left;
      }
    }
    return gone;
  }

  /** How many rows each book has in memory now, from the rows really held. */
  private inMemory(held: Iterable<{ site_id: string }>): Map<string, number> {
    const mem = new Map<string, number>();
    for (const r of held) {
      const h = this.stamps.get(r);
      // A row in our hands that never entered the queue can't be: count it where it would be, so it shows.
      const key = r.site_id + '\u0001' + (h ?? -1);
      mem.set(key, (mem.get(key) ?? 0) + 1);
    }
    return mem;
  }

  private add(t: Totals, b: Book, waiting: number): number {
    const refused = Object.values(b.refused).reduce((s, n) => s + (n ?? 0), 0);
    t.received += b.received;
    t.refused += refused;
    for (const [k, n] of Object.entries(b.refused) as Array<[Refusal, number]>)
      t.byReason[k] = (t.byReason[k] ?? 0) + n;
    t.repeat += b.repeat;
    t.pings += b.pings;
    t.taken += b.taken;
    t.added += b.added;
    t.carried += b.carried;
    t.saved += b.saved;
    t.lost += b.lost;
    t.waiting += waiting;
    const unbalanced = b.taken + b.added + b.carried - b.saved - b.lost - waiting;
    t.unbalanced += unbalanced;
    return unbalanced;
  }

  /**
   * Everything since this server started, with `held` the rows really in memory (in the queue or on their
   * way).
   */
  balance(held: Iterable<{ site_id: string }>): Balance {
    const mem = this.inMemory(held);
    const t: Totals = { ...this.closed, byReason: { ...this.closed.byReason } };
    const off: Balance['off'] = [];
    for (const [key, b] of this.books) {
      const waiting = (mem.get(key) ?? 0) + b.written - b.delivered - b.gone;
      mem.delete(key);
      const u = this.add(t, b, waiting);
      if (u !== 0) off.push({ site: b.site, hour: b.hour, unbalanced: u });
    }
    // Rows held with no book: never counted in, so they show as below zero.
    for (const [key, n] of mem) {
      t.waiting += n;
      t.unbalanced -= n;
      off.push({ site: key.split('\u0001')[0]!, hour: -1, unbalanced: -n });
    }
    off.sort((a, b) => Math.abs(b.unbalanced) - Math.abs(a.unbalanced));
    return { ...t, off: off.slice(0, 20) };
  }

  /** Folds away books from before the last hour whose rows are all saved or lost. Called once an hour. */
  prune(held: Iterable<{ site_id: string }>, now: number): void {
    const mem = this.inMemory(held);
    const before = hourOf(now) - HOUR;
    for (const [key, b] of this.books) {
      if (b.hour >= before || mem.has(key) || b.written - b.delivered - b.gone > 0 || this.todo.has(key)) continue;
      // One that doesn't add up stays, so it can be found: which site, and which hour.
      if (b.taken + b.added + b.carried - b.saved - b.lost !== 0) continue;
      this.add(this.closed, b, 0);
      this.books.delete(key);
    }
  }

  /** What changed since the last save, as rows to save (their save queue retries them; nothing is kept here). */
  drain(): LedgerRow[] {
    const rows: LedgerRow[] = [];
    for (const [key, kinds] of this.todo) {
      const [site, hour] = key.split('\u0001');
      for (const [kind, n] of kinds) if (n) rows.push({ site_id: site!, hour: chHour(Number(hour)), kind, n });
    }
    this.todo.clear();
    return rows;
  }

  /**
   * What this server wrote down for one site since its last save, by kind, for the hours in [from, to): a
   * reader of the saved rows adds it, so a receipt for today is whole to the second. Only the last two days
   * are looked at, one lookup an hour: the door writes in the current hour, and a save moves everything older
   * out each hour.
   */
  unsaved(site: string, from: number, to: number, now = Date.now()): Record<string, number> {
    const out: Record<string, number> = {};
    for (let h = Math.max(hourOf(from), hourOf(now) - 48 * HOUR); h < to && h <= now; h += HOUR) {
      const kinds = this.todo.get(site + '\u0001' + h);
      if (kinds) for (const [kind, n] of kinds) out[kind] = (out[kind] ?? 0) + n;
    }
    return out;
  }

  /** Tests: everything forgotten. */
  reset(): void {
    this.books.clear();
    this.todo.clear();
    this.closed = empty();
  }
}

/** Visits' rows (the events table) on this server. */
export const ledger = new Ledger();
