import { Csv } from './csv';
import { isDay, oldTool, type OldDay, type OldTool } from './days';
import { textOf, unpack, type Inside } from './unpack';

export interface OldRead {
  tool: OldTool;
  days: OldDay[];
}

/**
 * A file we won't read, with a reason a person can act on. `tool` when we know whose it is, so its steps can
 * show.
 */
export class OldFileError extends Error {
  constructor(
    message: string,
    public tool?: OldTool,
  ) {
    super(message);
  }
}

const MOST_BYTES = 2_000_000_000;
const DAY = 86_400_000;

const NOT_OURS = "This isn't an export we know. Bring one from Plausible, Umami, Fathom or Matomo.";
const SAY = {
  umamiPicture: 'This Umami file has totals and no days. In Umami, open Settings, Data, Export.',
  plausibleFilter:
    'This Plausible export is filtered, so it holds only some of your visitors. Take the filter off and export again.',
  plausiblePart: "This is one part of Plausible's export. Bring the whole ZIP.",
  fathomSplit:
    'This Fathom export is split up, and a person would be counted once in every part. Export again and tick no dimension.',
  fathomDaily: 'Export again from Fathom, and pick Daily.',
  fathomVisitors: 'Export again from Fathom, and tick Site Visitors and Pageviews.',
  fathomPicture: 'This Fathom file has totals and no days. In Fathom, open Settings, your site, Exports, New export.',
  matomoDays: 'This Matomo export has no days. Pick Date range at the top, with all your dates, then export again.',
  matomoColumns: 'This Matomo export has one number. Export from Visits Over Time, in Visitors, Overview.',
  coarse: 'has one line a week or a month. Export it again by day.',
};

const low = (cells: string[]) => cells.map((c) => c.trim().toLowerCase());

/**
 * A count as these tools write it: 1234, "1,234" or "1 234". Anything else stops the read: a guess would be a
 * wrong number.
 */
function count(s: string | undefined, tool: OldTool, line: number): number {
  const plain = (s ?? '').replace(/[\s\u00a0\u202f,]/g, '');
  if (!/^\d{1,12}$/.test(plain))
    throw new OldFileError(`Line ${line} has "${(s ?? '').slice(0, 24)}" where a number should be.`, tool);
  return Number(plain);
}

const daysOf = (m: Map<string, OldDay>): OldDay[] => [...m.values()].sort((a, b) => (a.date < b.date ? -1 : 1));

/** One line a week, or a month, under dates that look like days. */
export function coarse(dates: string[]): boolean {
  const all = [...new Set(dates)].sort();
  if (all.length < 2) return false;
  const months = all.every((d) => d.endsWith('-01'));
  const weeks =
    all.length > 2 && all.every((d, i) => !i || (Date.parse(d) - Date.parse(all[i - 1]!)) % (7 * DAY) === 0);
  return months || weeks;
}

/** What one table of a file is, by its heading alone. */
type Reader = { tool: OldTool; row: (cells: string[], line: number) => void; done: () => OldDay[] };

/** Files with one line a day: the columns to take, and how a day that comes twice is joined. */
function daily(
  tool: OldTool,
  cols: { date: number; people: number; visits: number; views: number },
  how: { hours?: boolean; check?: boolean } = {},
): Reader {
  const days = new Map<string, OldDay>();
  return {
    tool,
    row(cells, line) {
      const said = (cells[cols.date] ?? '').trim();
      const date = how.hours ? said.slice(0, 10) : said;
      if (!isDay(date)) {
        if (/^\d{4}-\d{2}(-\d{2},.*)?$/.test(said) || /^\d{4}$/.test(said))
          throw new OldFileError(`This ${oldTool(tool)!.name} export ${SAY.coarse}`, tool);
        // Plausible's export of a single day has a line an hour.
        if (/^\d{4}-\d{2}-\d{2}[ T]\d/.test(said))
          throw new OldFileError(
            `This ${oldTool(tool)!.name} export has one line an hour. Export it again by day.`,
            tool,
          );
        throw new OldFileError(`Line ${line} has "${said.slice(0, 24)}" where a day should be.`, tool);
      }
      const [people, visits, views] = [
        count(cells[cols.people], tool, line),
        count(cells[cols.visits], tool, line),
        count(cells[cols.views], tool, line),
      ];
      const had = how.hours ? days.get(date) : undefined;
      days.set(
        date,
        had
          ? { date, people: had.people + people, visits: had.visits + visits, views: had.views + views }
          : { date, people, visits, views },
      );
    },
    done() {
      const out = daysOf(days);
      if (how.check && coarse(out.map((d) => d.date)))
        throw new OldFileError(`This ${oldTool(tool)!.name} export ${SAY.coarse}`, tool);
      return out;
    },
  };
}

/** Text as a number of 53 bits, so that ten million visits fit in memory (cyrb53, public domain). */
export function hash53(s: string, seed = 0): number {
  let a = 0xdeadbeef ^ seed;
  let b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** Which ones were here before: a Set of numbers takes five times the room. */
export class Seen {
  private slots = new Float64Array(1 << 14);
  size = 0;
  /** true the first time */
  add(key: number): boolean {
    const k = key + 1;
    if (this.size * 2 >= this.slots.length) this.grow();
    let i = k % this.slots.length;
    while (this.slots[i] !== 0) {
      if (this.slots[i] === k) return false;
      i = (i + 1) % this.slots.length;
    }
    this.slots[i] = k;
    this.size++;
    return true;
  }
  private grow(): void {
    const old = this.slots;
    this.slots = new Float64Array(old.length * 2);
    for (const k of old) {
      if (!k) continue;
      let i = k % this.slots.length;
      while (this.slots[i] !== 0) i = (i + 1) % this.slots.length;
      this.slots[i] = k;
    }
  }
}

/**
 * The site's own day of a moment Umami wrote down in UTC. Worked out once for each quarter of an hour, not
 * each line.
 */
export function dayIn(tz: string): (said: string) => string | null {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const known = new Map<string, string>();
  return (said) => {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$/i.exec(
      said,
    );
    if (!m) return null;
    const zone = !m[4] || /^(z|utc)$/i.test(m[4]) ? '' : m[4];
    const k = `${m[1]}${m[2]}${Math.floor(Number(m[3]) / 15)}${zone}`;
    let d = known.get(k);
    if (d === undefined) {
      const off = zone
        ? (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3).replace(':', '') || 0))
        : 0;
      const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) - off * 60_000;
      if (!Number.isFinite(t)) return null;
      d = day.format(t);
      known.set(k, d);
    }
    return d;
  };
}

/**
 * Umami's file has a line for each page view and event. Counted as Umami counts: a page view is every line
 * but an event (2) and a speed reading (5); a visitor is a session, a visit a visit, each with a page view.
 */
function umami(at: (name: string) => number, tz: string): Reader {
  const [event, session, visit, made, type, web] = [
    'event_id',
    'session_id',
    'visit_id',
    'created_at',
    'event_type',
    'website_id',
  ].map(at) as [number, number, number, number, number, number];
  const days = new Map<string, OldDay>();
  const [events, people, visits] = [new Seen(), new Seen(), new Seen()];
  const dayOf = dayIn(tz);
  const wide = Math.max(event, session, visit, made, type, web);
  let site: string | undefined;
  return {
    tool: 'umami',
    row(cells, line) {
      if (cells.length <= wide) throw new OldFileError(`Line ${line} of this Umami file is cut short.`, 'umami');
      const kind = type < 0 ? '1' : (cells[type] ?? '').trim();
      if (kind === '2' || kind === '5') return;
      // The same event can stand in the file twice.
      if (event >= 0 && !events.add(hash53(cells[event]!))) return;
      if (web >= 0) {
        site ??= cells[web];
        if (cells[web] !== site)
          throw new OldFileError('This file holds more than one website. Export this one alone.', 'umami');
      }
      const date = dayOf((cells[made] ?? '').trim());
      const who = cells[session];
      if (!date || !who) throw new OldFileError(`Line ${line} of this Umami file can't be read.`, 'umami');
      let d = days.get(date);
      if (!d) days.set(date, (d = { date, people: 0, visits: 0, views: 0 }));
      d.views++;
      const newcomer = people.add(hash53(`${date}|${who}`));
      if (newcomer) d.people++;
      // A visit over midnight is one visit, on the day it is met first.
      if (visit >= 0 ? visits.add(hash53(cells[visit]!, 7)) : newcomer) d.visits++;
    },
    done: () => daysOf(days),
  };
}

/** What a Fathom export can be split by (its "dimensions"). */
const FATHOM_SPLITS = [
  'hostname',
  'pathname',
  'page',
  'browser',
  'country',
  'country_code',
  'region',
  'state',
  'city',
  'device_type',
  'operating_system',
  'referrer_hostname',
  'referrer_pathname',
  'referrer',
  'ai_source',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'entry_page',
  'exit_page',
  'event_name',
];
const PLAUSIBLE_PARTS = [
  'source',
  'page',
  'entry_page',
  'exit_page',
  'country',
  'device',
  'browser',
  'operating_system',
  'name',
  'property',
];

/**
 * Whose table this is, by its heading, or null when it isn't one we read. Throws when it is one, of a kind
 * that can't be right.
 */
export function readerFor(heading: string[], tz: string): Reader | null {
  const h = low(heading);
  const at = (name: string) => h.indexOf(name);
  const has = (...names: string[]) => names.every((n) => h.includes(n));

  if (has('session_id', 'created_at')) return umami(at, tz);

  // Matomo: named for people, or by its own names; "Date" first when there is more than one period.
  const matomo = has('unique visitors', 'visits')
    ? (['date', 'unique visitors', 'visits', 'actions'] as const)
    : has('nb_visits')
      ? (['date', 'nb_uniq_visitors', 'nb_visits', 'nb_actions'] as const)
      : null;
  if (matomo) {
    const [date, people, visits, views] = matomo;
    if (!has(date)) throw new OldFileError(SAY.matomoDays, 'matomo');
    // Weeks have unique visitors too; months only visits. Both show in the date itself, so that is asked
    // first.
    const cols = {
      date: at(date),
      people: has(people) ? at(people) : at(visits),
      visits: at(visits),
      views: at(views),
    };
    if (cols.views < 0) throw new OldFileError(SAY.matomoColumns, 'matomo');
    return daily('matomo', cols, { check: true });
  }
  // Months in Matomo have no unique visitors, so the heading above doesn't fit them.
  if (has('date', 'visits', 'actions')) throw new OldFileError(`This Matomo export ${SAY.coarse}`, 'matomo');
  if (h.length === 2 && has('date', 'value')) throw new OldFileError(SAY.matomoColumns, 'matomo');

  if (has('date', 'visitors', 'pageviews', 'visits', 'visit_duration')) {
    if (PLAUSIBLE_PARTS.some((p) => h.includes(p))) throw new OldFileError(SAY.plausiblePart, 'plausible');
    return daily(
      'plausible',
      { date: at('date'), people: at('visitors'), visits: at('visits'), views: at('pageviews') },
      { check: true },
    );
  }
  if (has('date', 'visitors') && (has('events') || has('scroll_depth') || has('group_conversion_rate')))
    throw new OldFileError(SAY.plausibleFilter, 'plausible');
  if (
    has('date', 'visitors', 'visit_duration') ||
    (has('date', 'visitors') && PLAUSIBLE_PARTS.some((p) => h.includes(p)))
  )
    throw new OldFileError(SAY.plausiblePart, 'plausible');

  if (has('timestamp', 'pageviews', 'visits'))
    return daily(
      'fathom',
      { date: at('timestamp'), people: at('visits'), visits: at('visits'), views: at('pageviews') },
      { hours: true },
    );
  if (has('timestamp') && (has('views', 'uniques') || has('completions')))
    throw new OldFileError("This is one part of Fathom's export. Bring the whole ZIP, or its Site.csv.", 'fathom');
  if ((has('date') || has('datetime')) && (has('pageviews') || has('completions') || has('visits') || has('uniques'))) {
    if (FATHOM_SPLITS.some((s) => h.includes(s))) throw new OldFileError(SAY.fathomSplit, 'fathom');
    if (has('datetime')) throw new OldFileError(SAY.fathomDaily, 'fathom');
    // Without a split, "visitors", "visits" and "uniques" are the same number: the site's visitors that day.
    const who = ['visitors', 'visits', 'uniques'].map(at).find((i) => i >= 0);
    if (who === undefined || !has('pageviews')) throw new OldFileError(SAY.fathomVisitors, 'fathom');
    return daily('fathom', { date: at('date'), people: who, visits: who, views: at('pageviews') }, { check: true });
  }
  return null;
}

/** The files of a ZIP worth opening, or why none is. */
function pick(all: Inside[]): Inside[] {
  const named = (re: RegExp) => all.filter((f) => re.test(f.name));
  const has = (...names: string[]) => names.every((n) => all.some((f) => f.name.toLowerCase() === n));
  for (const re of [/^imported_visitors.*\.csv$/i, /^visitors\.csv$/i, /^website_event.*\.csv$/i, /^site\.csv$/i]) {
    const found = named(re);
    if (found.length) return found;
  }
  if (has('summary.csv')) throw new OldFileError(SAY.fathomPicture, 'fathom');
  if (has('os.csv', 'devices.csv', 'referrers.csv')) throw new OldFileError(SAY.umamiPicture, 'umami');
  // One export zipped by hand, or named by its owner: the headings decide.
  return named(/\.(csv|tsv|txt)$/i);
}

export interface OldFile {
  name: string;
  data: Blob;
}

/** `tz`: the site's own time zone, for files with moments in them. `onRead`: how much of it is read, 0 to 1. */
export async function readOldFiles(files: OldFile[], tz: string, onRead?: (share: number) => void): Promise<OldRead> {
  const total = files.reduce((n, f) => n + f.data.size, 0);
  if (!total) throw new OldFileError('This file is empty.');
  if (total > MOST_BYTES) throw new OldFileError('This is over 2 GB. Export a part of your dates at a time.');
  const parts: Inside[] = [];
  for (const f of files) {
    const all = await unpack(f.data, f.name).catch((e: Error) => {
      throw new OldFileError(e.message);
    });
    parts.push(...(all.length > 1 ? pick(all) : all));
  }
  const readers = new Map<string, Reader>();
  let why: OldFileError | null = null;
  let read = 0;
  let paused = Date.now();
  for (const p of parts) {
    let reader: Reader | null | undefined;
    let line = 0;
    const csv = new Csv((cells) => {
      line++;
      if (line === 1) {
        // Files of one tool that are one count (Umami in two halves) go on in the same reader.
        const made = readerFor(cells, tz);
        const same = made && `${made.tool}|${low(cells).join()}`;
        if (made && same && !readers.has(same)) readers.set(same, made);
        reader = same ? readers.get(same)! : null;
      } else reader?.row(cells, line);
    });
    try {
      for await (const text of textOf(p.bytes())) {
        csv.push(text);
        if (reader === null) break;
        read += text.length;
        // The screen gets a turn, so the page never freezes under a large file.
        if (Date.now() - paused > 40) {
          onRead?.(Math.min(0.99, read / total));
          await new Promise((go) => setTimeout(go));
          paused = Date.now();
        }
      }
      if (reader !== null) csv.end();
    } catch (e) {
      // In a folder of files, one that isn't for us stops nothing if another one is.
      if (!(e instanceof OldFileError)) throw new OldFileError((e as Error).message || NOT_OURS);
      if (parts.length === 1 || reader) throw e;
      why ??= e;
    }
  }
  const made = [...readers.values()];
  if (!made.length) throw why ?? new OldFileError(NOT_OURS);
  const tool = made[0]!.tool;
  if (made.some((r) => r.tool !== tool))
    throw new OldFileError('These files are from two tools. Bring them one tool at a time.');
  const days = new Map<string, OldDay>();
  for (const r of made) for (const d of r.done()) days.set(d.date, d);
  const out = daysOf(days);
  if (!out.length) throw new OldFileError(`There are no days in this ${oldTool(tool)!.name} file.`, tool);
  onRead?.(1);
  return { tool, days: out };
}
