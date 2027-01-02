/**
 * Our robots.txt. Crawlers pick the longest rule that matches, so "Allow: /api/event" beats "Disallow:
 * /api/".
 */
export const ROBOTS = [
  'User-agent: *',
  'Allow: /api/event',
  'Allow: /api/bot',
  'Disallow: /api/',
  'Disallow: /oauth/',
  'Disallow: /l/',
  'Disallow: /w/',
  'Disallow: /mcp',
  'Allow: /verified/',
  'Allow: /pack/',
  // The page maps we keep for websites: search engines come here for them (getfound/map.ts).
  'Allow: /map/',
  '',
].join('\n');

/**
 * Whether a crawler that follows robots.txt the way Google does may fetch a path: the longest matching rule
 * wins, Allow on a tie.
 */
export function allowedBy(robots: string, path: string): boolean {
  let best = { len: -1, allow: true };
  for (const line of robots.split('\n')) {
    const m = /^(Allow|Disallow):\s*(\S*)/i.exec(line.trim());
    if (!m || !m[2] || !path.startsWith(m[2])) continue;
    const allow = m[1]!.toLowerCase() === 'allow';
    if (m[2].length > best.len || (m[2].length === best.len && allow)) best = { len: m[2].length, allow };
  }
  return best.allow;
}
