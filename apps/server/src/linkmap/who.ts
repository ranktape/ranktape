import { parsePage, pool, type Fetcher } from '@ranktape/engine';
import { engineFetcher } from '../grow/fetcher';

/**
 * Who a site on the map is, in its own words: its name and one line, from its own front page. "uneed.best"
 * says nothing to an owner; "Uneed: a daily launch platform for makers" says whether to write to them. Each
 * front page is opened once for a reading, however many of our sites it matters to.
 */

export interface Who {
  name?: string;
  line?: string;
  gone?: boolean;
}

const LONGEST = 120;
const FOR_SALE =
  /\b(domain (name )?(is |may be )?(for sale|parked)|buy this domain|this domain has expired|domain parking)\b/i;

function short(text: string, most = LONGEST): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= most) return t;
  const cut = t.slice(0, most - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > most * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.–—-]+$/, '')}…`;
}

/** The name a site gives itself, only when it is short enough to be one. */
function nameOf(siteName: string, title: string, host: string): string | undefined {
  const root = host.split('.')[0]!.replace(/[^a-z0-9]/g, '');
  const parts = [siteName, ...title.split(/\s+[|·•–—-]\s+|:\s+/)]
    .map((s) => s.replace(/^[\s|·•–—:-]+|[\s|·•–—:-]+$/g, ''))
    .filter((s) => s && s.length <= 40);
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    parts.find((s) => plain(s) && (plain(s).includes(root) || root.includes(plain(s)))) ??
    (siteName && siteName.length <= 40 ? siteName : undefined)
  );
}

export async function whoIsIt(host: string, fetcher: Fetcher = engineFetcher): Promise<Who> {
  const res = await fetcher(`https://${host}/`, { timeoutMs: 12_000, maxBytes: 600_000 });
  if (
    res.status === 404 ||
    res.status === 410 ||
    /ENOTFOUND|EAI_NONAME|not resolve|no such host/i.test(res.error ?? '')
  )
    return { gone: true };
  // Closed to our reader, slow, or broken today: the site is still there, and all we know is its address.
  if (res.status !== 200 || !/<(title|meta|body|h1)\b/i.test(res.text)) return {};
  const f = parsePage(res.text, `https://${host}/`, {
    status: 200,
    ms: res.ms,
    xRobots: '',
    contentType: '',
    finalUrl: res.url,
    depth: 0,
  });
  if (FOR_SALE.test(`${f.title} ${f.description}`)) return { gone: true };
  const name = nameOf(f.ogSiteName, f.title, host);
  const line = short(f.description || f.title);
  return { ...(name ? { name } : {}), ...(line ? { line } : {}) };
}

/** Many at once, a few at a time. One that fails is unknown, and the rest go on. */
export async function whoAreThey(
  hosts: string[],
  fetcher: Fetcher = engineFetcher,
  signal?: AbortSignal,
): Promise<Map<string, Who>> {
  const found = new Map<string, Who>();
  await pool([...new Set(hosts)], 6, async (h) => {
    if (signal?.aborted) return;
    try {
      found.set(h, await whoIsIt(h, fetcher));
    } catch (e) {
      console.warn(`[linkmap] ${h} could not be introduced: ${(e as Error).message}`);
    }
  });
  return found;
}
