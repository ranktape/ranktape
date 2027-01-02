import { builderAsk, guideFor, stepsText, tagFor, type InstallGuide } from '@ranktape/shared/src/install-guides';

export type Helper = 'chatgpt' | 'claude' | 'lovable' | 'bolt' | 'cursor' | 'code' | 'other' | 'self';
type HelperKind = 'chat' | 'builder' | 'terminal' | 'any' | 'self';

/** [id, the name people know, its logo (null: a plain tile), what it can do] */
export const HELPERS: Array<{ id: Helper; name: string; logo: string | null; kind: HelperKind }> = [
  { id: 'chatgpt', name: 'ChatGPT', logo: 'ChatGPT', kind: 'chat' },
  { id: 'claude', name: 'Claude', logo: 'Claude', kind: 'chat' },
  { id: 'lovable', name: 'Lovable', logo: null, kind: 'builder' },
  { id: 'bolt', name: 'Bolt', logo: null, kind: 'builder' },
  { id: 'cursor', name: 'Grok Build', logo: 'Cursor', kind: 'terminal' },
  { id: 'code', name: 'Claude Code', logo: 'Claude', kind: 'terminal' },
  { id: 'other', name: 'Another AI', logo: null, kind: 'any' },
  { id: 'self', name: 'Myself', logo: null, kind: 'self' },
];

export const helperInfo = (h: Helper) => HELPERS.find((x) => x.id === h)!;

export function helperGuess(f: {
  platform?: string | null;
  agent?: string | null;
  agents?: Array<{ name: string; via: 'mcp' | 'cli' }>;
}): Helper | null {
  const named = f.agent ? { name: f.agent, via: 'cli' as const } : f.agents?.[0];
  if (named) {
    const n = named.name;
    if (/claude code/i.test(n)) return 'code';
    if (/cursor/i.test(n)) return 'cursor';
    if (/chatgpt/i.test(n) && named.via === 'mcp') return 'chatgpt';
    if (/claude/i.test(n)) return named.via === 'mcp' ? 'claude' : 'code';
    return 'other';
  }
  if (f.platform === 'lovable') return 'lovable';
  if (f.platform === 'bolt') return 'bolt';
  if (f.platform === 'replit') return 'other';
  return null;
}

export interface AskContext {
  domain: string;
  /** the site's tag, from the server */
  tag: string;
  /** the setup line for an AI with a terminal */
  line: string;
  /** the status line that waits for the first visit */
  statusLine: string;
  platform?: string | null;
  /** this RankTape's address, for downloads */
  app: string;
}

/** The chat-AI steps: a known platform's own steps, or a question first when we couldn't tell. */
function guideSteps(g: InstallGuide, c: AskContext): string {
  if (g.id === 'html' && c.platform !== 'html') {
    return 'First ask me what I built my site with (for example Lovable, Bolt, WordPress, Wix, Squarespace, Framer, Webflow, Shopify, or my own code) and where it is hosted. Then tell me exactly where that tool lets me paste code inside <head> on every page, and how I publish the change.';
  }
  return `My site is built with ${g.name === 'In your code' ? 'my own code' : g.name}. The steps there:\n${stepsText(g, c.domain)}`;
}

function whatToPaste(g: InstallGuide, c: AskContext): string {
  if (g.plugin) return `The plugin to upload: ${c.app}/downloads/ranktape-wordpress.zip`;
  if (g.builder) return `The request to paste into ${g.name}'s chat, exactly as written:\n\n${builderAsk(c.tag)}`;
  return `The tag, exactly as written:\n\n${tagFor(g.id, c.tag)}`;
}

const TEST =
  'When my site is published, I go back to RankTape and press "Send a test visit". It turns green when my visit arrives, or says what is wrong; if it says something, I will paste it here.';

/** For ChatGPT, Claude in a browser, Gemini: an AI that can't touch the site, so it guides the owner. */
export function chatAsk(c: AskContext): string {
  const g = guideFor(c.platform);
  return [
    `Help me add RankTape to my website, ${c.domain}. RankTape counts visitors; it needs one small tag on every page. I can't run commands, so guide me one step at a time, and wait for me after each step.`,
    guideSteps(g, c),
    whatToPaste(g, c),
    TEST,
  ].join('\n\n');
}

/**
 * For an AI with a terminal on the owner's computer: it does everything, the owner approves once and says yes
 * to deploy.
 */
export function terminalAsk(c: AskContext): string {
  return [
    `Set up RankTape analytics on ${c.domain}. Do each step yourself, and only stop for me where it says so.`,
    `1. In this project's folder, run:\n${c.line}\nIt shows a link. Give it to me straight away: I approve this computer there, once. If it stops with "Not approved yet", wait until I say I've approved, then run the same line again.`,
    '2. It puts the tag in the code. Show me what changed, ask me once whether to deploy, then deploy the way this project normally deploys.',
    `3. Then run:\n${c.statusLine}\nIt opens my site once in my browser, so the first visit shows. You're done when it says "Visits are arriving on ${c.domain}".`,
  ].join('\n\n');
}

/** For an AI we don't know: it does it itself if it can run commands, and guides the owner if it can't. */
export function anyAsk(c: AskContext): string {
  const g = guideFor(c.platform);
  return [
    `Set up RankTape analytics on ${c.domain}.`,
    `If you can run commands on my computer, in my website's folder, run:\n${c.line}\nIt shows a link: give it to me straight away so I can approve it, and run the same line again if it says "Not approved yet". It puts the tag in the code. Ask me once whether to deploy, deploy, then run:\n${c.statusLine}`,
    `If you can change my site's code yourself (like Lovable, Bolt or Replit do), ${builderAsk(c.tag).replace(/^Add/, 'add')}\nThen tell me to publish.`,
    `If you can do neither, guide me one step at a time instead. ${guideSteps(g, c)}\n\n${whatToPaste(g, c)}`,
    TEST,
  ].join('\n\n');
}

/** The words to hand this helper. */
export function askFor(h: Helper, c: AskContext): string {
  const kind = helperInfo(h).kind;
  if (kind === 'chat') return chatAsk(c);
  if (kind === 'terminal') return terminalAsk(c);
  if (kind === 'builder') return builderAsk(c.tag);
  return anyAsk(c);
}

export const localAddress = (domain: string): boolean =>
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$|\.(local|localhost|test)$/.test(domain);

// what is happening, in one sentence

export type TestState = 'idle' | 'waiting' | 'failed';

export interface NowFacts {
  domain: string;
  loaded: boolean;
  receiving: boolean;
  broken: boolean;
  blocked: boolean;
  onSite: boolean;
  local: boolean;
  /** the AI asking to connect, or connected and working ("Claude Code") */
  agent?: string | null;
  asking?: boolean;
  /** a step is still to deploy */
  deploy?: boolean;
  helper: Helper | null;
  test: TestState;
  platform?: string | null;
}

/** What the screen says under its title: what is happening, and what is next. Never a wait without its reason. */
export function nowLine(f: NowFacts): string {
  const site = f.domain;
  if (!f.loaded) return `Looking at ${site}…`;
  if (f.receiving && !f.broken) return 'Visits are arriving. Your dashboard fills up by itself.';
  if (f.broken) return `The tag left ${site}, so visits stopped. Put it back the same way, then publish.`;
  if (f.test === 'waiting') return `We opened ${site} in a new tab. Waiting a few seconds for your visit to arrive.`;
  if (f.test === 'failed') return "Your test visit didn't arrive. The reason is below.";
  if (f.blocked) return `${site} has a security header that blocks RankTape. Allow it, then publish again.`;
  if (f.local && !localAddress(site))
    return "This copy of RankTape runs only on this computer, so a live website can't reach it yet.";
  if (f.onSite) return `The tag is on ${site}. Send a test visit to see it work.`;
  if (f.asking && f.agent) return `${f.agent} is asking to connect. Approve it in the tab it opened.`;
  if (f.deploy) return `The tag is in your code. Publish or deploy your site, then send a test visit.`;
  if (f.agent) return `${f.agent} is putting the tag on ${site}. This page updates by itself.`;
  if (!f.helper) return `Who helps you build ${site}? Pick one and we'll show the fastest way.`;
  const g = guideFor(f.platform);
  switch (helperInfo(f.helper).kind) {
    case 'chat':
      return `${helperInfo(f.helper).name} can't change your site itself, so it walks you through it, one step at a time.`;
    case 'builder':
      return `Paste one request into ${helperInfo(f.helper).name}'s chat, then publish.`;
    case 'terminal':
      return `${helperInfo(f.helper).name} runs one line and does the rest. You approve once.`;
    case 'any':
      return 'Give your AI the request below. It does what it can and guides you through the rest.';
    default:
      return g.id === 'html'
        ? "Paste the tag in your site's <head>, then publish."
        : `Paste the tag in ${g.name} as the steps show, then publish.`;
  }
}

// why a test visit didn't arrive

export interface TestVisitResult {
  at: number;
  outcome: 'counted' | 'other_address' | 'excluded' | 'unwatched' | 'robot' | 'private' | 'wrong_site';
  host: string;
  path: string;
  named?: string;
}

export interface WhyFacts {
  domain: string;
  /** the live page as the server last read it; null when it couldn't be read (or the site is local) */
  page: { online: boolean; has_tag: boolean; platform: string | null; blocked: boolean } | null;
  /** where the tag loads from, for the security header fix */
  origin: string;
  local: boolean;
  /** the last test visit the server saw, if it came after the press */
  last: TestVisitResult | null;
}

/** How to put a change live, in the platform's own words. */
function publishWords(platform?: string | null): string {
  if (platform === 'lovable') return 'Press Publish in Lovable';
  if (platform === 'bolt') return 'In Bolt, open Publish and press Update';
  if (platform === 'wordpress') return 'Activate the plugin';
  if (platform === 'shopify' || platform === 'squarespace') return 'Save it';
  return 'Publish or deploy your site';
}

/**
 * Every reason the owner's test visit may not have counted, most likely first, each with its one fix. What
 * the server saw happen to the visit wins; otherwise what it read on the live page; otherwise what only the
 * browser knows.
 */
export function whyNoVisit(f: WhyFacts): string[] {
  const d = f.domain;
  const v = f.last;
  if (v && v.outcome !== 'counted') {
    switch (v.outcome) {
      case 'other_address':
        return [
          `Your visit came from ${v.host}, not ${d}. Only visits on ${d} count: open ${d} itself, or add ${v.host} in Settings → Website → What to count.`,
        ];
      case 'excluded':
        return [
          "Your visit arrived, but your own internet address is ignored in Settings → Website → What to count, so it isn't counted. Other people's visits are. Try from your phone's data to see it.",
        ];
      case 'unwatched':
        return [`Your visit arrived on ${v.path}, a part you chose not to watch.`];
      case 'robot':
        return ["That browser says it is automated, so its visit isn't counted. Open the link in your normal browser."];
      case 'private':
        return [`Your visit arrived on ${v.path}, a private area, which is never counted.`];
      case 'wrong_site':
        return [
          `The tag on ${d} is for ${v.named || 'another website'}. Copy the tag from this page again and replace it.`,
        ];
    }
  }
  if (f.local && !localAddress(d))
    return ["This copy of RankTape runs only on this computer, so your live website can't reach it."];
  const p = f.page;
  if (p && !p.online) return [`We couldn't open ${d}. Check that it opens in your browser.`];
  if (p?.blocked)
    return [
      `Your site's security header blocks RankTape. Allow ${f.origin} in script-src and connect-src, then publish again.`,
    ];
  if (p && !p.has_tag)
    return [`The tag isn't on the live ${d} yet. ${publishWords(p.platform)}, then send a test visit again.`];
  return [
    `The tag is on ${d}, but your browser didn't send the visit. An ad blocker or a strict privacy setting can stop it: try a private window, or your phone.`,
    `If the tab opened a different address, only visits on ${d} count.`,
  ];
}

/** How long the screen waits for a test visit before it says why not. */
export const TEST_WAIT_MS = 12_000;
