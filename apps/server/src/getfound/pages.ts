import { createHash } from 'node:crypto';
import { pageHides, pool, type Fetcher } from '@ranktape/engine';
import { factsOf, type PageFacts } from './gate';
import { cleanPath, keyOf } from './paths';

export type By = 'home' | 'people' | 'links' | 'google' | 'list';
export type PageAnswer = 'new' | 'ok' | 'broken' | 'moved' | 'hidden' | 'double';

export interface MapPage {
  path: string;
  by: By[];
  people: number;
  since: number;
  is: PageAnswer;
  at: number;
  why?: string;
  print?: string;
  changed?: number;
  restless?: number;
  google?: { stage: Stage; said: string; asked: number; read: number | null; canonical?: string };
}

export type Stage = 'unknown' | 'known' | 'read' | 'kept' | 'stopped';

export const PEOPLE_NEEDED = 3;
export const MOST_PAGES = 20_000;
const DAY = 86_400_000;
const LOOK_AGAIN = 7 * DAY;
const OPEN_A_ROUND = 120;

export function looksPrivate(path: string): boolean {
  let text = path;
  try {
    text = decodeURIComponent(path);
  } catch {
    return true;
  }
  if (text.includes('@')) return true;
  return text.split('/').some((part) => {
    if (/^\d{5,}$/.test(part)) return true;
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(part)) return true;
    return part
      .split(/[-_.~]/)
      .some(
        (run) =>
          (run.length >= 14 && /\d/.test(run) && /[a-z]/i.test(run)) ||
          (run.length >= 20 && !/^[a-z]+$/.test(run)) ||
          run.length >= 32,
      );
  });
}

export function printOf(html: string): string {
  const words = html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(words).digest('base64url').slice(0, 12);
}

export function linksIn(html: string, pageUrl: string): string[] {
  const here = new URL(pageUrl);
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/&amp;/g, '&').trim();
    if (!raw || !URL.canParse(raw, here)) continue;
    const u = new URL(raw, here);
    if (u.host !== here.host || !/^https?:$/.test(u.protocol)) continue;
    const path = cleanPath(u.pathname);
    if (path) out.add(path);
    if (out.size >= 2000) break;
  }
  return [...out];
}

export interface Opened {
  is: Exclude<PageAnswer, 'new'>;
  why?: string;
  print?: string;
  facts?: PageFacts;
  links: string[];
  trouble: boolean;
}

export async function open(url: string, fetcher: Fetcher): Promise<Opened> {
  const res = await fetcher(url, { timeoutMs: 10_000, maxBytes: 1_500_000 });
  const none = { links: [] as string[], trouble: false };
  if (res.status === 0) return { ...none, is: 'broken', why: 'No answer', trouble: true };
  if (res.status === 429 || res.status >= 500)
    return { ...none, is: 'broken', why: `Answers ${res.status}`, trouble: true };
  if (res.status >= 400) return { ...none, is: 'broken', why: `Answers ${res.status}` };
  const [asked, got] = [new URL(url), new URL(res.url)];
  const links = linksIn(res.text, res.url);
  if (
    keyOf(asked.pathname) !== keyOf(got.pathname) ||
    asked.host.replace(/^www\./, '') !== got.host.replace(/^www\./, '')
  )
    return { ...none, links, is: 'moved', why: `Moved to ${got.pathname}` };
  const type = res.headers.get('content-type') ?? '';
  if (type && !/html/i.test(type)) return { ...none, is: 'hidden', why: 'Not a page' };
  if (pageHides(res.text, res.headers)) return { ...none, links, is: 'hidden', why: 'Says "don\'t list me"' };
  const c = /<link\b[^>]*\brel=["']?canonical["']?[^>]*>/i.exec(res.text)?.[0];
  const href = c && /\bhref=["']([^"']+)["']/i.exec(c)?.[1];
  if (href && URL.canParse(href, res.url)) {
    const to = new URL(href, res.url);
    if (keyOf(to.pathname) !== keyOf(got.pathname))
      return { ...none, links, is: 'double', why: `Points to ${to.pathname}` };
  }
  return { is: 'ok', print: printOf(res.text), facts: factsOf(got.pathname, res.text, links), links, trouble: false };
}

export interface Told {
  people: Array<{ path: string; people: number }>;
  google: string[];
  list: string[];
  fresh: string[];
}

export interface RoundDeps {
  fetcher: Fetcher;
  now: number;
  isTheirApp: (path: string) => boolean;
  most?: number;
  deadlineMs?: number;
}

export interface Round {
  pages: MapPage[];
  opened: number;
  down: boolean;
  facts: PageFacts[];
}

export async function lookAround(origin: string, before: MapPage[], told: Told, d: RoundDeps): Promise<Round> {
  const { now } = d;
  const pages = new Map(before.map((p) => [keyOf(p.path), { ...p, by: [...p.by] }]));
  const heard = new Set<string>();
  const add = (raw: string, by: By, people = 0) => {
    const path = cleanPath(raw);
    if (!path || d.isTheirApp(path)) return;
    const key = keyOf(path);
    const had = pages.get(key);
    if (had) {
      if (!had.by.includes(by)) had.by.push(by);
      if (by === 'people') had.people = people;
    } else if (pages.size < MOST_PAGES) pages.set(key, { path, by: [by], people, since: now, is: 'new', at: 0 });
    heard.add(key);
  };
  add('/', 'home');
  for (const p of told.list) add(p, 'list');
  for (const p of told.google) add(p, 'google');
  for (const p of told.people) if (p.people >= PEOPLE_NEEDED && !looksPrivate(p.path)) add(p.path, 'people', p.people);

  const base = new URL(origin).origin;
  const stop = Date.now() + (d.deadlineMs ?? 25_000);
  const most = d.most ?? OPEN_A_ROUND;
  const home = pages.get('/')!;
  const first = await open(`${base}/`, d.fetcher);
  if (first.trouble) return { pages: before, opened: 1, down: true, facts: [] };

  const got: Array<[MapPage, Opened]> = [[home, first]];
  const seen = new Set(['/']);
  const above = new Set(
    told.fresh
      .filter((p) => !pages.has(keyOf(p)))
      .slice(0, 20)
      .flatMap((p) =>
        p
          .split('/')
          .slice(1, -1)
          .map((_, i, all) => `/${all.slice(0, i + 1).join('/')}`),
      ),
  );
  const follow = (o: Opened) => o.links.forEach((l) => add(l, 'links'));
  follow(first);
  const next = () =>
    [...pages.entries()]
      .filter(([k, p]) => !seen.has(k) && (p.at === 0 || now - p.at >= LOOK_AGAIN || above.has(k)))
      .sort(
        ([, a], [, b]) =>
          Number(a.at > 0) - Number(b.at > 0) || b.people - a.people || a.at - b.at || a.path.localeCompare(b.path),
      )
      .slice(0, Math.min(24, most - got.length));
  for (let turn = next(); turn.length && Date.now() < stop; turn = next()) {
    for (const [k] of turn) seen.add(k);
    await pool(turn, 4, async ([, p]) => {
      if (Date.now() > stop) return;
      const o = await open(base + p.path, d.fetcher);
      got.push([p, o]);
      follow(o);
    });
  }

  const worked = got.filter(([p]) => p.is === 'ok');
  if (worked.length >= 4 && worked.filter(([, o]) => o.trouble).length > worked.length / 2)
    return { pages: before, opened: got.length, down: true, facts: [] };

  for (const [p, o] of got) {
    if (o.trouble && p.is === 'ok' && now - p.at < 2 * LOOK_AGAIN) continue;
    const other = Boolean(p.print && o.print && p.print !== o.print);
    p.restless = o.print && p.print ? (other ? (p.restless ?? 0) + 1 : 0) : p.restless;
    if (other) p.changed = now;
    if (o.print) p.print = o.print;
    p.is = o.is;
    p.why = o.why;
    p.at = now;
  }
  const kept = [...pages.entries()]
    .filter(([k, p]) => heard.has(k) || p.is === 'ok' || p.google?.stage === 'kept')
    .map(([, p]) => p);
  return {
    pages: kept,
    opened: got.length,
    down: false,
    facts: got.flatMap(([p, o]) => (o.facts ? [{ ...o.facts, path: p.path }] : [])),
  };
}

export const mapped = (pages: MapPage[]): MapPage[] =>
  pages
    .filter((p) => p.is === 'ok')
    .sort(
      (a, b) => Number(b.path === '/') - Number(a.path === '/') || b.people - a.people || a.path.localeCompare(b.path),
    );

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function mapXml(origin: string, pages: MapPage[]): string {
  const base = new URL(origin).origin;
  const rows = mapped(pages).map((p) => {
    const when =
      p.changed && (p.restless ?? 0) < 3 ? `<lastmod>${new Date(p.changed).toISOString().slice(0, 10)}</lastmod>` : '';
    return `  <url><loc>${xmlEscape(new URL(p.path, base).href)}</loc>${when}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`;
}
