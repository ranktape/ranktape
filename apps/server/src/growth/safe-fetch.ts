import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { calm, fillFromCopy, type CopySeen } from '@ranktape/engine';
import { config } from '../config';

/**
 * Fetch a customer's public website safely. Blocks private/internal addresses, follows at most 5 redirects
 * (re-checking each hop), and caps time and size. Local development can allow localhost with
 * ALLOW_PRIVATE_FETCH=1.
 */
/** The page our reader's name points to, served by this server. */
export const BOT_INFO_URL = `${config.appUrl.replace(/\/+$/, '')}/bot`;
/** The names a site's robots.txt can call our reader by. */
export const ROBOT_NAMES = 'RankTapeBot';
export const USER_AGENT = `Mozilla/5.0 (compatible; RankTapeBot/0.2; +${BOT_INFO_URL})`;

function privateV4(ip: string): boolean {
  const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 168 && b === 63 && c === 129 && d === 16)
  );
}

/** The 16 bytes of an IPv6 address, however it was written (short form, hex, or with a dotted end). */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const dotted = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const n = dotted.slice(1).map(Number);
    if (n.some((x) => x > 255)) return null;
    s = s.slice(0, dotted.index) + ((n[0]! << 8) | n[1]!).toString(16) + ':' + ((n[2]! << 8) | n[3]!).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return privateV4(ip);
  const b = v6Bytes(ip);
  // Something we can't read is never let through.
  if (!b) return true;
  const v4 = (i: number) => privateV4(b.slice(i, i + 4).join('.'));
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // An IPv4 address written inside an IPv6 one reaches the same machine, so it gets the same answer:
  // ::ffff:a.b.c.d (also in hex, ::ffff:7f00:1), the old ::a.b.c.d, 64:ff9b::/96 and 2002::/16.
  if (zeros(0, 10) && b[10] === 255 && b[11] === 255) return v4(12);
  if (zeros(0, 12)) return true;
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(4, 12)) return v4(12);
  if (b[0] === 0x20 && b[1] === 0x02) return v4(2);
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  if ((b[0]! & 0xfe) === 0xfc) return true;
  if (b[0] === 0xfe && (b[1]! & 0x80) === 0x80) return true;
  if (b[0] === 0xff) return true;
  return false;
}

export interface FetchResult {
  status: number;
  url: string;
  headers: Headers;
  text: string;
  ms: number;
  /** the raw body (images and other binary files) */
  bytes?: Uint8Array;
  /** true when the body was cut off at maxBytes, or where it breaks in a way that would hold up every reader */
  truncated?: boolean;
  /** the page arrived empty, and its host gave a plain copy: `text` has the copy's words put in (openPage) */
  copy?: CopySeen;
}

/**
 * Where to connect for a public address. The name is looked up once, every address it has must be public, and
 * the request then goes to the address that was checked. Without that, a name could switch to a private
 * address between the check and the fetch ("DNS rebinding"). HTTPS still checks the certificate against the
 * real name.
 */
type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;
const systemResolve: Resolve = (host) => lookup(host, { all: true });

export async function pinPublic(
  url: URL,
  refusal: string,
  resolve: Resolve = systemResolve,
): Promise<{ href: string; host?: string; tls?: { serverName: string } }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(refusal);
    return { href: url.href };
  }
  const addrs = await resolve(host);
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error(refusal);
  const address = (addrs.find((a) => a.family === 4) ?? addrs[0]!).address;
  const connect = new URL(url.href);
  connect.hostname = address.includes(':') ? `[${address}]` : address;
  return { href: connect.href, host: url.host, tls: url.protocol === 'https:' ? { serverName: host } : undefined };
}

/**
 * Reads a body up to `maxBytes` and stops. A page arrives in pieces of any size, and the piece that crosses
 * the limit is kept up to the limit: a 2 MB page whose first piece is 200 KB still gives its first
 * `maxBytes`, where its title is, not nothing.
 */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxBytes) {
        truncated = true;
        if (maxBytes > size) chunks.push(value.subarray(0, maxBytes - size));
        await reader.cancel().catch(() => {});
        break;
      }
      size += value.length;
      chunks.push(value);
    }
  }
  return { bytes: new Uint8Array(Buffer.concat(chunks)), truncated };
}

/**
 * Why a page couldn't be opened, in words for the person whose site it is. These reach the setup, the site
 * check, Watch and their AI, so never the engine's own ("Unable to connect. Is the computer able to access
 * the url?"). Its code stays on the error for our code, and the original is the cause.
 */
export function plainFetchError(e: unknown, host: string, timeoutMs: number): Error {
  const err = e as Error & { code?: unknown };
  const code = typeof err?.code === 'string' ? err.code : '';
  const say = (words: string) => Object.assign(new Error(words, { cause: e }), code ? { code } : {});
  if (err?.name === 'TimeoutError')
    return say(`${host} took longer than ${Math.round(timeoutMs / 1000)} seconds to answer.`);
  if (/ENOTFOUND|ENODATA|NXDOMAIN/.test(code))
    return say(`We couldn't find ${host}. Check the spelling and its DNS settings.`);
  if (/CERT|SSL|TLS|SELF_SIGNED|ERR_OSSL/.test(code))
    return say(`${host} has a problem with its security certificate (HTTPS), so browsers warn people away.`);
  if (code || err?.name === 'TypeError')
    return say(`${host} didn't answer. The site may be offline, or it turns away automatic visitors like ours.`);
  return err instanceof Error ? err : new Error(`We couldn't open ${host}.`, { cause: e });
}

type FetchOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'HEAD';
  manual?: boolean;
};

export async function safeFetch(input: string, opts: FetchOptions = {}): Promise<FetchResult> {
  try {
    return await fetchPage(input, opts);
  } catch (e) {
    throw plainFetchError(e, URL.parse(input)?.host ?? 'This address', opts.timeoutMs ?? 8000);
  }
}

/**
 * A page the way its readers get it. An app that draws itself in the browser arrives empty, and some hosts
 * keep a plain copy for readers that can't wait: then the copy's words are put back into the page.
 */
export async function openPage(input: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const page = await safeFetch(input, opts);
  return fillFromCopy(page, (accept) =>
    safeFetch(page.url, { ...opts, headers: { ...opts.headers, Accept: accept } }).catch((e: Error) => {
      // The page itself opened, so it is read as it came.
      console.warn('[pages] a plain copy did not open:', e.message);
      return { status: 0, headers: new Headers(), text: '' };
    }),
  );
}

async function fetchPage(input: string, opts: FetchOptions): Promise<FetchResult> {
  const allowPrivate = process.env.ALLOW_PRIVATE_FETCH === '1';
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxBytes = opts.maxBytes ?? 2_000_000;
  let url = new URL(input);
  const started = Date.now();

  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error('Only http and https links can be checked');
    let target: Awaited<ReturnType<typeof pinPublic>> = { href: url.href };
    if (!allowPrivate) {
      if (url.port && url.port !== '80' && url.port !== '443')
        throw new Error('Only standard web ports can be checked');
      target = await pinPublic(url, 'This address is private and cannot be checked');
    }
    const res = await fetch(target.href, {
      method: opts.method ?? 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,text/plain,application/xml;q=0.9,*/*;q=0.5',
        ...opts.headers,
        ...(target.host ? { Host: target.host } : {}),
      },
      ...(target.tls ? { tls: target.tls } : {}),
    });
    if (!opts.manual && res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      continue;
    }
    const { bytes, truncated } = await readCapped(res.body, maxBytes);
    // One server answers everyone: a page that would keep a reader busy for minutes is cut where it breaks.
    const all = new TextDecoder().decode(bytes);
    const text = calm(all, res.headers.get('content-type') ?? undefined);
    return {
      status: res.status,
      url: url.toString(),
      headers: res.headers,
      text,
      ms: Date.now() - started,
      bytes,
      truncated: truncated || text.length < all.length,
    };
  }
  throw new Error('Too many redirects');
}

async function publicTarget(url: URL): Promise<Awaited<ReturnType<typeof pinPublic>>> {
  if (url.protocol !== 'https:' && !(process.env.ALLOW_PRIVATE_FETCH === '1' && url.protocol === 'http:'))
    throw new Error('Webhook URLs must use https');
  if (process.env.ALLOW_PRIVATE_FETCH === '1') return { href: url.href };
  if (url.port && url.port !== '443') throw new Error('Webhook URLs must use the standard https port');
  return pinPublic(url, 'This address is private');
}

/**
 * POST JSON to a customer's webhook (alerts). Same private-address protection as safeFetch; redirects are not
 * followed. Returns the status code.
 */
export async function safePost(
  input: string,
  body: string | Uint8Array,
  headers: Record<string, string> = {},
  timeoutMs = 8000,
): Promise<number> {
  const url = new URL(input);
  const target = await publicTarget(url);
  const res = await fetch(target.href, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/json',
      ...headers,
      ...(target.host ? { Host: target.host } : {}),
    },
    ...(target.tls ? { tls: target.tls } : {}),
    body: body as BodyInit,
  });
  await res.body?.cancel().catch(() => {});
  return res.status;
}
