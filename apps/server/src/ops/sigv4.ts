import { createHash, createHmac } from 'node:crypto';

/**
 * AWS Signature Version 4, for the few bucket calls Bun's S3 client doesn't make: listing every version of
 * the files and deleting one version. Backblaze keeps every version of a file until that exact version is
 * deleted, so taking an old backup away means naming its versions. Checked against AWS's own test vectors
 * (sigv4.test.ts).
 */

const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Uint8Array, text: string): Buffer =>
  createHmac('sha256', key).update(text, 'utf8').digest();

/** RFC 3986, as AWS wants it: everything but A-Z a-z 0-9 - . _ ~ becomes %XX in capitals. */
const awsEncode = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

interface SignInput {
  method: string;
  /** https://host[:port], no path */
  origin: string;
  /** the path as plain text, /bucket/folder/file.txt: each part is encoded here */
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  region: string;
  /** "s3" unless a test says otherwise; S3 also gets the body's hash as a header */
  service?: string;
  key: string;
  secret: string;
  now?: Date;
}

/** The address to call and the headers to send with it (Authorization included). */
export function signV4(i: SignInput): { url: string; headers: Record<string, string> } {
  const service = i.service ?? 's3';
  // 2015-08-30T12:36:00.000Z → 20150830T123600Z
  const amzDate = (i.now ?? new Date())
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
  const day = amzDate.slice(0, 8);
  const payload = sha256(i.body ?? '');
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers ?? {})) headers[k.toLowerCase()] = v;
  headers.host = new URL(i.origin).host;
  headers['x-amz-date'] = amzDate;
  if (service === 's3') headers['x-amz-content-sha256'] = payload;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]!.trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const path = i.path.split('/').map(awsEncode).join('/') || '/';
  const query = Object.entries(i.query ?? {})
    .map(([k, v]) => [awsEncode(k), awsEncode(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [i.method.toUpperCase(), path, query, canonicalHeaders, signedHeaders, payload].join('\n');
  const scope = `${day}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${i.secret}`, day), i.region), service), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(toSign, 'utf8').digest('hex');
  // fetch names the host itself
  const { host: _host, ...send } = headers;
  return {
    url: `${i.origin}${path}${query ? `?${query}` : ''}`,
    headers: {
      ...send,
      authorization: `AWS4-HMAC-SHA256 Credential=${i.key}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}
