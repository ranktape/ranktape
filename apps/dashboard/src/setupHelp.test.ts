import { describe, expect, test } from 'bun:test';
import {
  anyAsk,
  askFor,
  chatAsk,
  helperGuess,
  HELPERS,
  localAddress,
  nowLine,
  terminalAsk,
  whyNoVisit,
  type AskContext,
  type NowFacts,
  type WhyFacts,
} from './setupHelp';

const TAG = '<script defer src="https://rt.example.com/js/rt.js" data-site="clipfen.com"></script>';
const LINE = 'npx --yes --prefer-offline https://rt.example.com/cli/ranktape-0123abcd99.tgz setup clipfen.com';
const ctx = (platform: string | null = null): AskContext => ({
  domain: 'clipfen.com',
  tag: TAG,
  line: LINE,
  statusLine:
    'npx --yes --prefer-offline https://rt.example.com/cli/ranktape-0123abcd99.tgz status clipfen.com --wait 90',
  platform,
  app: 'https://rt.example.com',
});

describe('what ChatGPT (or Claude in a browser) is handed', () => {
  // The friend stuck for 30 minutes was handed a terminal line for ChatGPT, which can't run one on their
  // computer.
  test('never a command to run: a chat AI can only guide', () => {
    for (const p of [null, 'lovable', 'bolt', 'wordpress', 'webflow', 'nextjs']) {
      const ask = chatAsk(ctx(p));
      expect(ask).not.toContain('npx');
      expect(ask).toContain("I can't run commands");
      expect(ask).toContain('one step at a time');
    }
  });

  test('a site we know: its own steps and what to paste, nothing to work out', () => {
    const lovable = chatAsk(ctx('lovable'));
    expect(lovable).toContain('built with Lovable');
    expect(lovable).toContain("paste it into Lovable's chat");
    expect(lovable).toContain('Press Publish');
    expect(lovable).toContain(TAG);
    const wp = chatAsk(ctx('wordpress'));
    expect(wp).toContain('https://rt.example.com/downloads/ranktape-wordpress.zip');
    expect(wp).not.toContain(TAG);
    expect(chatAsk(ctx('webflow'))).toContain('Site settings → Custom code');
  });

  test("a site we couldn't read: it asks what the site is built with first", () => {
    const ask = chatAsk(ctx(null));
    expect(ask).toContain('First ask me what I built my site with');
    expect(ask).toContain(TAG);
  });

  test('it ends at our own test, so the owner knows when it worked', () => {
    expect(chatAsk(ctx('bolt'))).toContain('Send a test visit');
  });
});

describe('what an AI with a terminal is handed', () => {
  test('the line, what to do with the approval link, and when it is done', () => {
    const ask = terminalAsk(ctx());
    expect(ask).toContain(LINE);
    expect(ask).toContain('Give it to me straight away');
    expect(ask).toContain('Not approved yet');
    expect(ask).toContain('status clipfen.com --wait 90');
    expect(ask).toContain('Visits are arriving on clipfen.com');
  });

  test('an unknown AI gets all three ways and picks the one it can do', () => {
    const ask = anyAsk(ctx('lovable'));
    expect(ask).toContain(LINE);
    expect(ask).toContain(TAG);
    expect(ask).toContain('guide me one step at a time');
  });

  test('each helper gets its own kind of request', () => {
    expect(askFor('chatgpt', ctx())).toBe(chatAsk(ctx()));
    expect(askFor('code', ctx())).toBe(terminalAsk(ctx()));
    expect(askFor('lovable', ctx())).not.toContain('npx');
    expect(askFor('lovable', ctx())).toContain(TAG);
    expect(HELPERS.find((h) => h.id === 'chatgpt')!.kind).toBe('chat');
  });
});

describe('who helps, when we can tell without asking', () => {
  test.each([
    [{ agent: 'Claude Code' }, 'code'],
    [{ agent: 'Cursor' }, 'cursor'],
    [{ agents: [{ name: 'ChatGPT', via: 'mcp' as const }] }, 'chatgpt'],
    [{ agents: [{ name: 'Claude', via: 'mcp' as const }] }, 'claude'],
    [{ agents: [{ name: 'claude', via: 'cli' as const }] }, 'code'],
    [{ platform: 'lovable' }, 'lovable'],
    [{ platform: 'bolt' }, 'bolt'],
    [{ platform: 'replit' }, 'other'],
  ])('%o → %s', (facts, want) => {
    expect(helperGuess(facts)).toBe(want as never);
  });

  test("a plain website: we ask, we don't guess", () => {
    expect(helperGuess({ platform: 'html' })).toBeNull();
    expect(helperGuess({ platform: 'webflow' })).toBeNull();
    expect(helperGuess({})).toBeNull();
  });
});

describe('the one sentence under the title', () => {
  const base: NowFacts = {
    domain: 'clipfen.com',
    loaded: true,
    receiving: false,
    broken: false,
    blocked: false,
    onSite: false,
    local: false,
    helper: null,
    test: 'idle',
  };

  test('says what is happening and what is next, in every state', () => {
    const states: Array<[Partial<NowFacts>, string]> = [
      [{ loaded: false }, 'Looking at clipfen.com'],
      [{ receiving: true }, 'Visits are arriving'],
      [{ broken: true }, 'The tag left clipfen.com'],
      [{ test: 'waiting' }, 'Waiting a few seconds for your visit'],
      [{ test: 'failed' }, 'The reason is below'],
      [{ blocked: true }, 'security header'],
      [{ local: true }, 'runs only on this computer'],
      [{ onSite: true }, 'Send a test visit'],
      [{ agent: 'Claude Code', asking: true }, 'Claude Code is asking to connect'],
      [{ deploy: true }, 'Publish or deploy your site'],
      [{ agent: 'Claude Code' }, 'Claude Code is putting the tag on clipfen.com'],
      [{}, 'Who helps you build clipfen.com?'],
      [{ helper: 'chatgpt' }, "ChatGPT can't change your site itself"],
      [{ helper: 'lovable' }, "Paste one request into Lovable's chat"],
      [{ helper: 'code' }, 'Claude Code runs one line'],
      [{ helper: 'other' }, 'Give your AI the request below'],
      [{ helper: 'self', platform: 'webflow' }, 'Paste the tag in Webflow'],
    ];
    for (const [facts, words] of states) {
      const said = nowLine({ ...base, ...facts });
      expect(said).toContain(words);
      expect(said.split(/(?<=[.?])\s/).length).toBeLessThanOrEqual(2);
    }
  });

  test('a website on this computer is never told it is out of reach', () => {
    expect(localAddress('localhost')).toBe(true);
    expect(localAddress('shop.local')).toBe(true);
    expect(localAddress('clipfen.com')).toBe(false);
    expect(nowLine({ ...base, domain: 'localhost', local: true })).not.toContain('runs only on this computer');
  });
});

describe("why a test visit didn't arrive", () => {
  const base: WhyFacts = {
    domain: 'clipfen.com',
    page: { online: true, has_tag: true, platform: null, blocked: false },
    origin: 'https://rt.example.com',
    local: false,
    last: null,
  };

  test('what the server saw happen wins over any guess', () => {
    const said = whyNoVisit({
      ...base,
      last: { at: 1, outcome: 'other_address', host: 'id-preview.lovable.app', path: '/' },
    });
    expect(said).toEqual([expect.stringContaining('id-preview.lovable.app')]);
    expect(whyNoVisit({ ...base, last: { at: 1, outcome: 'excluded', host: 'clipfen.com', path: '/' } })[0]).toContain(
      'ignored',
    );
    expect(
      whyNoVisit({
        ...base,
        last: { at: 1, outcome: 'wrong_site', host: 'clipfen.com', path: '/', named: 'other.com' },
      })[0],
    ).toContain('other.com');
  });

  test('then what the live page shows, with the fix in its platform words', () => {
    expect(whyNoVisit({ ...base, page: { ...base.page!, online: false } })[0]).toContain("couldn't open clipfen.com");
    expect(whyNoVisit({ ...base, page: { ...base.page!, blocked: true } })[0]).toContain('https://rt.example.com');
    expect(whyNoVisit({ ...base, page: { ...base.page!, has_tag: false, platform: 'lovable' } })[0]).toContain(
      'Press Publish in Lovable',
    );
    expect(whyNoVisit({ ...base, page: { ...base.page!, has_tag: false, platform: 'bolt' } })[0]).toContain(
      'press Update',
    );
  });

  test('and when everything looks right, what only the browser knows', () => {
    const said = whyNoVisit(base);
    expect(said[0]).toContain('ad blocker');
    expect(said[1]).toContain('only visits on clipfen.com count');
  });

  test('a copy on this computer says so, unless the website is on this computer too', () => {
    expect(whyNoVisit({ ...base, local: true })[0]).toContain('only on this computer');
    expect(whyNoVisit({ ...base, domain: 'localhost', local: true })[0]).not.toContain('only on this computer');
  });
});
