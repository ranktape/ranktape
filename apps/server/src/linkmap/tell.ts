import { createHash } from 'node:crypto';
import type { FoundLink, KeptDomain } from '@ranktape/shared';
import type { Insight } from '../api/insights';
import type { Site } from '../db/app';
import { saveFinding } from '../notice/notice';

/**
 * A link came, a link went, or a new map of the web moved the domain. Told like everything else the brain
 * notices (notice/notice.ts): on the home screen, in the morning's mail and by the night crew's analyst.
 * "Somebody came from there" is not, until the link is found.
 */
export interface LinkNews {
  kind: 'links';
  what: 'came' | 'gone' | 'map';
  day: string;
  hosts: string[];
  /** the pages we opened to see it */
  pages: string[];
  /** its place among all websites before and after; null when the map can't count it */
  place: { before: number | null; now: number | null };
  map: string;
}

const n0 = (n: number) => n.toLocaleString('en-US');
const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** What is new since the last look; nothing at the first one, when everything would be. */
function linkNews(had: KeptDomain | null, d: KeptDomain, day: string): Array<{ insight: Insight; facts: LinkNews }> {
  if (!had || had.host !== d.host) return [];
  const was = new Map(had.found.map((f) => [f.host, f.state]));
  const came = d.found.filter((f) => f.state === 'there' && was.get(f.host) !== 'there');
  // One that never brought anybody and never counted isn't worth a morning.
  const gone = d.found.filter(
    (f) => f.state === 'gone' && was.get(f.host) === 'there' && (f.share > 0 || d.sent[f.host]),
  );
  const sameMap = had.map === d.map;
  const [before, now] = [had.now.place, d.now.place];
  const out: Array<{ insight: Insight; facts: LinkNews }> = [];
  const add = (
    what: LinkNews['what'],
    id: string,
    links: FoundLink[],
    place: LinkNews['place'],
    insight: Omit<Insight, 'id' | 'action' | 'confidence'>,
  ) =>
    out.push({
      insight: {
        id: `links-${what}-${id}`,
        ...insight,
        confidence: 'high',
        action: { label: 'See your domain', view: 'grow', params: { tab: 'domain' } },
      },
      facts: {
        kind: 'links',
        what,
        day,
        hosts: links.map((l) => l.host),
        pages: links.flatMap((l) => (l.url ? [l.url] : [])),
        place,
        map: d.map,
      },
    });

  if (came.length) {
    // What the new ones did can only be said when nothing else moved the number the same day.
    const alone =
      sameMap && !gone.length && now !== null && came.some((f) => f.share > 0) && (before === null || now < before);
    const names = came.map((f) => f.host);
    const moved = !alone
      ? ''
      : before === null
        ? `${came.length > 1 ? 'They give' : 'It gives'} you a place among all websites: #${n0(now)}.`
        : `${came.length > 1 ? 'Together they moved' : 'It moved'} you from #${n0(before)} to #${n0(now)} among all websites.`;
    add(
      'came',
      `${day}-${names[0]}`,
      came,
      { before: alone ? before : null, now: alone ? now : null },
      {
        kind: 'win',
        short: came.length > 1 ? 'New links' : 'New link',
        title: came.length > 1 ? `${n0(came.length)} new links to you` : `${names[0]} links to you now`,
        detail: [
          came.length > 1 ? `${list(names.slice(0, 5))}.` : '',
          moved || "The map of the web can't count that yet, and people can come from it today.",
        ]
          .filter(Boolean)
          .join(' '),
        ...(alone ? { stat: { value: `#${n0(now)}`, label: 'your place among all websites' } } : {}),
        subject: { dim: 'source', value: names[0]! },
      },
    );
  }
  for (const f of gone.slice(0, 3)) {
    const people = d.sent[f.host]?.people ?? 0;
    add(
      'gone',
      `${day}-${f.host}`,
      [f],
      { before: null, now: null },
      {
        kind: 'warning',
        short: 'A link is gone',
        title: `${f.host} doesn't link to you any more`,
        detail: `We opened the page and the link was gone.${people ? ` ${n0(people)} ${people === 1 ? 'person' : 'people'} came from there in 4 weeks.` : ''}`,
        fix: 'Ask once, kindly. They linked to you before.',
        subject: { dim: 'source', value: f.host },
      },
    );
  }
  const last = d.past[0];
  if (!sameMap && last?.place && d.base.place && (d.move === 'up' || d.move === 'down')) {
    const up = d.move === 'up';
    add(
      'map',
      d.map,
      [],
      { before: last.place, now: d.base.place },
      {
        kind: up ? 'win' : 'warning',
        short: up ? 'Your domain climbed' : 'Your domain slid',
        title: `Your domain ${up ? 'climbed' : 'slid'} to #${n0(d.base.place)} among all websites`,
        detail: `The new map of the web is in. On the last one you stood at #${n0(last.place)}, and websites like yours moved less.`,
        stat: { value: `#${n0(d.base.place)}`, label: 'your place among all websites' },
      },
    );
  }
  return out;
}

export async function tellLinks(
  site: Pick<Site, 'id'>,
  had: KeptDomain | null,
  d: KeptDomain,
  day: string,
  now: number,
): Promise<number> {
  const news = linkNews(had, d, day);
  for (const { insight, facts } of news) {
    const hash = createHash('sha256').update(JSON.stringify({ facts })).digest('hex');
    await saveFinding(
      site.id,
      {
        id: insight.id,
        day,
        metric: 'links',
        level: 'sure',
        insight,
        receipt: {
          facts,
          checks: [],
          detection: null,
          diagnosis: null,
          queries: [],
          verdict: { ok: true, problems: [] },
          words_by: 'template',
          hash,
        },
      },
      now,
    );
  }
  return news.length;
}
