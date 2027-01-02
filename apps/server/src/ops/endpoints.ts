/**
 * Every endpoint, watched from inside: calls, errors and slowness per route each minute for the last hour,
 * errors grouped by kind, and signs of someone trying to get in. All in memory (a few MB at most), a few map
 * lookups per request.
 *
 * Read at /api/health: how many endpoints are failing, by anybody; all of this, by the owner of the server.
 * Addresses are never kept: a person trying passwords is a short hash that changes every day, like visitors
 * (see the privacy rule).
 */
import { createHash, randomBytes } from 'node:crypto';

const MINUTE = 60_000;
const MINUTES = 60;
/** Upper bounds of the time buckets, in ms. Anything slower falls in one more bucket. */
const BOUNDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];
const MAX_ROUTES = 400;
const MAX_ERRORS = 200;

interface Minute {
  at: number;
  n: number;
  e5: number;
  /** someone else's server didn't answer (502, 504): the customer's site, Google, a payment company */
  up: number;
  /** "try again later" on purpose, until the owner finishes a setup step (see waitingOnOwner) */
  wait: number;
  /** refused, unknown or wrong requests (4xx) */
  e4: number;
  lat: number[];
}
const fresh = (at: number): Minute => ({
  at,
  n: 0,
  e5: 0,
  up: 0,
  wait: 0,
  e4: 0,
  lat: new Array(BOUNDS.length + 1).fill(0),
});

const routes = new Map<string, Minute[]>();
const total: Minute[] = [];

/**
 * One name per endpoint, so /api/sites/abc123/overview and /api/sites/xyz789/overview count together. Ids,
 * domains and long tokens become ":id"; pages and files group by their first part.
 */
const ID_AFTER = new Set([
  'sites',
  'teams',
  'keys',
  'people',
  'links',
  'goals',
  'alerts',
  'funnels',
  'integrations',
  'users',
  'workspaces',
  'devices',
  'notes',
  'tasks',
  'reports',
  'invites',
  'grants',
  'clients',
  'sessions',
  'visitor',
  'visitors',
  'pages',
  'crawls',
  'runs',
]);
export function routeOf(method: string, path: string): string {
  const parts = path.split('?')[0]!.split('/').filter(Boolean);
  const top = parts[0] ?? '';
  if (top !== 'api' && top !== 'mcp' && top !== 'oauth' && top !== '.well-known') {
    if (!parts.length) return `${method} /`;
    return parts.length === 1 && top !== 'assets'
      ? `${method} /${top.slice(0, 40)}`
      : `${method} /${top.slice(0, 40)}/*`;
  }
  const out: string[] = [];
  for (let i = 0; i < Math.min(parts.length, 7); i++) {
    const p = parts[i]!;
    // /api/webhooks/:provider/:id (revenue/routes.ts): the connection's id is random letters and digits,
    // sometimes no digit.
    const looksLikeId =
      (top === 'api' && parts[1] === 'webhooks' && i === 3) ||
      ID_AFTER.has(parts[i - 1] ?? '') ||
      p.length > 24 ||
      p.includes('.') ||
      p.includes('@') ||
      (/\d/.test(p) && p.length >= 6) ||
      /^\d+$/.test(p);
    out.push(i > 1 && looksLikeId ? ':id' : p);
  }
  return `${method} /${out.join('/')}`;
}

function bucket(list: Minute[], now: number): Minute {
  const at = Math.floor(now / MINUTE);
  const i = at % MINUTES;
  let m = list[i];
  if (!m || m.at !== at) {
    m = fresh(at);
    list[i] = m;
  }
  return m;
}

function add(m: Minute, status: number, ms: number | null, waiting: boolean) {
  m.n++;
  // Inside the app a 502 or 504 is always on purpose: a page, a company or an API we asked didn't answer.
  // That is worth seeing, but it is not ours to fix, so it never makes an endpoint "failing" or sets off the
  // alarm.
  if (status === 502 || status === 504) m.up++;
  else if (waiting && status >= 500) m.wait++;
  else if (status >= 500) m.e5++;
  else if (status >= 400) m.e4++;
  if (ms !== null) {
    let b = BOUNDS.findIndex((x) => ms <= x);
    if (b < 0) b = BOUNDS.length;
    m.lat[b]!++;
  }
}

// signs of someone trying to get in

/** Addresses break-in tools try on every server: files that leak secrets, other apps' admin pages. */
export const PROBE =
  /(^|\/)\.(env|git|svn|hg|aws|ssh|DS_Store|htaccess|htpasswd)\b|\.(php\d?|asp|aspx|jsp|cgi|sql|bak|old|swp)(\?|$)|\/(wp-|wordpress|phpmyadmin|pma|mysql|adminer|cgi-bin|vendor\/phpunit|actuator|server-status|xmlrpc|boaform|HNAP1|config\.json|credentials)/i;

interface Sign {
  failed: number;
  refused: number;
  limited: number;
  probes: number;
  paths: string[];
}
interface Window {
  at: number;
  failed: number;
  refused: number;
  limited: number;
  probes: number;
  who: Map<string, Sign>;
}
const WINDOW = 10 * MINUTE;
let win: Window = { at: 0, failed: 0, refused: 0, limited: 0, probes: 0, who: new Map() };
let last: Window | null = null;
let salt = { day: '', value: '' };

/** Who it is, as a short hash that changes every day. The address itself is never kept. */
function who(ip: string, now: number): string {
  const day = new Date(now).toISOString().slice(0, 10);
  if (salt.day !== day) salt = { day, value: randomBytes(16).toString('hex') };
  return createHash('sha256')
    .update(salt.value + ip)
    .digest('hex')
    .slice(0, 10);
}

function windowAt(now: number): Window {
  const at = Math.floor(now / WINDOW);
  if (win.at !== at) {
    last = win.at === at - 1 ? win : null;
    win = { at, failed: 0, refused: 0, limited: 0, probes: 0, who: new Map() };
  }
  return win;
}

/** Someone who tried this often in 10 minutes is trying to get in, not mistyping a password. */
const SUSPICIOUS = { failed: 20, probes: 10, limited: 200 };
const suspicious = (s: Sign) =>
  s.failed >= SUSPICIOUS.failed || s.probes >= SUSPICIOUS.probes || s.limited >= SUSPICIOUS.limited;
let warned = 0;

function noteSign(status: number, path: string, ip: string, now: number) {
  // By the address, not the answer: the dashboard answers unknown pages with itself.
  const probe = PROBE.test(path);
  if (status !== 401 && status !== 403 && status !== 429 && !probe) return;
  const w = windowAt(now);
  const id = who(ip || 'unknown', now);
  let s = w.who.get(id);
  if (!s) {
    if (w.who.size >= 5000) return;
    s = { failed: 0, refused: 0, limited: 0, probes: 0, paths: [] };
    w.who.set(id, s);
  }
  if (status === 401) {
    w.failed++;
    s.failed++;
  } else if (status === 403) {
    w.refused++;
    s.refused++;
  } else if (status === 429) {
    w.limited++;
    s.limited++;
  }
  if (probe) {
    w.probes++;
    s.probes++;
    if (s.paths.length < 5) s.paths.push(path.slice(0, 80));
  }
  if (suspicious(s) && now - warned > MINUTE) {
    warned = now;
    console.warn(
      `[security] ${id} in the last 10 minutes: ${s.failed} failed sign-ins, ${s.probes} break-in probes, ${s.limited} told to slow down${s.paths.length ? ` (${s.paths.join(', ')})` : ''}`,
    );
  }
}

// errors, grouped

interface ErrorKind {
  route: string;
  message: string;
  where: string;
  count: number;
  first: number;
  last: number;
  ref: string;
}
const errors = new Map<string, ErrorKind>();

/**
 * A short code for one request, sent back as X-Request-Id and written beside its error, so a report finds the
 * line.
 */
export const newRef = () => randomBytes(6).toString('base64url');

function whereOf(err: unknown): string {
  const stack = err instanceof Error ? (err.stack ?? '') : '';
  const line = stack.split('\n').find((l) => /\/(apps|packages)\//.test(l) && !l.includes('node_modules'));
  return line
    ? line
        .trim()
        .replace(/^at /, '')
        .replace(/^.*\/(apps|packages)\//, '$1/')
        .slice(0, 160)
    : '';
}

export function noteError(method: string, path: string, err: unknown, ref: string, now = Date.now()) {
  const route = routeOf(method, path);
  const raw = err instanceof Error ? err.message : String(err);
  // Numbers, ids and quoted values differ each time; the kind of error doesn't.
  const message = raw
    .replace(/'[^']*'|"[^"]*"/g, '…')
    .replace(/\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 200);
  const key = `${route} ${message}`;
  const e = errors.get(key);
  if (e) {
    e.count++;
    e.last = now;
    e.ref = ref;
    return;
  }
  if (errors.size >= MAX_ERRORS) {
    const oldest = [...errors.entries()].sort((a, b) => a[1].last - b[1].last)[0];
    if (oldest) errors.delete(oldest[0]);
  }
  errors.set(key, { route, message, where: whereOf(err), count: 1, first: now, last: now, ref });
}

// every request

const onPurpose = new WeakSet<Request>();
/**
 * Marks an answer as "try again later" on purpose, because the owner hasn't finished a setup step: a payment
 * arrives before its signing secret is pasted. The sender retries for days and nothing is lost, so it is
 * counted apart and never makes the route "failing". Only for that: being too busy or a database away is
 * ours, and stays an error.
 */
export function waitingOnOwner(req: Request) {
  onPurpose.add(req);
}

/**
 * Called once per request, after it is answered. Live streams are counted but not timed: they stay open on
 * purpose.
 */
export function noteRequest(
  method: string,
  path: string,
  status: number,
  ms: number | null,
  ip: string,
  now = Date.now(),
  req?: Request,
) {
  const waiting = req ? onPurpose.has(req) : false;
  // Probes and unknown addresses each get one row, so a scanner can't fill the list.
  const key = PROBE.test(path)
    ? `${method} (break-in probes)`
    : status === 404
      ? `${method} (not found)`
      : routeOf(method, path);
  let list = routes.get(key);
  if (!list) {
    const k = routes.size >= MAX_ROUTES ? '(other)' : key;
    list = routes.get(k);
    if (!list) {
      list = [];
      routes.set(k, list);
    }
  }
  add(bucket(list, now), status, ms, waiting);
  add(bucket(total, now), status, ms, waiting);
  noteSign(status, path, ip, now);
}

// reading it

function sum(list: Minute[], now: number, minutes: number): Minute {
  const from = Math.floor(now / MINUTE) - minutes + 1;
  const out = fresh(0);
  for (const m of list) {
    if (!m || m.at < from) continue;
    out.n += m.n;
    out.e5 += m.e5;
    out.up += m.up;
    out.wait += m.wait;
    out.e4 += m.e4;
    m.lat.forEach((x, i) => (out.lat[i]! += x));
  }
  return out;
}

/** The time most requests stay under: the bucket where the share p of timed requests is reached. */
function upTo(m: Minute, p: number): number | null {
  const timed = m.lat.reduce((s, x) => s + x, 0);
  if (!timed) return null;
  let seen = 0;
  for (let i = 0; i < m.lat.length; i++) {
    seen += m.lat[i]!;
    if (seen >= p * timed) return BOUNDS[i] ?? BOUNDS.at(-1)! * 2;
  }
  return null;
}

/** An endpoint that keeps failing: at least 10 calls in 15 minutes and a fifth or more of them server errors. */
const failing = (m: Minute) => m.n >= 10 && m.e5 / m.n >= 0.2;

/** The short version, for /api/health and the Watch alarm. */
export function endpointsSummary(now = Date.now()) {
  const five = sum(total, now, 5);
  const w = windowAt(now);
  return {
    calls5m: five.n,
    errors5m: five.e5,
    failing: [...routes.entries()]
      .filter(([, l]) => failing(sum(l, now, 15)))
      .map(([k]) => k)
      .slice(0, 5),
    // Trying passwords is worth waking someone for. Probes for other servers' files happen to every server
    // all day.
    guessing: [...w.who.values()].filter((x) => x.failed >= SUSPICIOUS.failed).length,
    probing: [...w.who.values()].filter((x) => x.probes >= SUSPICIOUS.probes).length,
  };
}

/** Everything, for the owner of the server (/api/health). */
export function endpointsReport(now = Date.now()) {
  const list = [...routes.entries()].map(([route, l]) => {
    const hour = sum(l, now, MINUTES);
    const five = sum(l, now, 5);
    return {
      route,
      calls: hour.n,
      errors: hour.e5,
      upstream: hour.up,
      waiting: hour.wait,
      refused: hour.e4,
      calls5m: five.n,
      errors5m: five.e5,
      p50: upTo(hour, 0.5),
      p95: upTo(hour, 0.95),
      failing: failing(sum(l, now, 15)),
    };
  });
  list.sort((a, b) => Number(b.failing) - Number(a.failing) || b.errors - a.errors || b.calls - a.calls);
  const from = Math.floor(now / MINUTE) - MINUTES + 1;
  const minutes = Array.from({ length: MINUTES }, (_, i) => {
    const m = total[(from + i) % MINUTES];
    return m && m.at === from + i ? { n: m.n, e5: m.e5 } : { n: 0, e5: 0 };
  });
  const w = windowAt(now);
  const signs = (x: Window | null) =>
    x
      ? { failed: x.failed, refused: x.refused, limited: x.limited, probes: x.probes }
      : { failed: 0, refused: 0, limited: 0, probes: 0 };
  const people = [...w.who.entries(), ...(last ? [...last.who.entries()] : [])]
    .filter(([, s]) => suspicious(s))
    .map(([id, s]) => ({ id, ...s }))
    .slice(0, 10);
  const hour = sum(total, now, MINUTES);
  return {
    hour: {
      calls: hour.n,
      errors: hour.e5,
      upstream: hour.up,
      waiting: hour.wait,
      refused: hour.e4,
      p50: upTo(hour, 0.5),
      p95: upTo(hour, 0.95),
    },
    minutes,
    routes: list.slice(0, 150),
    errors: [...errors.values()].sort((a, b) => b.last - a.last).slice(0, 50),
    security: { now: signs(w), before: signs(last), suspicious: people, limits: SUSPICIOUS },
  };
}

/** For tests. */
export function forgetEndpoints() {
  routes.clear();
  total.length = 0;
  errors.clear();
  win = { at: 0, failed: 0, refused: 0, limited: 0, probes: 0, who: new Map() };
  last = null;
  warned = 0;
}
