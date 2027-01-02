import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite } from '../db/app';
import { Mmdb } from '../lib/mmdb';
import { mmdbOf, v4 } from '../lib/mmdb.fixture';
import { farmOf, networksForTests } from '../lib/networks';
import { HOUR, ledger } from './ledger';
import { DRIVEN, HAND, MASK, MUTE, oldChrome, posing, RULER, signsOf, spamHost, TINY, UTC, type Seen } from './posing';
import { sessions } from './collect';
import { REFUSAL_WORDS } from './ledger';

/** Robots that say they are a person (posing.ts): what turns one away, and every person who must never be. */
const net = (cidr: string, n: number, name: string) => ({
  bits: v4(cidr),
  value: { autonomous_system_number: n, autonomous_system_organization: name },
});
const NETWORKS = new Mmdb(
  mmdbOf([
    net('3.80.0.0/12', 14618, 'Amazon.com, Inc.'),
    net('45.10.0.0/16', 64500, 'Sunny Hosting LLC'),
    net('104.28.0.0/16', 13335, 'Cloudflare, Inc.'),
    net('165.225.0.0/16', 22616, 'ZSCALER, INC.'),
    net('49.36.0.0/16', 55836, 'Reliance Jio Infocomm Limited'),
  ]),
);
const [FARM, HOSTER, RELAY, OFFICE, HOME] = ['3.80.1.2', '45.10.3.4', '104.28.5.6', '165.225.7.8', '49.36.9.1'];
const chrome = (v: number, on = 'Windows NT 10.0; Win64; x64') =>
  `Mozilla/5.0 (${on}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const NOW = Date.parse('2026-12-27T12:00:00Z');
const seen = (o: Partial<Seen>): Seen => ({
  ua: chrome(156),
  ip: HOME!,
  now: NOW,
  host: 'shop.test',
  pageview: true,
  numbered: true,
  ...o,
});

beforeAll(() => networksForTests(NETWORKS));
afterEach(() => networksForTests(NETWORKS));

describe('whose network', () => {
  test('a server farm by its number or by its own name; a home, a relay and an office are not', () => {
    expect([FARM, HOSTER, RELAY, OFFICE, HOME, '10.0.0.1', ''].map((ip) => farmOf(ip!))).toEqual([
      'Amazon.com, Inc.',
      'Sunny Hosting LLC',
      null,
      null,
      null,
      null,
      null,
    ]);
  });
  test('no list yet: nobody is guessed at', () => {
    networksForTests(null);
    expect(farmOf(FARM!)).toBeNull();
    expect(posing(seen({ ip: FARM, h: UTC }))).toBeNull();
  });
});

describe('turned away', () => {
  const robots: Array<[string, Partial<Seen>]> = [
    ['a program drives the browser, from anywhere', { h: DRIVEN }],
    ['a rented server whose clock was never set', { ip: FARM, h: UTC }],
    ['a small hosting company, a browser with no language', { ip: HOSTER, h: MUTE }],
    ['a rented server with a line copied from an old list', { ip: FARM, ua: chrome(91) }],
    ['a script writing page views by itself, from a rented server', { ip: FARM, numbered: false }],
    ['home address, yet no language, a clock on UTC and an old line', { h: UTC | MUTE, ua: chrome(91) }],
    ["home address, another browser's line, a screen nobody has", { h: MASK | TINY }],
    ["another browser's line, and a mouse that draws with a ruler", { h: MASK | RULER }],
    ["a rented server and another browser's line", { ip: FARM, h: MASK }],
  ];
  for (const [who, o] of robots) test(who, () => expect(posing(seen(o))).toBe('posing'));
});

describe('counted, because a person may be there', () => {
  const people: Array<[string, Partial<Seen>]> = [
    ['someone at home', {}],
    ['a VPN in a server farm', { ip: FARM }],
    ['a developer whose computer runs on UTC', { h: UTC }],
    ["someone who changes their browser's line on purpose", { h: MASK }],
    ['someone who moves the mouse with the keyboard, in even steps', { h: RULER }],
    ['a very old screen', { h: TINY }],
    ["Apple's private relay, clock on UTC", { ip: RELAY, h: UTC }],
    ["a company's safe browser, clock on UTC", { ip: OFFICE, h: UTC }],
    ['Firefox that hides the clock, through a VPN', { ip: FARM, ua: FIREFOX, h: UTC }],
    ['a computer in the cloud, once a hand moved', { ip: FARM, h: UTC | HAND }],
    ['Windows 7, whose last Chrome is 109, through a VPN', { ip: FARM, ua: chrome(109, 'Windows NT 6.1; Win64; x64') }],
    [
      'an old Mac, whose last Chrome is 116, through a VPN',
      { ip: FARM, ua: chrome(116, 'Macintosh; Intel Mac OS X 10_13_6') },
    ],
    [
      'an old phone through a VPN',
      {
        ip: FARM,
        ua: 'Mozilla/5.0 (Linux; Android 7.0; SM-G930V) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.120 Mobile Safari/537.36',
      },
    ],
    ['time on a page, from a tag too old to number it', { ip: FARM, pageview: false, numbered: false }],
    ['a number that is no number', { ip: FARM, h: 'x' }],
  ];
  for (const [who, o] of people) test(who, () => expect(posing(seen(o))).toBeNull());
  test('a hand never excuses a program', () => expect(posing(seen({ h: DRIVEN | HAND }))).toBe('posing'));
});

test('three years behind is old, and the line moves with the calendar', () => {
  expect([115, 117, 156, 170].map((v) => oldChrome(chrome(v), NOW))).toEqual([true, false, false, false]);
  expect(oldChrome(chrome(117), NOW + 60 * 86_400_000)).toBe(true);
  expect(oldChrome(chrome(91) + ' OPR/77.0', NOW)).toBe(false);
});

describe('spam links', () => {
  test('the website, any part of it, with or without www; never a name that only ends the same', () => {
    expect(
      ['semalt.com', 'www.semalt.com', 'free.semalt.com', 'notsemalt.com', 'google.com', 'com', ''].map(spamHost),
    ).toEqual([true, true, true, false, false, false, false]);
  });
  test('a page view sent by one is turned away; the site itself, a broken address and no address are not', () => {
    expect(posing(seen({ referrer: 'https://semalt.com/x' }))).toBe('spam');
    expect(posing(seen({ referrer: 'https://semalt.com/x', host: 'semalt.com' }))).toBeNull();
    expect(posing(seen({ referrer: 'not an address' }))).toBeNull();
    expect(posing(seen({ referrer: 'https://news.ycombinator.com/' }))).toBeNull();
  });
});

test('signs are named, for whoever asks why', () =>
  expect(signsOf(seen({ ip: FARM, h: UTC, ua: chrome(91), numbered: false }))).toEqual([
    'farm',
    'utc',
    'old',
    'loose',
  ]));

describe('through the real door', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const send = (body: Record<string, unknown>, ip: string, ua = chrome(156)) =>
    app.fetch(
      new Request('http://localhost:3300/api/event', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'text/plain', 'user-agent': ua, 'x-forwarded-for': ip },
      }),
    );
  const books = (site: string) => ledger.unsaved(site, Date.now() - HOUR, Date.now() + HOUR, Date.now());
  const page = (domain: string, vid: string, i: string, more: Record<string, unknown> = {}) => ({
    s: domain,
    t: 'pageview',
    u: `https://${domain}/`,
    vid,
    i,
    ld: 'load000001',
    lq: 1,
    ...more,
  });

  test('a robot leaves no visit, and the owner is told how many were kept out', async () => {
    const id = (await createSite({ domain: 'posing.test', timezone: 'UTC' })).id;
    expect((await send(page('posing.test', 'robotrobot01', 'posinghit001', { h: UTC }), FARM!)).status).toBe(202);
    // What it does next belongs to nobody either.
    await send(page('posing.test', 'robotrobot01', 'posinghit002', { t: 'event', n: 'Signup', h: UTC }), FARM!);
    await send(page('posing.test', 'robotrobot02', 'posinghit003', { r: 'https://semalt.com/' }), HOME!);
    await send(page('posing.test', 'personperson', 'posinghit004'), HOME!);
    expect(books(id)).toMatchObject({ received: 4, 'refused:posing': 2, 'refused:spam': 1, taken: 1 });
    expect(sessions.peek(`${id}|a_robotrobot01`, Date.now())).toBeFalsy();
    expect(Object.keys(REFUSAL_WORDS)).toEqual(expect.arrayContaining(['posing', 'spam']));
  });

  test('a person on a computer in the cloud: kept out, then counted once when their hand moves', async () => {
    const id = (await createSite({ domain: 'cloudpc.test', timezone: 'UTC' })).id;
    const hit = page('cloudpc.test', 'cloudperson1', 'cloudhit0001', { h: UTC });
    await send(hit, FARM!);
    await send({ ...hit, h: UTC | HAND }, FARM!);
    expect(books(id)).toMatchObject({ received: 2, 'refused:posing': 1, taken: 1 });
  });

  test('a person counted at once: the same page view sent again by their hand changes nothing', async () => {
    const id = (await createSite({ domain: 'utcperson.test', timezone: 'UTC' })).id;
    const hit = page('utcperson.test', 'utcperson001', 'utcphit00001', { h: UTC });
    await send(hit, HOME!);
    await send({ ...hit, h: UTC | HAND }, HOME!);
    expect(books(id)).toMatchObject({ received: 2, repeat: 1, taken: 1 });
    expect(sessions.peek(`${id}|a_utcperson001`, Date.now())!.pageviews).toBe(1);
  });
});
