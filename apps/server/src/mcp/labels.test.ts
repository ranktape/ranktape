import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { TOOL_WORDS } from '../grow/activity';
import { everyTool } from './listing';

createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const DESTROYS = [
  'disconnect_payment',
  'connect_payment',
  'set_tracking_domain',
  'save_product_profile',
  'set_watch_areas',
];

const OPEN_WORLD = [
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
  'check_tool_page',
  'check_google_now',
  'see_search',
  'open_spots',
  'test_payment',
  'connect_payment',
  'get_search_console',
  'connect_search_console',
  'get_found',
  'run_checks',
  'blind_test',
  'finish_growth_task',
  'get_watch_areas',
  'get_mentions',
  'get_name_domains',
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
