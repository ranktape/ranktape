import type { Bucket } from './backup';
import { signV4 } from './sigv4';

export const BUCKET_KEEP = 7;
const MOST_PER_RUN = 5000;
const TIMEOUT_MS = 30_000;
export const CHECK_FILE = 'ranktape-check.txt';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface FileVersion {
  key: string;
  versionId: string;
}

function inside(xml: string, name: string): string[] {
  const open = `<${name}>`;
  const close = `</${name}>`;
  const out: string[] = [];
  for (let i = xml.indexOf(open); i !== -1; i = xml.indexOf(open, i)) {
    const end = xml.indexOf(close, i + open.length);
    if (end === -1) break;
    out.push(xml.slice(i + open.length, end));
    i = end + close.length;
  }
  return out;
}
const first = (xml: string, name: string): string => inside(xml, name)[0] ?? '';
const unxml = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(x[0-9a-f]{1,6}|[0-9]{1,7});/gi, (_, n: string) =>
      String.fromCodePoint(n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : Number(n)),
    )
    .replace(/&amp;/g, '&');

async function call(
  b: Bucket,
  f: Fetch,
  method: 'GET' | 'DELETE',
  path: string,
  query: Record<string, string>,
): Promise<{ status: number; xml: string }> {
  const s = signV4({ method, origin: b.origin, path, query, region: b.region, key: b.key, secret: b.secret });
  const res = await f(s.url, { method, headers: s.headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, xml: await res.text() };
}

const refused = (what: string, r: { status: number; xml: string }) =>
  new Error(`The bucket wouldn't ${what} (${r.status}${first(r.xml, 'Code') ? ` ${first(r.xml, 'Code')}` : ''})`);

async function listVersions(b: Bucket, f: Fetch = fetch, under = b.prefix): Promise<FileVersion[] | null> {
  const out: FileVersion[] = [];
  let keyMarker = '';
  let idMarker = '';
  for (let page = 0; page < 1000; page++) {
    const query: Record<string, string> = { versions: '', prefix: under };
    if (keyMarker) query['key-marker'] = keyMarker;
    if (idMarker) query['version-id-marker'] = idMarker;
    const r = await call(b, f, 'GET', `/${b.name}`, query);
    if (r.status === 501 || first(r.xml, 'Code') === 'NotImplemented') return null;
    if (r.status !== 200) throw refused('list its files', r);
    if (!r.xml.includes('<ListVersionsResult')) return null;
    for (const tag of ['Version', 'DeleteMarker']) {
      for (const v of inside(r.xml, tag))
        out.push({ key: unxml(first(v, 'Key')), versionId: unxml(first(v, 'VersionId')) });
    }
    if (first(r.xml, 'IsTruncated') !== 'true') return out;
    keyMarker = unxml(first(r.xml, 'NextKeyMarker'));
    idMarker = unxml(first(r.xml, 'NextVersionIdMarker'));
    if (!keyMarker) return out;
  }
  return out;
}

async function listFiles(b: Bucket, f: Fetch, under: string): Promise<FileVersion[]> {
  const out: FileVersion[] = [];
  let token = '';
  for (let page = 0; page < 1000; page++) {
    const query: Record<string, string> = { 'list-type': '2', prefix: under };
    if (token) query['continuation-token'] = token;
    const r = await call(b, f, 'GET', `/${b.name}`, query);
    if (r.status !== 200) throw refused('list its files', r);
    for (const c of inside(r.xml, 'Contents')) out.push({ key: unxml(first(c, 'Key')), versionId: '' });
    token = unxml(first(r.xml, 'NextContinuationToken'));
    if (first(r.xml, 'IsTruncated') !== 'true' || !token) return out;
  }
  return out;
}

async function listAll(b: Bucket, f: Fetch = fetch, under = b.prefix): Promise<FileVersion[]> {
  return (await listVersions(b, f, under)) ?? (await listFiles(b, f, under));
}

async function removeVersion(b: Bucket, v: FileVersion, f: Fetch = fetch): Promise<void> {
  const r = await call(b, f, 'DELETE', `/${b.name}/${v.key}`, v.versionId ? { versionId: v.versionId } : {});
  if (r.status >= 300 && r.status !== 404) throw refused(`remove ${v.key}`, r);
}

const APP_COPY = /^app\/app-(\d{8}-\d{4})\.jsonl\.gz$/;
const VISITS_COPY = /^clickhouse\/(\d{8}-\d{4})\/(.*)$/;

export function copiesToRemove(keys: string[], prefix: string, keep = BUCKET_KEEP): Set<string> {
  const ours = (k: string): string | null => (k.startsWith(prefix) ? k.slice(prefix.length) : null);
  const app = new Set<string>();
  const visits = new Set<string>();
  const finished = new Set<string>();
  for (const k of keys) {
    const r = ours(k);
    if (r === null) continue;
    const a = APP_COPY.exec(r);
    if (a) app.add(a[1]!);
    const v = VISITS_COPY.exec(r);
    if (v) {
      visits.add(v[1]!);
      if (v[2] === '.backup') finished.add(v[1]!);
    }
  }
  const newestFirst = (s: Set<string>) => [...s].sort().reverse();
  const appKept = new Set(newestFirst(app).slice(0, keep));
  const finishedKept = new Set(newestFirst(finished).slice(0, keep));
  const newestFinished = newestFirst(finished)[0] ?? '';
  const visitsNewest = new Set(newestFirst(visits).slice(0, keep));
  const visitsGo = (stamp: string) =>
    finished.has(stamp) ? !finishedKept.has(stamp) : stamp < newestFinished || !visitsNewest.has(stamp);
  const out = new Set<string>();
  for (const k of keys) {
    const r = ours(k);
    if (r === null) continue;
    if (r === CHECK_FILE) out.add(k);
    const a = APP_COPY.exec(r);
    if (a && !appKept.has(a[1]!)) out.add(k);
    const v = VISITS_COPY.exec(r);
    if (v && visitsGo(v[1]!)) out.add(k);
  }
  return out;
}

async function inTurns<T>(items: T[], run: (x: T) => Promise<void>, together = 6): Promise<void> {
  for (let i = 0; i < items.length; i += together) await Promise.all(items.slice(i, i + together).map(run));
}

export async function removeOldCopies(b: Bucket, f: Fetch = fetch, keep = BUCKET_KEEP): Promise<number> {
  const all = await listAll(b, f);
  const go = copiesToRemove([...new Set(all.map((v) => v.key))], b.prefix, keep);
  const doomed = all.filter((v) => go.has(v.key)).slice(0, MOST_PER_RUN);
  await inTurns(doomed, (v) => removeVersion(b, v, f));
  return doomed.length;
}

export async function writeAndRemove(b: Bucket, f: Fetch = fetch): Promise<void> {
  const path = `${b.prefix}${CHECK_FILE}`;
  await b.client.write(path, `RankTape checked that it can write here, ${new Date().toISOString()}.`);
  const versions = (await listAll(b, f, path)).filter((v) => v.key === path);
  if (!versions.length) throw new Error("the file we wrote wasn't listed");
  await inTurns(versions, (v) => removeVersion(b, v, f));
}
