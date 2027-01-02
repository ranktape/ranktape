import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { clientIp, readGeo } from './http';

const ipBehind = async (trust: 'vercel' | 'cloudflare' | 'door' | 'proxy', headers: Record<string, string>) => {
  const app = new Hono();
  app.get('/', (c) => c.text(clientIp(c, trust)));
  return (await app.fetch(new Request('http://x/', { headers }))).text();
};

describe('behind a free .vercel.app address', () => {
  test("the visitor's address comes from the header Vercel overwrites", async () => {
    // The HTTPS layer on the server replaces x-forwarded-for with Vercel's own address.
    expect(
      await ipBehind('vercel', {
        'x-vercel-forwarded-for': '81.2.69.160',
        'x-forwarded-for': '76.76.21.21',
        'cf-connecting-ip': '1.1.1.1',
      }),
    ).toBe('81.2.69.160');
  });

  test('location comes from the Vercel headers and nothing else', () => {
    const g = readGeo(
      new Headers({
        'x-vercel-ip-country': 'BR',
        'x-vercel-ip-country-region': 'SP',
        'x-vercel-ip-city': 'S%C3%A3o%20Paulo',
        'x-vercel-ip-latitude': '-23.5',
        'x-vercel-ip-longitude': '-46.6',
        'x-vercel-ip-timezone': 'America/Sao_Paulo',
        'cf-ipcountry': 'ZZ',
      }),
      '',
      'vercel',
    );
    expect(g).toMatchObject({
      country: 'BR',
      region: 'SP',
      city: 'São Paulo',
      lat: -23.5,
      lon: -46.6,
      tz: 'America/Sao_Paulo',
    });
  });

  test('a visitor with no city still gets a country', () => {
    expect(readGeo(new Headers({ 'x-vercel-ip-country': 'IN' }), '', 'vercel')).toMatchObject({
      country: 'IN',
      city: '',
    });
  });

  test('Vercel headers mean nothing when we are behind Cloudflare', async () => {
    expect(
      await ipBehind('cloudflare', { 'x-vercel-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '81.2.69.160' }),
    ).toBe('81.2.69.160');
    expect(readGeo(new Headers({ 'x-vercel-ip-country': 'ZZ' }), '', 'cloudflare').country).toBe('');
  });
});

describe('on a server of one’s own', () => {
  test('our own door names the address it was called from, over whatever the visitor sent', async () => {
    expect(
      await ipBehind('door', {
        'x-door-ip': '81.2.69.160',
        'x-forwarded-for': '6.6.6.6',
        'x-real-ip': '6.6.6.6',
        'cf-connecting-ip': '6.6.6.6',
      }),
    ).toBe('81.2.69.160');
  });

  test('behind a proxy they already had: the address that proxy saw, never the one a visitor claims', async () => {
    expect(await ipBehind('proxy', { 'x-real-ip': '81.2.69.160', 'x-forwarded-for': '6.6.6.6' })).toBe('81.2.69.160');
    expect(
      await ipBehind('proxy', {
        'x-forwarded-for': '6.6.6.6, 81.2.69.160',
        'x-door-ip': '6.6.6.6',
        'cf-connecting-ip': '6.6.6.6',
      }),
    ).toBe('81.2.69.160');
  });
});

describe('on Railway', () => {
  test("the visitor's address comes from Railway's own header", async () => {
    const app = new Hono();
    app.get('/', (c) => c.text(clientIp(c, 'railway')));
    const res = await app.fetch(
      new Request('http://x/', {
        headers: { 'x-real-ip': '81.2.69.160', 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '1.1.1.1' },
      }),
    );
    expect(await res.text()).toBe('81.2.69.160');
  });
});
