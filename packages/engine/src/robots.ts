export interface Robots {
  groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }>;
  sitemaps: string[];
  text: string;
}

export function parseRobots(text: string): Robots {
  const out: Robots = { groups: [], sitemaps: [], text };
  let current: Robots['groups'][number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] };
        out.groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (key === 'sitemap' && value) out.sitemaps.push(value);
      else if ((key === 'allow' || key === 'disallow') && current) {
        if (key === 'disallow' && !value) continue;
        current.rules.push({ allow: key === 'allow', path: value });
      }
    }
  }
  return out;
}

export function ruleMatches(rule: string, path: string): boolean {
  const toEnd = rule.endsWith('$');
  const parts = (toEnd ? rule.slice(0, -1) : rule).split('*');
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  if (parts.length === 1) return !toEnd || path.length === first.length;
  let at = first.length;
  for (let i = 1; i < parts.length - 1; i++) {
    const part = parts[i]!;
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts[parts.length - 1]!;
  if (toEnd) return path.length - last.length >= at && path.endsWith(last);
  return path.indexOf(last, at) >= 0;
}

function decide(groups: Robots['groups'], path: string): boolean {
  let best: { allow: boolean; path: string } | null = null;
  for (const g of groups) {
    for (const r of g.rules) {
      if (!ruleMatches(r.path, path)) continue;
      if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
  }
  return best ? best.allow : true;
}

export function allowed(robots: Robots, agent: string, path: string): boolean {
  const name = agent.toLowerCase();
  const named = robots.groups.filter((g) => g.agents.some((a) => a !== '*' && name.includes(a)));
  return decide(named.length ? named : robots.groups.filter((g) => g.agents.includes('*')), path);
}

export const TRAINING_LINE = '__usage_ai-training';

export function trainingWish(robots: Robots, path = '/'): 'yes' | 'no' | null {
  const groups = robots.groups.filter((g) => g.agents.includes(TRAINING_LINE));
  return groups.length ? (decide(groups, path) ? 'yes' : 'no') : null;
}

export function geminiDoor(robots: Robots | null, path = '/'): { door: 'open' | 'shut' | 'closing'; named: boolean } {
  if (!robots) return { door: 'open', named: false };
  const named = robots.groups.some((g) => g.agents.includes('google-extended'));
  if (!allowed(robots, 'Google-Extended', path)) return { door: 'shut', named };
  return { door: !named && trainingWish(robots, path) === 'no' ? 'closing' : 'open', named };
}

export const byCloudflare = (robots: Robots | null): boolean => /Cloudflare Managed/i.test(robots?.text ?? '');
