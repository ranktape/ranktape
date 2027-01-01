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
  'Allow: /map/',
  '',
].join('\n');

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
