export function hidesFromGoogle(directives: string): boolean {
  let forGoogle = true;
  const said = directives
    .slice(0, 4000)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?: ?/g, ':')
    .replace(/(?:max-[a-z-]+|unavailable_after):[^ ,]*/g, ' ');
  for (const part of said.split(/[ ,]+/)) {
    const named = /^([a-z*][\w*-]*):(.*)$/.exec(part);
    if (named) forGoogle = ['googlebot', 'robots', '*'].includes(named[1]!);
    const word = named ? named[2] : part;
    if (forGoogle && (word === 'noindex' || word === 'none')) return true;
  }
  return false;
}

const NAME = /[\s"'/]name\s*=\s*["']?\s*(?:robots|googlebot)\s*["'\s/>]/i;
const CONTENT = /[\s"'/]content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

export function robotsWords(html: string): string {
  const out: string[] = [];
  const next = /<!--|<script(?=[\s/>])|<meta(?=[\s/>])/gi;
  for (let m = next.exec(html); m; m = next.exec(html)) {
    const what = m[0].toLowerCase();
    if (what !== '<meta') {
      const end =
        what === '<!--' ? html.indexOf('-->', m.index + 4) : html.slice(m.index).search(/<\/script/i) + m.index;
      if (end <= m.index) break;
      next.lastIndex = end + 1;
      continue;
    }
    const tag = html.slice(m.index, m.index + 1200).split('>', 1)[0] + '>';
    if (!NAME.test(tag)) continue;
    const c = CONTENT.exec(tag);
    if (c) out.push(c[1] ?? c[2] ?? c[3] ?? '');
  }
  return out.join(' ');
}

export const pageHides = (html: string, headers: Headers): boolean =>
  hidesFromGoogle(headers.get('x-robots-tag') ?? '') || hidesFromGoogle(robotsWords(html));
