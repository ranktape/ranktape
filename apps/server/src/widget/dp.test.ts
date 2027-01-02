import { beforeAll, describe, expect, test } from 'bun:test';
import { grown } from '@ranktape/engine/performance';
import { createApp } from '../app';
import { createSite, updateSite, type Site } from '../db/app';
import { badgeOf, cleanWidgetSettings, dpBadge, WIDGET_DEFAULTS } from './widget';

/**
 * The badge with a domain's performance tells everybody how many people come: nobody but the owner may switch
 * it on.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const open = (path: string) => app.fetch(new Request(`http://localhost:3300${path}`));
let site: Site;
const show = async (dp?: boolean, more: { enabled?: boolean } = {}) => {
  site = await updateSite(site.id, {
    settings: { ...site.settings, widget: { ...WIDGET_DEFAULTS, ...more, ...(dp === undefined ? {} : { dp }) } },
  });
};
beforeAll(async () => {
  site = await createSite({ domain: 'badge.example' });
});

describe('the Domain Performance badge', () => {
  test('is off until the owner switches it on, and says no number while it is off', async () => {
    const r = await open(`/w/${site.public_key}/dp.svg`);
    expect(r.status).toBe(404);
    expect(await r.text()).not.toMatch(/>\d/);
    expect(badgeOf(site).on).toBe(false);
    expect((await open('/verified/badge.example')).status).toBe(404);
  });

  // There is no database in these tests.
  test('switched on while the database is away, it is still a picture, with no number made up, and nobody keeps it', async () => {
    await show(true);
    const r = await open(new URL(badgeOf(site).picture).pathname);
    expect(r.status).toBe(503);
    expect(r.headers.get('content-type')).toBe('image/svg+xml');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const svg = await r.text();
    expect(svg).toContain('Domain Performance: no number right now');
    expect(svg).not.toMatch(/>\d/);
  });

  test('its page opens then too, and doesn’t say who is on the website: that wasn’t switched on', async () => {
    await show(true);
    const r = await open(new URL(badgeOf(site).page).pathname);
    expect(r.status).toBe(200);
    const page = await r.text();
    expect(page).not.toContain('right now');
    expect(page).not.toContain('live.json');
  });

  test('and the live count shows without the badge’s number', async () => {
    await show(false, { enabled: true });
    const page = await (await open('/verified/badge.example')).text();
    expect(page).toContain('people on this website right now');
    expect(page).not.toContain('Domain Performance');
  });

  test('says the number, and growth only when it is more than chance', () => {
    const p = (n: number) => ({ search: n, ai: 0, links: 0, name: 0 });
    const g = (a: number, b: number) => ({ ...grown(p(a), p(b)), days: 28, from: 0, before: a });
    const up = dpBadge({ dp: 33, grown: g(1_000, 2_000) });
    expect(up).toContain('Domain Performance 33.0 of 100, up 3.0 in 28 days. Counted by RankTape.');
    expect(dpBadge({ dp: 13.6, grown: g(20, 23) })).not.toContain('up ');
    expect(dpBadge({ dp: 30, grown: g(2_000, 1_000) })).not.toContain('up ');
    expect(dpBadge({ dp: 30, grown: null })).toContain('>30.0<');
  });

  test('the switch is a switch, whatever is sent', () => {
    expect(cleanWidgetSettings({ dp: 'yes' as never }).dp).toBe(true);
    expect(cleanWidgetSettings({ enabled: true })).not.toHaveProperty('dp');
  });
});
