import { calm } from './calm';
import { withCopies, type CopySeen } from './plaincopy';

export interface FetchOpts {
  headers?: Record<string, string>;
  method?: 'GET' | 'HEAD';
  timeoutMs?: number;
  maxBytes?: number;
  manual?: boolean;
  asIs?: boolean;
}

export interface FetchResult {
  status: number;
  url: string;
  headers: Headers;
  text: string;
  ms: number;
  redirected: boolean;
  truncated?: boolean;
  copy?: CopySeen;
  error?: string;
}

export type Fetcher = (url: string, opts?: FetchOpts) => Promise<FetchResult>;

export const BOT_UA = 'Mozilla/5.0 (compatible; RankTapeTest/1.0; +https://app.ranktape.com/bot)';
export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const whyNot = (e: unknown): string => {
  const { message, cause } = e as Error & { cause?: { code?: string; message?: string } };
  if (!cause?.message) return message;
  return cause.code && !cause.message.includes(cause.code) ? `${cause.code}: ${cause.message}` : cause.message;
};

const open: Fetcher = async (url, opts = {}) => {
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      redirect: opts.manual ? 'manual' : 'follow',
      signal: ctl.signal,
      headers: {
        'User-Agent': BOT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...opts.headers,
      },
    });
    let text = '';
    let truncated = false;
    if (opts.method !== 'HEAD') {
      const max = opts.maxBytes ?? 3_000_000;
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.byteLength;
          text += decoder.decode(value, { stream: true });
          if (got > max) {
            truncated = true;
            await reader.cancel();
            break;
          }
        }
        text += decoder.decode();
      }
    }
    const read = calm(text, res.headers.get('content-type') ?? undefined);
    if (read.length < text.length) truncated = true;
    return {
      status: res.status,
      url: res.url || url,
      headers: res.headers,
      text: read,
      ms: Date.now() - started,
      redirected: res.redirected,
      truncated,
    };
  } catch (e) {
    return {
      status: 0,
      url,
      headers: new Headers(),
      text: '',
      ms: Date.now() - started,
      redirected: false,
      error: (e as Error).name === 'AbortError' ? 'Timed out' : whyNot(e),
    };
  } finally {
    clearTimeout(timer);
  }
};

export const defaultFetcher: Fetcher = withCopies(open);

export async function pool<T, R>(items: T[], limit: number, run: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await run(items[i]!, i);
      }
    }),
  );
  return out;
}

export const breath = () => new Promise<void>((go) => setImmediate(go));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
