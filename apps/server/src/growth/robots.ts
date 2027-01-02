import { ruleMatches } from '@ranktape/engine';

/**
 * Minimal robots.txt reader (Google/RFC 9309 style): find the group for a bot, then apply the longest
 * matching Allow/Disallow rule for a path.
 */
interface Group {
  agents: string[];
  rules: Array<{ allow: boolean; path: string }>;
}

export function parseRobots(text: string): { groups: Group[]; sitemaps: string[] } {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else if (key === 'sitemap') {
      sitemaps.push(value);
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return { groups, sitemaps };
}

/**
 * A rule is a line from somebody else's website: matched as plain text and stars, never as a regular
 * expression.
 */
const matches = (rulePath: string, path: string): boolean => Boolean(rulePath) && ruleMatches(rulePath, path);

/** Is `path` allowed for the bot with this user-agent token? */
export function isAllowed(robots: ReturnType<typeof parseRobots>, botToken: string, path = '/'): boolean {
  const token = botToken.toLowerCase();
  const specific = robots.groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
  const groups = specific.length ? specific : robots.groups.filter((g) => g.agents.includes('*'));
  const rules = groups.flatMap((g) => g.rules).filter((r) => (r.path === '' ? false : matches(r.path, path)));
  if (!rules.length) return true;
  // Longest match wins; on a tie, Allow wins.
  rules.sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return rules[0]!.allow;
}
