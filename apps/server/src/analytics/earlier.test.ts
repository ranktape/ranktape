import { beforeEach, describe, expect, test } from 'bun:test';
import type { Site } from '../db/app';
import { EARLIER_SQL, forgetEarlier, withEarlier, type Earlier } from './earlier';

/**
 * A visit with no trail is traced back to what first brought the person. One question for a whole list, never
 * asked twice about the same person, and never in the way of the list itself.
 */

const site = { id: 'earlier-site' } as Site;
const day = (d: number, h = 10) => Date.UTC(2026, 10, d, h);
const at = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
interface Listed {
  session_id: string;
  visitor_id: string;
  started: string;
  channel: string;
  source: string;
  link_id: string;
  earlier?: Earlier | null;
}
const visit = (session_id: string, visitor_id: string, started: number, channel = 'direct', link_id = ''): Listed => ({
  session_id,
  visitor_id,
  started: at(started),
  channel,
  source: channel === 'direct' ? 'Direct' : 'Google',
  link_id,
});
const first = (p_vis: string, p_first: number, p_sid: string, p_src = 'Direct', p_chan = 'direct') => ({
  p_vis,
  p_first,
  p_sid,
  p_src,
  p_chan,
});

beforeEach(forgetEarlier);

describe('what first brought a visitor with no trail', () => {
  test('came back, first visit, and cannot tell are three different answers', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const ask = async (sql: string, params: Record<string, unknown>) => {
      asked.push(params);
      expect(sql).toBe(EARLIER_SQL);
      return [
        first('a_google', day(3), 's-old', 'Google', 'organic_search'),
        first('a_own', day(1), 's-older'),
        first('a_new', day(13), 's-new'),
        first('hash-today', day(13, 11), 's-hash'),
        first('hash-back', day(13, 6), 's-morning', 'ChatGPT', 'ai_search'),
      ];
    };
    const list = [
      visit('s1', 'a_google', day(13)),
      visit('s2', 'a_own', day(13)),
      visit('s-new', 'a_new', day(13)),
      visit('s-hash', 'hash-today', day(13, 11)),
      visit('s5', 'hash-back', day(13, 12)),
      visit('s6', 'a_search', day(13), 'organic_search'),
      visit('s7', 'a_link', day(13), 'direct', 'lnk1'),
    ];
    const out = await withEarlier(site, list, day(13, 0), day(14, 0), ask, day(13, 12));
    // Google sent them ten days ago; today they came by themselves.
    expect(out[0]!.earlier).toEqual({
      first_seen: '2026-11-03 10:00:00.000',
      source: 'Google',
      channel: 'organic_search',
    });
    // Came by themselves the first time too.
    expect(out[1]!.earlier).toEqual({ first_seen: '2026-11-01 10:00:00.000', source: 'Direct', channel: 'direct' });
    // A site that remembers people can say "first visit"...
    expect(out[2]!.earlier).toBeNull();
    // ...one that forgets them overnight can't: "first today" says nothing, so nothing is said.
    expect('earlier' in out[3]!).toBe(false);
    // But a return the same day is seen without any id.
    expect(out[4]!.earlier).toMatchObject({ source: 'ChatGPT', channel: 'ai_search' });
    // A visit that has a trail, or came through one of the owner's links, is left alone and never asked
    // about.
    expect('earlier' in out[5]!).toBe(false);
    expect('earlier' in out[6]!).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.vids).toEqual(['a_google', 'a_own', 'a_new', 'hash-today', 'hash-back']);
    expect(asked[0]!.site).toBe('earlier-site');
    // ninety days before the day the list starts
    expect(asked[0]!.hist).toBe('2026-08-15 00:00:00.000');
  });

  test('one visit cut in two is still one visit', async () => {
    // It began 70 minutes before midnight; a list of "today" sees it start at midnight. Same visit: not "came
    // back".
    const ask = async () => [
      first('a_night', day(12, 22) + 50 * 60_000, 's-night'),
      first('a_restart', day(13, 9), 's-before'),
    ];
    const out = await withEarlier(
      site,
      [visit('s-night', 'a_night', day(13, 0)), visit('s-after', 'a_restart', day(13, 9) + 10 * 60_000)],
      day(13, 0),
      day(14, 0),
      ask,
      day(13, 12),
    );
    expect(out[0]!.earlier).toBeNull();
    expect(out[1]!.earlier).toBeNull();
  });

  test('a list that is asked again only asks about people it has not met', async () => {
    let asked: string[][] = [];
    const ask = async (_sql: string, params: Record<string, unknown>) => {
      asked.push(params.vids as string[]);
      return (params.vids as string[]).map((v) => first(v, day(2), `first-${v}`, 'Reddit', 'organic_social'));
    };
    const a = visit('s1', 'a_one', day(13));
    const b = visit('s2', 'a_two', day(13, 11));
    await withEarlier(site, [a], day(13, 0), day(14, 0), ask, day(13, 10));
    await withEarlier(site, [a], day(13, 0), day(14, 0), ask, day(13, 10) + 5000);
    expect(asked).toEqual([['a_one']]);
    const again = await withEarlier(site, [b, a], day(13, 0), day(14, 0), ask, day(13, 11));
    expect(asked).toEqual([['a_one'], ['a_two']]);
    expect(again.map((v) => v.earlier?.source)).toEqual(['Reddit', 'Reddit']);
    // the same person twice in a list is one name in the question
    asked = [];
    await withEarlier(
      site,
      [visit('s8', 'a_three', day(13)), visit('s9', 'a_three', day(13, 14))],
      day(13, 0),
      day(14, 0),
      ask,
      day(13, 15),
    );
    expect(asked).toEqual([['a_three']]);
    // a list that reaches further back than we looked asks again, and what it learns covers the nearer lists
    // too
    asked = [];
    await withEarlier(site, [a], day(1, 0), day(14, 0), ask, day(13, 16));
    expect(asked).toEqual([['a_one']]);
    await withEarlier(site, [a], day(13, 0), day(14, 0), ask, day(13, 16));
    expect(asked).toHaveLength(1);
    // another site's people are other people
    await withEarlier({ id: 'other-site' } as Site, [a], day(13, 0), day(14, 0), ask, day(13, 16));
    expect(asked).toHaveLength(2);
  });

  test('a site too large to answer in time keeps its list, and is not asked again for ten minutes', async () => {
    let asked = 0;
    const tooLong = async () => {
      asked++;
      throw Object.assign(new Error('Timeout exceeded'), { code: '159' });
    };
    const list = [visit('s1', 'a_one', day(13))];
    const out = await withEarlier(site, list, day(13, 0), day(14, 0), tooLong, 1000);
    expect(out).toEqual(list);
    await withEarlier(site, list, day(13, 0), day(14, 0), tooLong, 5 * 60_000);
    expect(asked).toBe(1);
    await withEarlier(site, list, day(13, 0), day(14, 0), tooLong, 11 * 60_000);
    expect(asked).toBe(2);
    // any other fault: the list still comes back, and the next list tries again
    forgetEarlier();
    const broken = async () => {
      asked++;
      throw Object.assign(new Error('Unknown identifier'), { code: '47' });
    };
    expect(await withEarlier(site, list, day(13, 0), day(14, 0), broken, 1000)).toEqual(list);
    expect(await withEarlier(site, list, day(13, 0), day(14, 0), broken, 2000)).toEqual(list);
    expect(asked).toBe(4);
  });

  test('nothing is asked when no visit in the list lacks a trail', async () => {
    let asked = 0;
    const list = [visit('s1', 'a_one', day(13), 'organic_search'), visit('s2', 'a_two', day(13), 'direct', 'lnk')];
    expect(await withEarlier(site, list, day(13, 0), day(14, 0), async () => (asked++, []), 1000)).toBe(list);
    expect(asked).toBe(0);
  });

  test('the question never names a result after a real column, and gives up by itself', () => {
    const columns = ['site_id', 'ts', 'type', 'visitor_id', 'session_id', 'source', 'channel', 'via', 'entry_path'];
    const aliases = [...EARLIER_SQL.matchAll(/\bAS\s+([a-z_]+)\b/gi)].map((m) => m[1]!.toLowerCase());
    expect(aliases).toEqual(['p_vis', 'p_first', 'p_sid', 'p_src', 'p_chan']);
    for (const a of aliases) expect(columns).not.toContain(a);
    expect(EARLIER_SQL).toContain('max_execution_time = 3');
    expect(EARLIER_SQL).toContain('site_id = {site:String}');
  });
});
