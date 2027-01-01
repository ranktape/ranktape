import { normalizeHost } from '@ranktape/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { farmOf } from '../lib/networks';

export const SIGNS = {
  driven: 100,
  farm: 60,
  utc: 40,
  mute: 40,
  old: 40,
  loose: 40,
  mask: 60,
  tiny: 40,
  ruler: 60,
} as const;
export type Sign = keyof typeof SIGNS;
const ENOUGH = 100;

export const DRIVEN = 1;
export const UTC = 2;
export const MUTE = 4;
export const HAND = 8;
export const MASK = 16;
export const TINY = 32;
export const RULER = 64;

const CHROME = { version: 143, at: Date.UTC(2025, 11, 2), every: 28 * 86_400_000, behind: 40 };
const LAST_ONES = new Set([87, 103, 109, 116, 128, 138]);
function oldChrome(ua: string, now: number): boolean {
  const v = Number(/\(KHTML, like Gecko\) Chrome\/(\d+)\.[\d.]+ Safari\/[\d.]+$/.exec(ua)?.[1] ?? 0);
  if (!v || !/Windows NT 10\.0|Macintosh|X11; Linux x86_64/.test(ua) || LAST_ONES.has(v)) return false;
  return v < CHROME.version + Math.floor((now - CHROME.at) / CHROME.every) - CHROME.behind;
}

const SPAM = new Set(
  readFileSync(join(import.meta.dir, 'spam-links.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith('#')),
);
function spamHost(host: string): boolean {
  for (let h = normalizeHost(host); h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (SPAM.has(h)) return true;
  return false;
}
function spamLink(from: string, to: string): boolean {
  try {
    const host = new URL(from).hostname;
    return normalizeHost(host) !== normalizeHost(to) && spamHost(host);
  } catch {
    return false;
  }
}

export interface Seen {
  ua: string;
  ip: string;
  now: number;
  host: string;
  h?: unknown;
  pageview: boolean;
  numbered: boolean;
  referrer?: string;
}

function signsOf(s: Seen): Sign[] {
  const h = typeof s.h === 'number' && Number.isInteger(s.h) && s.h > 0 ? s.h : 0;
  const hand = (h & HAND) !== 0;
  const signs: Array<Sign | false> = [
    (h & DRIVEN) !== 0 && 'driven',
    farmOf(s.ip) !== null && 'farm',
    (h & UTC) !== 0 && !hand && !/Firefox\//.test(s.ua) && 'utc',
    (h & MUTE) !== 0 && !hand && 'mute',
    oldChrome(s.ua, s.now) && 'old',
    s.pageview && !s.numbered && 'loose',
    (h & MASK) !== 0 && 'mask',
    (h & TINY) !== 0 && 'tiny',
    (h & RULER) !== 0 && 'ruler',
  ];
  return signs.filter((x): x is Sign => x !== false);
}

const sureOf = (signs: Sign[]): boolean => signs.reduce((sum, x) => sum + SIGNS[x], 0) >= ENOUGH;

export function posing(s: Seen): 'posing' | 'spam' | null {
  if (!config.keepRobotsOut) return null;
  if (s.pageview && s.referrer && spamLink(s.referrer, s.host)) return 'spam';
  return sureOf(signsOf(s)) ? 'posing' : null;
}
