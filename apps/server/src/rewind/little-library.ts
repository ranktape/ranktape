import { gzipSync } from 'node:zlib';
import { copyId, copyNo } from './catalogue';
import { turned } from './archive';

/**
 * A little library of old copies of the web, for tests: made-up websites, written down exactly the way Common
 * Crawl writes them (a sorted index in packed blocks, a list naming each block's first line, one packed
 * record per page), and read back through the same code by the same byte ranges. Every read is counted.
 */
export type Web = Record<string, Record<string, string | number>>;

const surt = (url: string): string => {
  const u = new URL(url);
  return `${turned(u.hostname.replace(/^www\./, ''))})${u.pathname.toLowerCase()}${u.search}`;
};

export function littleLibrary(web: Web, o: { lines?: number } = {}) {
  const files = new Map<string, Buffer>();
  const lists = new Map<number, string>();
  for (const [id, pages] of Object.entries(web)) {
    const warc = `crawl-data/${id}/one.warc.gz`;
    let at = 0;
    const records: Buffer[] = [];
    const lines = Object.entries(pages).map(([url, is]) => {
      const html = typeof is === 'string' ? is : '';
      const body = gzipSync(
        `WARC/1.0\r\nWARC-Type: response\r\nWARC-Target-URI: ${url}\r\n\r\nHTTP/1.1 ${html ? 200 : is} OK\r\ncontent-type: text/html\r\n\r\n${html}\r\n\r\n`,
      );
      records.push(body);
      const line = `${surt(url)} 20240101000000 ${JSON.stringify({ url, mime: url.endsWith('.pdf') ? 'application/pdf' : 'text/html', status: String(html ? 200 : is), length: String(body.length), offset: String(at), filename: warc })}`;
      at += body.length;
      return line;
    });
    files.set(warc, Buffer.concat(records));
    lines.sort((a, b) => (a < b ? -1 : 1));
    const many = o.lines ?? 3;
    const packs: Buffer[] = [];
    const list: string[] = [];
    let from = 0;
    for (let i = 0; i < lines.length; i += many) {
      const pack = gzipSync(`${lines.slice(i, i + many).join('\n')}\n`);
      const [key, day] = lines[i]!.split(' ');
      list.push(`${key} ${day}\tcdx-00000.gz\t${from}\t${pack.length}\t${list.length + 1}`);
      packs.push(pack);
      from += pack.length;
    }
    files.set(`cc-index/collections/${id}/indexes/cdx-00000.gz`, Buffer.concat(packs));
    lists.set(copyNo(id), `${list.join('\n')}\n`);
  }
  const reads: string[] = [];
  let answer = 206;
  return {
    reads,
    lists,
    copies: [...lists.keys()].sort().map(copyId),
    /** answer with this instead, the way the real one does when it has had enough */
    say: (status: number) => void (answer = status),
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      reads.push(url);
      const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range') ?? '')!;
      const file = files.get(url.replace('https://data.commoncrawl.org/', ''));
      if (answer !== 206) return new Response('no', { status: answer });
      return file
        ? new Response(new Uint8Array(file.subarray(Number(range[1]), Number(range[2]) + 1)), { status: 206 })
        : new Response('no', { status: 404 });
    },
  };
}

/** A list of blocks as it comes over the line: in pieces that end anywhere. */
export async function* inPieces(text: string, size = 37): AsyncIterable<Uint8Array> {
  const all = new TextEncoder().encode(text);
  for (let i = 0; i < all.length; i += size) yield all.slice(i, i + size);
}
