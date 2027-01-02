import { describe, expect, test } from 'bun:test';
import type { S3Client } from 'bun';
import type { Bucket } from './backup';
import { BUCKET_KEEP, CHECK_FILE, copiesToRemove, removeOldCopies, writeAndRemove } from './bucket-copies';
import { signV4 } from './sigv4';

/**
 * Old backups leave the bucket for good. The stand-in bucket behaves like Backblaze (every upload is a new
 * version, a plain delete only hides the file, lists come in small pages) or like Cloudflare R2 (no
 * versions). It checks every request's signature, and nothing here reaches the network.
 */

const KEY = 'test-key-id-1';
const SECRET = 'test-secret-key-1';
const ORIGIN = 'https://s3.us-west-004.backblazeb2.com';
const NAME = 'rt-backups';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const amzTime = (s: string) =>
  new Date(
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`,
  );

interface Version {
  id: string;
  marker: boolean;
}

function standIn(o: {
  versions: boolean;
  askedForVersions?: 'plain list' | 'not implemented';
  refuse?: boolean;
  page?: number;
}) {
  const page = o.page ?? 3;
  const versions = new Map<string, Version[]>();
  const files = new Set<string>();
  const calls: string[] = [];
  let n = 0;
  const put = (key: string) => {
    if (!o.versions) return void files.add(key);
    versions.set(key, [...(versions.get(key) ?? []), { id: `v${++n}`, marker: false }]);
  };
  const plainList = (prefix: string, token: string) => {
    const keys = [...files].filter((k) => k.startsWith(prefix)).sort();
    const start = Number(token || 0);
    const more = start + page < keys.length;
    const body = keys
      .slice(start, start + page)
      .map((k) => `<Contents><Key>${esc(k)}</Key><Size>10</Size></Contents>`)
      .join('');
    return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${NAME}</Name><Prefix>${esc(prefix)}</Prefix><IsTruncated>${more}</IsTruncated>${body}${more ? `<NextContinuationToken>${start + page}</NextContinuationToken>` : ''}</ListBucketResult>`;
  };
  const versionList = (prefix: string, keyMarker: string, idMarker: string) => {
    // Newest version first within each file, files in name order, as S3 does.
    const all = [...versions.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([k, vs]) => [...vs].reverse().map((v) => ({ k, ...v })));
    const start = keyMarker ? all.findIndex((x) => x.k === keyMarker && x.id === idMarker) + 1 : 0;
    const items = all.slice(start, start + page);
    const more = start + page < all.length;
    const last = items.at(-1);
    const body = items
      .map((x) =>
        x.marker
          ? `<DeleteMarker><Key>${esc(x.k)}</Key><VersionId>${x.id}</VersionId><IsLatest>true</IsLatest></DeleteMarker>`
          : `<Version><Key>${esc(x.k)}</Key><VersionId>${x.id}</VersionId><IsLatest>false</IsLatest><Size>10</Size><Owner><ID>o</ID></Owner></Version>`,
      )
      .join('');
    return `<?xml version="1.0" encoding="UTF-8"?><ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${NAME}</Name><Prefix>${esc(prefix)}</Prefix><KeyMarker>${esc(keyMarker)}</KeyMarker><VersionIdMarker>${idMarker}</VersionIdMarker>${more && last ? `<NextKeyMarker>${esc(last.k)}</NextKeyMarker><NextVersionIdMarker>${last.id}</NextVersionIdMarker>` : ''}<MaxKeys>${page}</MaxKeys><IsTruncated>${more}</IsTruncated>${body}</ListVersionsResult>`;
  };
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const h = new Headers(init?.headers);
    const path = `/${u.pathname.slice(1).split('/').map(decodeURIComponent).join('/')}`;
    const q: Record<string, string> = {};
    for (const [k, v] of u.searchParams) q[k] = v;
    // What was sent is what was signed.
    const again = signV4({
      method,
      origin: u.origin,
      path,
      query: q,
      region: 'us-west-004',
      key: KEY,
      secret: SECRET,
      now: amzTime(h.get('x-amz-date') ?? ''),
    });
    if (h.get('authorization') !== again.headers.authorization)
      return new Response('<Error><Code>SignatureDoesNotMatch</Code></Error>', { status: 403 });
    calls.push(`${method} ${u.pathname}${u.search}`);
    if (o.refuse) return new Response('<Error><Code>AccessDenied</Code><Message>no</Message></Error>', { status: 403 });
    const [bucket, ...rest] = path.slice(1).split('/');
    if (bucket !== NAME) return new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 });
    const key = rest.join('/');
    if (method === 'GET' && 'versions' in q) {
      if (o.versions)
        return new Response(versionList(q.prefix ?? '', q['key-marker'] ?? '', q['version-id-marker'] ?? ''));
      if (o.askedForVersions === 'not implemented')
        return new Response('<Error><Code>NotImplemented</Code></Error>', { status: 501 });
      return new Response(plainList(q.prefix ?? '', ''));
    }
    if (method === 'GET' && q['list-type'] === '2')
      return new Response(plainList(q.prefix ?? '', q['continuation-token'] ?? ''));
    if (method === 'DELETE') {
      if (!o.versions) files.delete(key);
      else if (!q.versionId) versions.set(key, [...(versions.get(key) ?? []), { id: `v${++n}`, marker: true }]);
      else {
        const left = (versions.get(key) ?? []).filter((v) => v.id !== q.versionId);
        if (left.length) versions.set(key, left);
        else versions.delete(key);
      }
      return new Response(null, { status: 204 });
    }
    return new Response('<Error><Code>NotImplemented</Code></Error>', { status: 501 });
  };
  const bucket = (prefix = ''): Bucket => ({
    client: { write: async (k: string) => (put(k), 10) } as unknown as S3Client,
    base: `${ORIGIN}/${NAME}${prefix ? `/${prefix.replace(/\/$/, '')}` : ''}`,
    prefix,
    origin: ORIGIN,
    name: NAME,
    region: 'us-west-004',
    key: KEY,
    secret: SECRET,
  });
  /** every file still there, hidden versions included */
  const left = () => (o.versions ? [...versions.keys()] : [...files]).sort();
  return { f, put, bucket, versions, files, calls, left };
}

/** One day's copy: the accounts file, and ClickHouse's files with ".backup" written last when it finished. */
const day = (stamp: string, prefix = '', finished = true) => [
  `${prefix}app/app-${stamp}.jsonl.gz`,
  `${prefix}clickhouse/${stamp}/data/ranktape/events/all_1_1_0/data.bin`,
  `${prefix}clickhouse/${stamp}/metadata/ranktape/events.sql`,
  ...(finished ? [`${prefix}clickhouse/${stamp}/.backup`] : []),
];
const stamps = (n: number) => Array.from({ length: n }, (_, i) => `202611${String(i + 1).padStart(2, '0')}-0930`);

describe('which copies go', () => {
  test('the newest seven of each kind stay; older ones go, and the check file', () => {
    const all = stamps(10).flatMap((s) => day(s));
    const go = copiesToRemove([...all, CHECK_FILE, 'notes/keep-me.txt'], '');
    const gone = [...go];
    expect(gone).toContain(CHECK_FILE);
    expect(gone).not.toContain('notes/keep-me.txt');
    for (const s of stamps(10).slice(0, 3)) for (const k of day(s)) expect(go.has(k)).toBe(true);
    for (const s of stamps(10).slice(3)) for (const k of day(s)) expect(go.has(k)).toBe(false);
    expect(go.size).toBe(3 * 4 + 1);
  });

  test('seven or fewer copies: nothing of ours goes', () => {
    expect(
      copiesToRemove(
        stamps(BUCKET_KEEP).flatMap((s) => day(s)),
        '',
      ).size,
    ).toBe(0);
    expect(copiesToRemove([], '').size).toBe(0);
  });

  test("a failed copy of the visitor numbers isn't counted as one of the seven", () => {
    // Days 1-8 finished, day 3 has a second, failed try, day 9 failed, day 10 is still being written.
    const s = stamps(10);
    const keys = [...s.slice(0, 8).flatMap((x) => day(x)), ...day(s[8]!, '', false), ...day(s[9]!, '', false)];
    const go = copiesToRemove(keys, '');
    const visitsGone = new Set([...go].filter((k) => k.startsWith('clickhouse/')).map((k) => k.split('/')[1]));
    // Seven finished ones stay (days 2-8), so only day 1's finished copy goes; days 9 and 10 are newer than
    // the newest finished one and might still be on their way.
    expect([...visitsGone]).toEqual([s[0]]);
    // The accounts copies count by themselves: days 4-10 stay.
    expect([...go].filter((k) => k.startsWith('app/')).sort()).toEqual(
      s.slice(0, 3).map((x) => `app/app-${x}.jsonl.gz`),
    );
  });

  test('an unfinished copy older than the newest finished one failed, and goes', () => {
    const s = stamps(3);
    const keys = [...day(s[0]!), ...day(s[1]!, '', false), ...day(s[2]!)];
    const go = copiesToRemove(keys, '');
    expect([...go].sort()).toEqual(
      day(s[1]!, '', false)
        .filter((k) => k.startsWith('clickhouse/'))
        .sort(),
    );
  });

  test('only our folder counts', () => {
    const ours = stamps(9).flatMap((s) => day(s, 'ranktape/'));
    const theirs = stamps(9).flatMap((s) => day(s, 'other/'));
    const go = copiesToRemove([...ours, ...theirs, `ranktape/${CHECK_FILE}`, CHECK_FILE], 'ranktape/');
    expect([...go].every((k) => k.startsWith('ranktape/'))).toBe(true);
    expect(go.has(`ranktape/${CHECK_FILE}`)).toBe(true);
    expect(go.has(CHECK_FILE)).toBe(false);
    expect(go.size).toBe(2 * 4 + 1);
  });
});

describe('taking old copies out of the bucket', () => {
  test('Backblaze-like: every version of an old copy goes, hidden ones too, page after page', async () => {
    const b = standIn({ versions: true, page: 3 });
    const s = stamps(9);
    for (const x of s) for (const k of day(x)) b.put(k);
    // An old accounts copy uploaded twice and then hidden by a plain delete: three versions, one a removal
    // mark.
    b.put(`app/app-${s[0]}.jsonl.gz`);
    const hide = signV4({
      method: 'DELETE',
      origin: ORIGIN,
      path: `/${NAME}/app/app-${s[0]}.jsonl.gz`,
      region: 'us-west-004',
      key: KEY,
      secret: SECRET,
    });
    await b.f(hide.url, { method: 'DELETE', headers: hide.headers });
    expect(b.versions.get(`app/app-${s[0]}.jsonl.gz`)?.length).toBe(3);
    // Not ours, with an awkward name: it stays.
    b.put('notes/my file+1 é.txt');
    // An old copy's file with an awkward name: it goes, so the name must be sent the way it was signed.
    b.put(`clickhouse/${s[1]}/odd name+é.bin`);

    b.calls.length = 0;
    const removed = await removeOldCopies(b.bucket(), b.f);
    expect(removed).toBe(3 + 4 + 4);
    expect(b.left()).toEqual([...s.slice(2).flatMap((x) => day(x)), 'notes/my file+1 é.txt'].sort());
    // Every version of what went is gone: nothing hidden stays behind.
    expect([...b.versions.keys()].some((k) => k.includes(s[0]!) || k.includes(s[1]!))).toBe(false);
    // Listing went page by page, and each removal named its version.
    expect(b.calls.filter((c) => c.startsWith('GET')).length).toBeGreaterThan(5);
    expect(b.calls.filter((c) => c.startsWith('DELETE')).every((c) => c.includes('versionId='))).toBe(true);
  });

  test('a second run finds nothing more to take', async () => {
    const b = standIn({ versions: true });
    for (const x of stamps(8)) for (const k of day(x)) b.put(k);
    expect(await removeOldCopies(b.bucket(), b.f)).toBe(4);
    expect(await removeOldCopies(b.bucket(), b.f)).toBe(0);
  });

  test('R2-like, answering "not implemented" to versions: the files themselves go', async () => {
    const b = standIn({ versions: false, askedForVersions: 'not implemented' });
    for (const x of stamps(9)) for (const k of day(x, 'ranktape/')) b.put(k);
    const removed = await removeOldCopies(b.bucket('ranktape/'), b.f);
    expect(removed).toBe(8);
    expect(b.left()).toEqual(
      stamps(9)
        .slice(2)
        .flatMap((x) => day(x, 'ranktape/'))
        .sort(),
    );
    expect(b.calls.some((c) => c.includes('list-type=2'))).toBe(true);
    expect(b.calls.filter((c) => c.startsWith('DELETE')).some((c) => c.includes('versionId'))).toBe(false);
  });

  test('a bucket that ignores "versions" and answers with a plain list is read as having none', async () => {
    const b = standIn({ versions: false, askedForVersions: 'plain list' });
    for (const x of stamps(8)) for (const k of day(x)) b.put(k);
    expect(await removeOldCopies(b.bucket(), b.f)).toBe(4);
    expect(b.left()).toEqual(
      stamps(8)
        .slice(1)
        .flatMap((x) => day(x))
        .sort(),
    );
  });

  test("a key that can't list says so, and nothing is removed", async () => {
    const b = standIn({ versions: true, refuse: true });
    await expect(removeOldCopies(b.bucket(), b.f)).rejects.toThrow(
      "The bucket wouldn't list its files (403 AccessDenied)",
    );
  });
});

describe('the switch-on check', () => {
  test('writes a file, then removes every version of it', async () => {
    const b = standIn({ versions: true });
    await writeAndRemove(b.bucket('ranktape/'), b.f);
    expect(b.left()).toEqual([]);
    expect(b.calls.some((c) => c.startsWith('DELETE') && c.includes('ranktape-check.txt?versionId='))).toBe(true);
  });

  test("a key that can't list or remove fails the check", async () => {
    const b = standIn({ versions: true, refuse: true });
    await expect(writeAndRemove(b.bucket(), b.f)).rejects.toThrow("wouldn't list");
  });
});
