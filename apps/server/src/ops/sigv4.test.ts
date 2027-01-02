import { describe, expect, test } from 'bun:test';
import { signV4 } from './sigv4';

/**
 * AWS's own answers. The generic ones are the Signature Version 4 test suite as AWS's JavaScript SDK carries
 * it; the S3 ones are the worked examples in Amazon S3's "Signature calculations for the Authorization
 * header: transferring payload in a single chunk".
 */

const signature = (auth: string | undefined) => /Signature=([0-9a-f]{64})$/.exec(auth ?? '')?.[1];

describe('signing: AWS test suite (service "service")', () => {
  const base = {
    origin: 'https://example.amazonaws.com',
    region: 'us-east-1',
    service: 'service',
    key: 'AKIDEXAMPLE',
    secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    now: new Date('2015-08-30T12:36:00Z'),
  };
  const U = '-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const cases: [string, Partial<Parameters<typeof signV4>[0]>, string][] = [
    ['get-vanilla', { method: 'GET', path: '/' }, '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31'],
    [
      'get-vanilla-empty-query-key',
      { method: 'GET', path: '/', query: { Param1: 'value1' } },
      'a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb',
    ],
    [
      'get-vanilla-query-order-key-case',
      { method: 'GET', path: '/', query: { Param2: 'value2', Param1: 'value1' } },
      'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
    ],
    [
      'get-vanilla-query-unreserved',
      { method: 'GET', path: '/', query: { [U]: U } },
      '9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197',
    ],
    [
      'get-vanilla-utf8-query',
      { method: 'GET', path: '/', query: { ሴ: 'bar' } },
      '2cdec8eed098649ff3a119c94853b13c643bcf08f8b0a1d91e12c9027818dd04',
    ],
    [
      'get-unreserved',
      { method: 'GET', path: `/${U}` },
      '07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f',
    ],
    ['get-utf8', { method: 'GET', path: '/ሴ' }, '8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85'],
    [
      'get-header-key-duplicate',
      { method: 'GET', path: '/', headers: { 'My-Header1': 'value2,value2,value1' } },
      'c9d5ea9f3f72853aea855b47ea873832890dbdd183b4468f858259531a5138ea',
    ],
    [
      'get-header-value-trim',
      { method: 'GET', path: '/', headers: { 'my-header1': ' value1', 'my-header2': ' "a   b   c"' } },
      'acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736',
    ],
    ['post-vanilla', { method: 'POST', path: '/' }, '5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b'],
    [
      'post-vanilla-query-space',
      { method: 'POST', path: '/', query: { p: '' } },
      'e71688addb58a26418614085fb730ba3faa623b461c17f48f2fbdb9361b94a9b',
    ],
    [
      'post-vanilla-query-nonunreserved',
      { method: 'POST', path: '/', query: { '@#$%^': '', '+': '/,?><`";:\\|][{}' } },
      '66c82657c86e26fb25238d0e69f011edc4c6df5ae71119d7cb98ed9b87393c1e',
    ],
    [
      'post-x-www-form-urlencoded',
      {
        method: 'POST',
        path: '/',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'Param1=value1',
      },
      'ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a',
    ],
    [
      'post-x-www-form-urlencoded-parameters',
      {
        method: 'POST',
        path: '/',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf8' },
        body: 'Param1=value1',
      },
      '1a72ec8f64bd914b0e42e42607c7fbce7fb2c7465f63e3092b3b0d39fa77a6fe',
    ],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => {
      const s = signV4({ ...base, method: 'GET', path: '/', ...input });
      expect(signature(s.headers.authorization)).toBe(want);
      expect(s.headers.authorization).toStartWith(
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=',
      );
      // the generic suite has no body hash header; only S3 sends one
      expect(s.headers['x-amz-content-sha256']).toBeUndefined();
    });
  }
});

describe('signing: Amazon S3 examples', () => {
  const base = {
    origin: 'https://examplebucket.s3.amazonaws.com',
    region: 'us-east-1',
    key: 'AKIAIOSFODNN7EXAMPLE',
    secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    now: new Date('2013-05-24T00:00:00Z'),
  };

  test('GET Object, with a range', () => {
    const s = signV4({ ...base, method: 'GET', path: '/test.txt', headers: { Range: 'bytes=0-9' } });
    expect(s.url).toBe('https://examplebucket.s3.amazonaws.com/test.txt');
    expect(s.headers['x-amz-content-sha256']).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(s.headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,');
    expect(signature(s.headers.authorization)).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });

  test('PUT Object: a body, and a $ in the name', () => {
    const s = signV4({
      ...base,
      method: 'PUT',
      path: '/test$file.text',
      headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      body: 'Welcome to Amazon S3.',
    });
    expect(s.url).toBe('https://examplebucket.s3.amazonaws.com/test%24file.text');
    expect(s.headers['x-amz-content-sha256']).toBe('44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
    expect(signature(s.headers.authorization)).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  test('GET Bucket Lifecycle: a query word with no value', () => {
    const s = signV4({ ...base, method: 'GET', path: '/', query: { lifecycle: '' } });
    expect(s.url).toBe('https://examplebucket.s3.amazonaws.com/?lifecycle=');
    expect(signature(s.headers.authorization)).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
  });

  test('List Objects: two query values, sorted', () => {
    const s = signV4({ ...base, method: 'GET', path: '/', query: { prefix: 'J', 'max-keys': '2' } });
    expect(s.url).toBe('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J');
    expect(signature(s.headers.authorization)).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });

  test('the host header is signed but left for fetch to send', () => {
    const s = signV4({ ...base, method: 'GET', path: '/' });
    expect(s.headers.host).toBeUndefined();
    expect(s.headers['x-amz-date']).toBe('20130524T000000Z');
  });
});
