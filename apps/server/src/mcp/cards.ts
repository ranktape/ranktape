import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ResourceTemplate, type CallToolResult, type McpServer } from '@modelcontextprotocol/server';

/**
 * RankTape's cards inside the chat, through MCP Apps. A tool names its card in `_meta.ui.resourceUri`; an AI
 * app that supports MCP Apps (Claude, ChatGPT, VS Code…) reads the card with resources/read and draws it in a
 * sandboxed frame next to the answer. Every other app ignores `_meta` and gets the same text as always: the
 * card reads that same text, plus a few extras sent in the result's `_meta`, which ChatGPT shows only to the
 * card, never to the AI (developers.openai.com/apps-sdk/reference, "Tool result fields").
 *
 * A card is one HTML page with its CSS and script inside it. It asks for no outside address (no `csp`
 * domains, so the host keeps `connect-src 'none'`, and the page's own policy says the same), and it writes
 * words and numbers only as text (cards/bridge.js). It talks only to the host: our tools, by name, when the
 * owner presses something; and a quiet note to the AI of what the owner is looking at.
 */

export const CARD_MIME = 'text/html;profile=mcp-app';
/** Where the extras for a card go in a tool's result. Hidden from the AI in ChatGPT; other apps don't read it. */
export const CARD_META = 'ranktape/card';

type CardId = 'pulse' | 'journey' | 'release' | 'launch' | 'guide';
interface CardDef {
  id: CardId;
  title: string;
  description: string;
  /** the tools whose answer it draws */
  tools: string[];
}

export const CARD_DEFS: CardDef[] = [
  {
    id: 'pulse',
    title: 'Pulse',
    description:
      'People and sales for the days asked, against the days before, with a line of each day. Press 7, 30 or 90 days to switch.',
    tools: ['get_overview'],
  },
  {
    id: 'journey',
    title: 'Your journey',
    description: 'Day 1 to Year 1: each milestone filled on the day the data first showed it, and the one next step.',
    tools: ['get_journey'],
  },
  {
    id: 'release',
    title: 'Release result',
    description:
      "What the latest release did: visits before and after, against how much the site's quiet days move, and the verdict in one sentence.",
    tools: ['get_change_results', 'prove'],
  },
  {
    id: 'launch',
    title: 'First hours',
    description:
      'The first two days of a release, live: visits against the same hours of the last 28 days, an AI that read the site, and the first sale. It can stay beside the chat.',
    tools: ['watch_release'],
  },
  {
    id: 'guide',
    title: 'How to',
    description:
      "How to do something in RankTape, one step at a time, on a picture of its real screen with a ring round what to press. A button opens the owner's own screen there.",
    tools: ['show_me_how'],
  },
];

const DIR = join(import.meta.dir, 'cards');
const part = (name: string) => readFileSync(join(DIR, name), 'utf8');

/**
 * The page's own rule, on top of the host's: no requests of any kind, no forms, no frames, no plugins,
 * pictures only from inside the page. Scripts and styles are left to the host, which may add its own small
 * helpers.
 */
const CARD_POLICY =
  "connect-src 'none'; img-src data:; media-src 'none'; font-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

function page(def: CardDef): string {
  const script = `(function () {\n${part('bridge.js')}\n${part(`${def.id}.js`)}\n})();`;
  // Text inside <script> or <style> ends at "</". Ours never has it; this keeps it that way if someone adds
  // one.
  if (/<\/|<!--/.test(script) || /<\//.test(part('card.css')))
    throw new Error(`The ${def.id} card has "</" or "<!--" in its script or style, which would end the tag early.`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CARD_POLICY}">
<title>${def.title} · RankTape</title>
<style>
${part('card.css')}
</style>
</head>
<body>
<main id="card" aria-label="${def.title}"></main>
<script>
${script}
</script>
</body>
</html>
`;
}

export interface Card extends CardDef {
  uri: string;
  html: string;
  /** bytes of the page as sent */
  bytes: number;
}

/**
 * Each card's address carries a short fingerprint of its page. Apps keep a card by its address (OpenAI:
 * "treat the resource URI as a cache key"), so a changed card gets a new address and no app shows an old card
 * with new numbers.
 */
export const CARDS: Card[] = CARD_DEFS.map((def) => {
  const html = page(def);
  const hash = createHash('sha256').update(html).digest('hex').slice(0, 10);
  return { ...def, uri: `ui://ranktape/${def.id}-${hash}.html`, html, bytes: Buffer.byteLength(html) };
});

const BY_TOOL = new Map(CARDS.flatMap((c) => c.tools.map((t) => [t, c] as const)));

/**
 * The `_meta` of a tool that only a card may call: an AI app leaves it out of the AI's own list and refuses
 * it when the AI tries (MCP Apps, "Visibility"). It is how a card looks again by itself without a tool the AI
 * could be drawn to.
 */
export const CARD_ONLY = { ui: { visibility: ['app'] } };

/** The `_meta` a tool carries when it has a card: the MCP Apps link, nothing else. */
export function cardMeta(tool: string): { ui: { resourceUri: string } } | undefined {
  const card = BY_TOOL.get(tool);
  return card ? { ui: { resourceUri: card.uri } } : undefined;
}

const EXTRA = Symbol('card extras');

/**
 * A tool's answer with extras that only its card draws. They sit under a symbol, which JSON.stringify never
 * writes, so the text every AI reads is exactly what it was without them.
 */
export function withCard<T extends object>(data: T, extra: Record<string, unknown>): T {
  Object.defineProperty(data, EXTRA, { value: extra, enumerable: false });
  return data;
}

const PICTURE = Symbol('picture');
/**
 * An answer with one picture (WebP, base64) an AI app can look at, or show. The text beside it stays the
 * same.
 */
export function withPicture<T extends object>(data: T, base64: string): T {
  Object.defineProperty(data, PICTURE, { value: base64, enumerable: false });
  return data;
}

/**
 * The most an answer may be. Claude takes about 150,000 characters of a tool's answer. Whatever an app does
 * with a longer one, the AI can't be sure it saw every row, so we cut it ourselves, between two rows, and say
 * so.
 */
export const MOST_CHARS = 140_000;

type Holder = Record<string | number, unknown>;

/** The one thing worth cutting: the heaviest long list, or, when no list is long, the heaviest text. */
function heaviest(root: Holder): { holder: Holder; key: string | number; path: string; size: number } | null {
  let list: ReturnType<typeof heaviest> = null;
  let text: ReturnType<typeof heaviest> = null;
  const look = (holder: Holder, key: string | number, path: string) => {
    const v = holder[key];
    if (typeof v === 'string') {
      if (v.length > 1000 && v.length > (text?.size ?? 0)) text = { holder, key, path, size: v.length };
    } else if (v && typeof v === 'object') {
      if (Array.isArray(v) && v.length >= 10) {
        const size = JSON.stringify(v).length;
        if (size > (list?.size ?? 0)) list = { holder, key, path, size };
      }
      for (const k of Object.keys(v)) look(v as Holder, k, Array.isArray(v) ? path : path ? `${path}.${k}` : k);
    }
  };
  look(root, 'answer', '');
  return list ?? text;
}

/** How many rows (or characters) stand at each place of an answer, all the lists at that place together. */
function lengths(data: unknown): Map<string, number> {
  const out = new Map<string, number>();
  const look = (v: unknown, path: string) => {
    if (typeof v === 'string' || Array.isArray(v)) out.set(path, (out.get(path) ?? 0) + v.length);
    if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v))
        if (!Array.isArray(v) || typeof x === 'object') look(x, Array.isArray(v) ? path : path ? `${path}.${k}` : k);
  };
  look(data, '');
  return out;
}

/**
 * An answer that fits: long lists keep their first rows, which are the ones that matter most, and it says
 * what was left out.
 */
export function fitted(data: unknown, most = MOST_CHARS): { text: string; left: string | null } {
  const whole = JSON.stringify(data ?? null);
  if (whole.length <= most) return { text: whole, left: null };
  const root: Holder = { answer: JSON.parse(whole) };
  const cut = new Map<string, 'list' | 'text'>();
  let text = whole;
  // Each round makes the heaviest thing smaller, by half at most, so many long lists end up about as long as
  // each other.
  for (let round = 0; round < 200 && text.length > most; round++) {
    const big = heaviest(root);
    if (!big) break;
    const v = big.holder[big.key] as string | unknown[];
    const share = Math.max(0.5, (1 - (text.length - most) / big.size) * 0.97);
    big.holder[big.key] = Array.isArray(v)
      ? v.slice(0, Math.max(5, Math.floor(v.length * share)))
      : v.slice(0, Math.max(500, Math.floor(v.length * share)));
    cut.set(big.path, Array.isArray(v) ? 'list' : 'text');
    text = JSON.stringify(root.answer);
  }
  const before = lengths(JSON.parse(whole));
  const now = lengths(root.answer);
  const n = (x = 0) => x.toLocaleString('en-US');
  const what = [...cut].map(
    ([path, kind]) =>
      `${path || 'the list'} has the first ${n(now.get(path))} of ${n(before.get(path))}${kind === 'text' ? ' characters' : ''}`,
  );
  return {
    text,
    left: `This answer was too long to send whole: ${what.join('; ')}. For the rest, ask for fewer days, one page or a smaller part.`,
  };
}

/**
 * The answer an AI app gets for a tool's data: the JSON text, and the card's extras in `_meta` when there are
 * any.
 */
export function answer(data: unknown, caution?: string): CallToolResult {
  const { text, left } = fitted(
    caution && data && typeof data === 'object' && !Array.isArray(data) ? { caution, ...data } : data,
  );
  const result: CallToolResult = {
    content: [{ type: 'text', text }, ...(left ? [{ type: 'text' as const, text: left }] : [])],
  };
  const extra = data && typeof data === 'object' ? (data as { [EXTRA]?: Record<string, unknown> })[EXTRA] : undefined;
  if (extra) result._meta = { [CARD_META]: extra };
  const picture = data && typeof data === 'object' ? (data as { [PICTURE]?: string })[PICTURE] : undefined;
  if (picture) result.content.push({ type: 'image', data: picture, mimeType: 'image/webp' });
  return result;
}

const resourceMeta = { ui: { prefersBorder: true } };

export function registerCards(server: McpServer): void {
  const contents = (c: Card) => ({
    contents: [{ uri: c.uri, mimeType: CARD_MIME, text: c.html, _meta: resourceMeta }],
  });
  for (const c of CARDS) {
    server.registerResource(
      `card_${c.id}`,
      c.uri,
      { title: c.title, description: c.description, mimeType: CARD_MIME, _meta: resourceMeta },
      async () => contents(c),
    );
  }
  // An app that kept a tool list from before the last change asks for an older fingerprint: it gets today's
  // card.
  server.registerResource(
    'card_earlier',
    new ResourceTemplate('ui://ranktape/{file}', { list: undefined }),
    {
      title: 'An earlier RankTape card',
      description: "Today's card, for an address from before it last changed",
      mimeType: CARD_MIME,
      _meta: resourceMeta,
    },
    async (uri) => {
      const id = /^ui:\/\/ranktape\/([a-z]+)-[0-9a-f]{10}\.html$/.exec(uri.href)?.[1];
      const card = CARDS.find((c) => c.id === id);
      if (!card) throw new Error(`There is no RankTape card at ${uri.href}.`);
      return contents(card);
    },
  );
}
