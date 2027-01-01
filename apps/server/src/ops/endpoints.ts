import { createHash, randomBytes } from 'node:crypto';

const MINUTE = 60_000;
const MINUTES = 60;
const BOUNDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];
const MAX_ROUTES = 400;
const MAX_ERRORS = 200;

interface Minute {
  at: number;
  n: number;
  e5: number;
  up: number;
  wait: number;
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

const SUSPICIOUS = { failed: 20, probes: 10, limited: 200 };
const suspicious = (s: Sign) =>
  s.failed >= SUSPICIOUS.failed || s.probes >= SUSPICIOUS.probes || s.limited >= SUSPICIOUS.limited;
let warned = 0;

function noteSign(status: number, path: string, ip: string, now: number) {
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

const onPurpose = new WeakSet<Request>();
export function waitingOnOwner(req: Request) {
  onPurpose.add(req);
}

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

const failing = (m: Minute) => m.n >= 10 && m.e5 / m.n >= 0.2;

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
    guessing: [...w.who.values()].filter((x) => x.failed >= SUSPICIOUS.failed).length,
    probing: [...w.who.values()].filter((x) => x.probes >= SUSPICIOUS.probes).length,
  };
}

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

export function forgetEndpoints() {
  routes.clear();
  total.length = 0;
  errors.clear();
  win = { at: 0, failed: 0, refused: 0, limited: 0, probes: 0, who: new Map() };
  last = null;
  warned = 0;
}
