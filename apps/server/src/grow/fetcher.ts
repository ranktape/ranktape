import { withCopies, type Fetcher } from '@ranktape/engine';
import { safeFetch } from '../growth/safe-fetch';

const guarded: Fetcher = async (url, o = {}) => {
  const started = Date.now();
  try {
    const r = await safeFetch(url, {
      timeoutMs: o.timeoutMs,
      maxBytes: o.maxBytes,
      headers: o.headers,
      method: o.method,
      manual: o.manual,
    });
    return {
      status: r.status,
      url: r.url,
      headers: r.headers,
      text: r.text,
      ms: r.ms,
      redirected: r.url !== url,
      truncated: r.truncated,
    };
  } catch (e) {
    return {
      status: 0,
      url,
      headers: new Headers(),
      text: '',
      ms: Date.now() - started,
      redirected: false,
      error: (e as Error).message,
    };
  }
};

export const engineFetcher: Fetcher = withCopies(guarded);
