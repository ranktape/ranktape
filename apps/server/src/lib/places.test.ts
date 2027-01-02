import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { config } from '../config';
import { clientIp, readGeo } from './http';
import { bytesOf, Mmdb } from './mmdb';
import { mmdbOf, v4, v6 } from './mmdb.fixture';

const US = {
  country: { iso_code: 'US' },
  city: { names: { en: 'Mountain View' } },
  subdivisions: [{ names: { en: 'California' } }],
  location: { latitude: 37.42, longitude: -122.08 },
};
const AU = {
  country: { iso_code: 'AU' },
  city: { names: { en: 'Sydney' } },
  location: { latitude: -33.87, longitude: 151.2 },
};
const IN = {
  country: { iso_code: 'IN' },
  city: { names: { en: 'Navi Mumbai (Ghansoli)' } },
  subdivisions: [{ names: { en: 'Maharashtra' } }],
  location: { latitude: 19.12, longitude: 73.0 },
};
const NETS = [
  { bits: v4('8.8.8.0/24'), value: US },
  { bits: v4('1.1.1.0/24'), value: AU },
  { bits: v4('157.32.0.0/16'), value: IN },
  { bits: v6('24050201', 32), value: IN },
];

describe('the file format', () => {
  for (const size of [24, 28, 32] as const)
    test(`${size}-bit records: old and new addresses, and one that isn't there`, () => {
      const db = new Mmdb(mmdbOf(NETS, size));
      expect(db.get('8.8.8.8')).toEqual(US);
      expect(db.get('157.32.10.5')).toEqual(IN);
      expect(db.get('2405:201:1::1')).toEqual(IN);
      expect(db.get('::ffff:1.1.1.1')).toEqual(AU);
      for (const none of ['9.9.9.9', '127.0.0.1', '2001:db8::1', '', 'nonsense']) expect(db.get(none)).toBeNull();
    });

  test('every kind of value comes back as it went in, long words and long lists too', () => {
    const value = {
      long: 'é'.repeat(200),
      list: Array.from({ length: 40 }, (_, i) => i * 1000),
      yes: true,
      no: false,
      half: -0.5,
      zero: 0,
    };
    expect(new Mmdb(mmdbOf([{ bits: v4('5.5.5.0/24'), value }])).get('5.5.5.5')).toEqual(value);
  });

  test('a file cut short, or of something else, is refused', () => {
    const whole = mmdbOf(NETS);
    expect(() => new Mmdb(whole.slice(0, 500))).toThrow();
    expect(() => new Mmdb(whole.slice(400))).toThrow();
    expect(() => new Mmdb(new TextEncoder().encode('<html>Too many requests</html>'))).toThrow('not a MaxMind DB file');
  });

  test('an address is read the way people and computers write it', () => {
    expect([...bytesOf('1.2.3.4')!]).toEqual([1, 2, 3, 4]);
    expect(bytesOf('2405:201::1')!.length).toBe(16);
    expect([...bytesOf('fe80::1%en0')!.slice(0, 2)]).toEqual([0xfe, 0x80]);
    for (const bad of ['1.2.3', '1.2.3.256', '1::2::3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', 'g::1', ':::'])
      expect(bytesOf(bad)).toBeNull();
  });
});

describe('the list on this server', () => {
  const folder = join(config.dataDir, 'places');
  let asked: string[] = [];
  let months: Record<string, Uint8Array> = {};
  const old = globalThis.fetch;
  let places: typeof import('./places');
  beforeEach(async () => {
    places = await import('./places');
    places.placesForTests(null);
    rmSync(folder, { recursive: true, force: true });
    asked = [];
    months = {};
    globalThis.fetch = (async (url: string) => {
      const m = /(\d{4}-\d{2})\.mmdb\.gz$/.exec(url)![1]!;
      asked.push(m);
      return months[m]
        ? new Response(Bun.gzipSync(months[m] as Uint8Array<ArrayBuffer>))
        : new Response('', { status: 404 });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = old;
    places.placesForTests(null);
    rmSync(folder, { recursive: true, force: true });
  });
  const DEC = Date.parse('2026-12-24T10:00:00Z');

  test('this month is fetched once, then only opened; the town is said without its part', async () => {
    months['2026-12'] = mmdbOf(NETS);
    expect(await places.freshenPlaces(DEC)).toBe('2026-12');
    expect(places.placeOf('157.32.1.1')).toEqual({
      country: 'IN',
      region: 'Maharashtra',
      city: 'Navi Mumbai',
      lat: 19.12,
      lon: 73,
    });
    await places.freshenPlaces(DEC);
    places.placesForTests(null);
    expect(await places.freshenPlaces(DEC)).toBe('2026-12');
    expect(asked).toEqual(['2026-12']);
  });

  test('a new month not out yet: last month serves, and is let go once the new one works', async () => {
    months['2026-12'] = mmdbOf(NETS);
    const JAN = Date.parse('2027-01-01T00:30:00Z');
    expect(await places.freshenPlaces(JAN)).toBe('2026-12');
    months['2027-01'] = mmdbOf(NETS);
    expect(await places.freshenPlaces(JAN)).toBe('2027-01');
    expect(readdirSync(folder)).toEqual(['dbip-city-lite-2027-01.mmdb']);
  });

  test('a page that is not the list, or a list that knows nothing, never replaces the one we have', async () => {
    months['2026-12'] = mmdbOf(NETS);
    await places.freshenPlaces(DEC);
    for (const bad of [
      new TextEncoder().encode('<html>busy</html>'),
      mmdbOf([{ bits: v4('5.5.5.0/24'), value: US }]),
    ]) {
      months['2027-01'] = bad;
      await expect(places.freshenPlaces(Date.parse('2027-01-05T00:00:00Z'))).rejects.toThrow();
      expect(places.placesFrom()).toBe('2026-12');
      expect(places.placeOf('8.8.8.8')?.country).toBe('US');
      expect(readdirSync(folder)).toEqual(['dbip-city-lite-2026-12.mmdb']);
    }
  });

  test('a kept file that broke is thrown away and fetched again', async () => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'dbip-city-lite-2026-12.mmdb'), 'half a file');
    months['2026-12'] = mmdbOf(NETS);
    const said = console.error;
    console.error = () => undefined;
    expect(await places.freshenPlaces(DEC)).toBe('2026-12');
    console.error = said;
    expect(asked).toEqual(['2026-12']);
    expect(existsSync(join(folder, 'dbip-city-lite-2026-12.mmdb'))).toBe(true);
  });

  test('straight to our door: the address our front names, and its place from the list, whatever the visitor claims', async () => {
    months['2026-12'] = mmdbOf(NETS);
    await places.freshenPlaces(DEC);
    const app = new Hono();
    app.get('/', (c) =>
      c.json([clientIp(c, 'vercel'), readGeo(c.req.raw.headers, clientIp(c, 'vercel'), 'vercel').country]),
    );
    app.get('/cf', (c) => c.text(clientIp(c, 'cloudflare')));
    const ask = async (h: Record<string, string>) => (await app.fetch(new Request('http://x/', { headers: h }))).json();
    expect(await ask({ 'x-door-ip': '157.32.1.1' })).toEqual(['157.32.1.1', 'IN']);
    expect(
      await ask({ 'x-door-ip': '157.32.1.1', 'x-vercel-forwarded-for': '8.8.8.8', 'x-vercel-ip-country': 'US' }),
    ).toEqual(['157.32.1.1', 'IN']);
    // Through Vercel nothing changes: its word on where stands.
    expect(await ask({ 'x-vercel-forwarded-for': '157.32.1.1', 'x-vercel-ip-country': 'BR' })).toEqual([
      '157.32.1.1',
      'BR',
    ]);
    // Behind another front, the header means nothing.
    expect(
      await (
        await app.fetch(
          new Request('http://x/cf', { headers: { 'x-door-ip': '6.6.6.6', 'cf-connecting-ip': '81.2.69.160' } }),
        )
      ).text(),
    ).toBe('81.2.69.160');
  });

  test('one region has one name: a code from Vercel is said the way our own list says it, unless they disagree on the country', async () => {
    months['2026-12'] = mmdbOf(NETS);
    await places.freshenPlaces(DEC);
    const region = (h: Record<string, string>, ip = '157.32.1.1') => readGeo(new Headers(h), ip, 'vercel').region;
    expect(region({ 'x-vercel-ip-country': 'IN', 'x-vercel-ip-country-region': 'MH' })).toBe('Maharashtra');
    expect(region({ 'x-vercel-ip-country': 'BR', 'x-vercel-ip-country-region': 'SP' })).toBe('SP');
    expect(region({ 'x-vercel-ip-country': 'IN', 'x-vercel-ip-country-region': 'MH' }, '9.9.9.9')).toBe('MH');
  });

  test('no list yet: a visit still counts, its place is unknown and never guessed', () => {
    expect(readGeo(new Headers({ 'x-door-ip': '8.8.8.8' }), '8.8.8.8', 'vercel')).toMatchObject({
      country: '',
      city: '',
      lat: 0,
      lon: 0,
    });
  });
});
