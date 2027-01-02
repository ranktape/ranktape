import { beforeEach, describe, expect, test } from 'bun:test';
import {
  endpointsReport,
  endpointsSummary,
  forgetEndpoints,
  noteError,
  noteRequest,
  PROBE,
  routeOf,
} from './endpoints';

const T = Date.UTC(2026, 11, 21, 10, 0, 0);
beforeEach(() => forgetEndpoints());

describe('one name per endpoint', () => {
  test('ids, domains and tokens become :id', () => {
    expect(routeOf('GET', '/api/sites/abc123xyz/overview?period=7d')).toBe('GET /api/sites/:id/overview');
    expect(routeOf('GET', '/api/sites/clipfen.com/breakdown')).toBe('GET /api/sites/:id/breakdown');
    expect(routeOf('POST', '/api/teams/t_9f8e7d6c/keys')).toBe('POST /api/teams/:id/keys');
    expect(routeOf('POST', '/api/webhooks/dodo/0123456789abcdef0123456789')).toBe('POST /api/webhooks/dodo/:id');
    // A payment connection's id is 16 random letters and digits: about 1 in 16 has no digit at all, and is
    // still an id.
    expect(routeOf('POST', '/api/webhooks/dodo/kQwErTyUiOpAsDfG')).toBe('POST /api/webhooks/dodo/:id');
    expect(routeOf('POST', '/api/webhooks/stripe/AbCdEfGhIjKlMnOp')).toBe('POST /api/webhooks/stripe/:id');
    expect(routeOf('POST', '/api/event')).toBe('POST /api/event');
    expect(routeOf('POST', '/mcp')).toBe('POST /mcp');
  });
  test('pages and files group by their first part', () => {
    expect(routeOf('GET', '/')).toBe('GET /');
    expect(routeOf('GET', '/assets/index-3f9a.js')).toBe('GET /assets/*');
    expect(routeOf('GET', '/admin/people')).toBe('GET /admin/*');
    expect(routeOf('GET', '/sw.js')).toBe('GET /sw.js');
  });
});

describe('counted and timed', () => {
  test('calls, errors and the time most requests stay under', () => {
    for (let i = 0; i < 18; i++) noteRequest('GET', `/api/sites/s${i}aaaaaa/overview`, 200, 40, '203.0.113.1', T);
    noteRequest('GET', '/api/sites/s1aaaaaa/overview', 200, 900, '203.0.113.1', T);
    noteRequest('GET', '/api/sites/s1aaaaaa/overview', 503, 3000, '203.0.113.1', T);
    const row = endpointsReport(T).routes.find((r) => r.route === 'GET /api/sites/:id/overview')!;
    expect([row.calls, row.errors, row.p50, row.p95]).toEqual([20, 1, 50, 1000]);
    expect(row.failing).toBe(false);
  });
  test('an endpoint that keeps failing is named in the summary, and drops out after 15 quiet minutes', () => {
    for (let i = 0; i < 12; i++)
      noteRequest('GET', '/api/sites/abcdef12/goals', i < 4 ? 500 : 200, 30, '203.0.113.1', T);
    expect(endpointsSummary(T).failing).toEqual(['GET /api/sites/:id/goals']);
    expect(endpointsSummary(T).errors5m).toBe(4);
    expect(endpointsSummary(T + 16 * 60_000).failing).toEqual([]);
  });
  test('a live stream is counted, never timed', () => {
    noteRequest('GET', '/api/sites/abcdef12/live/stream', 200, null, '', T);
    const row = endpointsReport(T).routes[0]!;
    expect([row.calls, row.p95]).toEqual([1, null]);
  });
  test('scanners and unknown addresses get one row each, so they never fill the list', () => {
    for (let i = 0; i < 50; i++) noteRequest('GET', `/random-${i}/x`, 404, 5, '198.51.100.9', T);
    for (let i = 0; i < 50; i++) noteRequest('GET', `/backup${i}.sql`, 200, 5, '198.51.100.9', T);
    const names = endpointsReport(T).routes.map((r) => r.route);
    expect(names.sort()).toEqual(['GET (break-in probes)', 'GET (not found)']);
  });
});

describe('errors, grouped by kind', () => {
  test('the same error with other numbers is one kind, with its count and latest code', () => {
    noteError(
      'GET',
      '/api/sites/abc12345/goals',
      new Error('Code: 47. Unknown column revenue_x in query 8812'),
      'ref1',
      T,
    );
    noteError(
      'GET',
      '/api/sites/zzz99999/goals',
      new Error('Code: 47. Unknown column revenue_x in query 9931'),
      'ref2',
      T + 1000,
    );
    const [e] = endpointsReport(T + 1000).errors;
    expect(endpointsReport(T).errors).toHaveLength(1);
    expect(e).toMatchObject({ route: 'GET /api/sites/:id/goals', count: 2, ref: 'ref2', first: T, last: T + 1000 });
    expect(e!.where).toContain('apps/server/src/ops/endpoints.test.ts');
  });
});

describe('signs of someone trying to get in', () => {
  test('break-in addresses are known, ordinary ones are not', () => {
    for (const p of ['/.env', '/.git/config', '/wp-login.php', '/phpmyadmin/', '/backup.sql', '/vendor/phpunit/x'])
      expect(PROBE.test(p)).toBe(true);
    for (const p of [
      '/',
      '/api/sites/x/overview',
      '/assets/index.js',
      '/admin/people',
      '/.well-known/oauth-authorization-server',
    ])
      expect(PROBE.test(p)).toBe(false);
  });
  test('someone trying passwords is flagged, as a hash, and the address is never kept', () => {
    for (let i = 0; i < 25; i++) noteRequest('POST', '/api/auth/login', 401, 20, '198.51.100.77', T);
    noteRequest('POST', '/api/auth/login', 401, 20, '203.0.113.5', T);
    const r = endpointsReport(T);
    expect(r.security.now.failed).toBe(26);
    expect(r.security.suspicious).toHaveLength(1);
    expect(r.security.suspicious[0]).toMatchObject({ failed: 25 });
    expect(r.security.suspicious[0]!.id).toMatch(/^[0-9a-f]{10}$/);
    expect(JSON.stringify(r)).not.toContain('198.51.100.77');
    expect([endpointsSummary(T).guessing, endpointsSummary(T).probing]).toEqual([1, 0]);
  });
  test('a mistyped password now and then is not suspicious', () => {
    for (let i = 0; i < 5; i++) noteRequest('POST', '/api/auth/login', 401, 20, '203.0.113.5', T);
    expect(endpointsReport(T).security.suspicious).toEqual([]);
  });
});

describe("someone else's site not answering is not our error", () => {
  beforeEach(() => forgetEndpoints());
  test('502 and 504 count apart: never "failing", never in the server errors', () => {
    const T = Date.UTC(2026, 11, 21, 8, 0);
    // A customer's own site is down, and they keep pressing Watch: twelve "it didn't answer" in a minute.
    for (let i = 0; i < 12; i++)
      noteRequest('GET', '/api/sites/abcdef123/watch/copy', i % 2 ? 502 : 504, 3000, '203.0.113.9', T);
    const s = endpointsSummary(T);
    expect(s.errors5m).toBe(0);
    expect(s.failing).toEqual([]);
    const r = endpointsReport(T);
    expect(r.hour).toMatchObject({ calls: 12, errors: 0, upstream: 12 });
    expect(r.routes[0]).toMatchObject({
      route: 'GET /api/sites/:id/watch/copy',
      errors: 0,
      upstream: 12,
      failing: false,
    });
    expect(r.minutes.at(-1)).toEqual({ n: 12, e5: 0 });
    noteRequest('GET', '/api/sites/abcdef123/overview', 500, 20, '203.0.113.9', T);
    noteRequest('GET', '/api/sites/abcdef123/overview', 503, 20, '203.0.113.9', T);
    expect(endpointsSummary(T).errors5m).toBe(2);
  });
});
