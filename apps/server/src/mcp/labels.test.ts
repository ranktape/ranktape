import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { TOOL_WORDS } from '../grow/activity';
import { everyTool } from './listing';

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

/**
 * Tools that remove or replace something the owner set up. An AI client may ask the owner before calling
 * them.
 */
const DESTROYS = [
  'disconnect_payment',
  'connect_payment',
  'set_tracking_domain',
  'save_product_profile',
  'set_watch_areas',
];

/**
 * Tools that reach outside RankTape: they open web pages, ask search engines, or call Google or a payment
 * company. What comes back can be written by anyone, so an AI client should treat it with care (prompt
 * injection).
 */
const OPEN_WORLD = [
  // check runs the site test (it opens the site and search boxes); draft opens the top pages for a search.
  'check',
  'draft',
  'look_at_rivals',
  'check_checkout',
  'run_site_audit',
  'check_readiness',
  'check_private_page',
  'check_sources',
  'find_competitor_gaps',
  'start_site_research',
  'research_keywords',
  'get_page_brief',
  // opens one live page of the site
  'check_tool_page',
  // buys Google's results for one search through DataForSEO
  'check_google_now',
  // buys Google's page and ChatGPT's answer for one search
  'see_search',
  // asks Google's search box whether people type each search
  'open_spots',
  'test_payment',
  'connect_payment',
  'get_search_console',
  'connect_search_console',
  // opens the owner's site (its files, home page and DNS) and asks Google to prove and add it
  'get_found',
  'run_checks',
  // opens the page and the ones it is set among
  'blind_test',
  'finish_growth_task',
  'get_watch_areas',
  // starts name searches on Hacker News, Reddit, Bluesky, GitHub, Stack Overflow and Google, and returns
  // their text
  'get_mentions',
  // asks DNS and domain registries about the name on other endings, and opens those homepages
  'get_name_domains',
  // asks GitHub, npm, Bluesky, YouTube and other platforms about the name, and opens app-host pages
  'get_name_handles',
];

const listTools = async () => new Map((await everyTool()).map((t) => [t.name, t]));

describe('each AI tool says truthfully what it can do', () => {
  test("tools that remove or replace the owner's setup say so, and no reading tool claims to", async () => {
    const tools = await listTools();
    expect(tools.size).toBeGreaterThan(50);
    for (const name of DESTROYS) expect([name, tools.get(name)?.annotations?.destructiveHint]).toEqual([name, true]);
    for (const [name, t] of tools) {
      if (t.annotations?.readOnlyHint) expect([name, t.annotations.destructiveHint]).toEqual([name, false]);
      if (!DESTROYS.includes(name)) expect([name, t.annotations?.destructiveHint]).toEqual([name, false]);
    }
  });

  test('tools that reach the open web say so, and tools that read only our own data do not', async () => {
    const tools = await listTools();
    for (const name of OPEN_WORLD) expect([name, tools.get(name)?.annotations?.openWorldHint]).toEqual([name, true]);
    for (const [name, t] of tools)
      if (!OPEN_WORLD.includes(name)) expect([name, t.annotations?.openWorldHint]).toEqual([name, false]);
  });

  test("the owner reads what their AI did in plain words, never a tool's own title", async () => {
    const tools = await listTools();
    expect([...tools.keys()].filter((name) => !TOOL_WORDS[name])).toEqual([]);
    expect(Object.keys(TOOL_WORDS).filter((name) => !tools.has(name))).toEqual([]);
  });

  test('every name in these lists is a real tool, so a rename cannot quietly drop a label', async () => {
    const tools = await listTools();
    for (const name of [...DESTROYS, ...OPEN_WORLD]) expect([name, tools.has(name)]).toEqual([name, true]);
  });
});
