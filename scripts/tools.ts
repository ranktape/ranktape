#!/usr/bin/env bun
/**
 * The page that lists every tool an assistant can use over MCP (docs/tools.md), made from the server's own
 * list.
 *
 *   bun scripts/tools.ts            writes the page
 *   bun scripts/tools.ts --check    says whether the page still fits, and fails when it doesn't
 *
 * What each tool is for is written here by hand, in a line a person reads. That a tool exists, and whether it
 * only reads, comes from the server. A tool without a line here, or a line without a tool, stops the script.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PAGE = join(import.meta.dir, '../docs/tools.md');

/** It needs search data, which a server of one's own buys with an account at DataForSEO. */
const BOUGHT = ' (key)';

const GROUPS: Array<{ name: string; tools: Record<string, string> }> = [
  {
    name: 'The numbers',
    tools: {
      list_sites: 'Your websites, and which of them needs somebody today, and why.',
      get_overview:
        'Visitors, visits, time, sales and money for any dates, beside the period before. Also how many hits of robots were kept out.',
      get_timeseries: 'The same by hour or day, with your releases and notes on their days.',
      get_breakdown:
        'The top values of one thing: source, page, country, device, campaign, event, or a property of your own.',
      get_insights: 'What changed, and which sources or pages lose buyers, by the money in it.',
      get_live: 'Who is on the website right now, on which page, from where.',
      get_raw_data: 'Up to 5,000 rows of page views or clicks, to count something nobody thought of.',
      list_notes: 'What you wrote on the timeline.',
      add_note: 'Write on the timeline: "Changed the price to $19".',
    },
  },
  {
    name: 'People',
    tools: {
      list_visits:
        'Visits one by one, each with what it was in one word: bought, acted, stuck, unsure, close, explored, read, away, left.',
      get_visit: 'One visit from its first page to its last: clicks, scrolls, pauses, errors, the sale.',
      get_visitor: 'One person over all their visits, and what first brought them.',
      get_behavior: 'How many wanted to buy, hesitated or got angry, and on which pages.',
      get_stories: 'What people came to your three busiest pages for, and the strongest measured reason they leave.',
      get_pages_overview: 'Pages by views, and by how many visits ended there.',
      why_people_leave:
        'One page: people who met something slow, broken or confusing against people on the same page who did not.',
      get_page_clicks: 'Every element people pressed on a page, and how far down they read.',
      get_journeys: 'The ways people walk from a page, or to it.',
      run_funnel: 'How many reach each step. Without steps of yours it finds the way to the money by itself.',
      list_funnels: 'The funnels you saved.',
      get_goals: 'Your goals: how often each happens, and whether one stopped.',
      create_goal: 'Make a goal of an event or a page.',
      get_retention: 'How many of a week’s new people came back in the weeks after.',
    },
  },
  {
    name: 'Where they come from',
    tools: {
      get_sources:
        'Every platform, website and exact link that sent somebody, how each is known, and what "Direct" is made of.',
      get_posts:
        'The exact posts on Reddit, Hacker News, Bluesky, Lobsters or Stack Overflow, with how sure each match is.',
      get_people_attribution: 'New accounts and buyers one by one, with the post and the page that brought them.',
      get_mentions: 'Who says your name in public, with the sentence and the link.',
      suggest_link: 'The right tags for a link, from a sentence. Nothing is saved.',
      create_link: 'Make a tracked link.',
      list_links: 'Your tracked links: people, previews by robots, sales, and clicks that never arrived.',
      get_link: 'One link by minute, country and device.',
      get_campaigns: 'Each campaign, and what each way in brought. The parts add up to the whole.',
      start_campaign: 'Start one: a goal, a number, the ways in, the days.',
    },
  },
  {
    name: 'Money',
    tools: {
      get_revenue: 'New sales, renewals and refunds apart, by the source that earned them, and who pays again.',
      connect_payment:
        'Connect Stripe, Paddle, Lemon Squeezy, Polar, Dodo, Razorpay, Cashfree, Shopify or WooCommerce.',
      test_payment: 'Send one signed event through the real door and say whether it got in. Nothing is recorded.',
      disconnect_payment: 'Stop listening to one. Its past sales stay.',
    },
  },
  {
    name: 'Releases',
    tools: {
      ship: 'Before: what the pages you remove, move or rewrite bring today, and go, careful or stop. After: put the release on record.',
      mark_deploy: 'Put a release on record and open its main pages to see that none broke.',
      watch_release: 'The first two days beside the same hours of each of the last 28.',
      prove:
        'Every release of 90 days, judged after 7, 14 and 28: helped, hurt, no clear change, too early, or too small to tell.',
      get_change_results: 'The same with every number behind the verdict.',
      seen_it: 'Whether ChatGPT, Claude, Perplexity and Google have read the changed pages again, and when.',
    },
  },
  {
    name: 'Google',
    tools: {
      connect_search_console: 'Connect Search Console. The sign-in is yours to do.',
      get_search_console: 'Searches, pages, clicks and places, joined with visits and sales.',
      why_clicks_changed: 'A change in clicks split into reasons that add up to it exactly.',
      sift_searches: 'Long questions, buyers, seen and never clicked: say it in words instead of a regular expression.',
      pages_in_google: 'Which pages are in, which were dropped and after which release, and what stops the rest.',
      get_page_plan: 'Every page, the one reason it brings nobody, and its next move.',
      get_growth_plan: 'What is really going on in search, the biggest obstacle first.',
      get_rankings: `Your place for each search you follow, now and the look before${BOUGHT}.`,
      follow_keywords: `Follow a search${BOUGHT}.`,
      check_google_now: `Look one up this minute${BOUGHT}.`,
      get_found: 'Get a new website into Google and Bing, with every file to add.',
      send_search_console_data: 'For an agent that can read Search Console itself: hand over what it read.',
      send_page_status: 'Hand over what Google says about single pages.',
    },
  },
  {
    name: 'AI answers and AI robots',
    tools: {
      get_ai_search: 'Which AI robots read the website, and what the AI apps sent back.',
      get_ai_crawls:
        'Every read by an AI or a search engine: for a person asking now, for an index, or for training. Fakes are named.',
      get_ai_answers:
        'People who came from ChatGPT, Claude, Perplexity, Gemini and Google’s own answers, and whether they buy.',
      get_ai_shelf: `Who the AIs name for your buyers’ questions, day by day${BOUGHT}.`,
      get_ai_searches: `What ChatGPT searched before it answered, and whether it found you, picked you or knew you${BOUGHT}.`,
      watch_ai_question: `Have a question asked every week, or stop${BOUGHT}.`,
      log_ai_answer: 'Hand over an answer your agent really got.',
      blind_test: 'Your lines among those of other pages, names off, shuffled: whose does an AI use?',
      send_blind_answers: 'Hand in the answers and see the count.',
      check_readiness: 'Can a search engine or an AI read this page?',
      check_checkout: 'Walk the way of a shopping AI up to the payment, and say where it is stopped.',
    },
  },
  {
    name: 'What to do next',
    tools: {
      week: 'Eight questions about this week answered from your own numbers, and the one job worth doing.',
      next: 'One thing for today, with its steps and the first sign that it worked.',
      check: 'How easy the website is to find, out of 100, with each fix.',
      places: 'Where the website could be listed or named next, and that place’s own way in.',
      draft: 'Before a page is written: what the pages on top cover, and what yours lacks.',
      ask_expert:
        'The steps for one of 30 jobs, such as a move to a new domain or a fall in visitors, with the source of each.',
      get_rulebook:
        'The rule behind a piece of advice: how sure it is, where it stands, the exact words, when it was last seen there.',
      get_journey: 'How far the website has come, with the day of each first.',
      check_step: 'Is this step allowed where you want to take it? With the place’s own rule.',
    },
  },
  {
    name: 'What to write and build',
    tools: {
      open_spots: 'Searches people type and how many websites have made that page, counted in 2.4 billion addresses.',
      research_keywords: 'Every way people type an idea.',
      get_unanswered: 'Questions that no page standing there answers.',
      what_to_build: 'The small tools your own searches ask for.',
      see_search: `Google’s first page and ChatGPT’s answer for one search, side by side${BOUGHT}.`,
      get_page_brief: 'The brief for a page, in full.',
      interview: 'Up to ten questions only you can answer, each with the number that makes it worth asking.',
      save_answers: 'Keep your answers, so the next page can use them.',
      check_writing: 'Eleven tests of a draft, each with the line and the fix.',
      check_sources: 'Open each source a page leans on, and say what kind it is.',
      check_tool_page: 'Ten tests of a page that is meant to be a tool.',
      send_search_results: 'Hand over search results your agent found.',
      send_keyword_numbers: 'Hand over volumes from a tool of yours, with its name.',
    },
  },
  {
    name: 'Rivals and links',
    tools: {
      find_competitor_gaps: 'What several rivals have a page for and you don’t.',
      get_competitor_keywords: `Searches you or a rival are found for, and who stands where${BOUGHT}.`,
      save_competitor_keywords: 'Hand over a list from another tool.',
      look_at_rivals: 'Read rivals’ public pages up to the price, and compare.',
      get_link_map: 'Who links to them and not to you, in the public link map of 126 million websites.',
      get_domain:
        'How many people the domain brings by itself, how strong its links are, and which new link would help most.',
      rewind_website: 'What any website had when it was as old as yours.',
    },
  },
  {
    name: 'The site check',
    tools: {
      run_site_audit: 'Crawl the website.',
      get_site_audit: 'What is broken, by how much and by how many people it costs, with each fix.',
      get_site_test: 'The newest test: every check with its evidence.',
      start_site_research: 'Open every page, see what ranks, and look for the website on others.',
      run_checks: 'Look at everything again, and say what is left for the agent to look up.',
    },
  },
  {
    name: 'Setting up',
    tools: {
      add_site: 'Add a website.',
      get_setup_status: 'Is it counting? If not, exactly what is in the way.',
      report_setup_step: 'Show a finished step in your dashboard, or leave you the part only you can do.',
      show_me_how: 'Any screen or setting, step by step with pictures, and a ring around the button.',
      get_connections: 'What is connected, how much has arrived, and what went wrong.',
      connect_platform: 'Where to sign in to connect one.',
      get_tracking_domain: 'The address on your own domain that the script is served from.',
      set_tracking_domain: 'Choose it.',
      get_watch_areas: 'The parts behind your public pages, and whether they count.',
      set_watch_areas: 'Choose which of them count.',
      get_product_profile: 'What the website offers, part by part.',
      save_product_profile: 'Write that down, so every other tool knows it.',
      list_alerts: 'Your alerts and what they sent.',
      create_alert: 'Make one. A new address waits for your yes.',
    },
  },
  {
    name: 'Keeping it yours',
    tools: {
      private_pages: 'Pages only you should open, and who did.',
      check_private_page: 'Try one of them as a stranger would.',
      get_site_copies: 'Your pages at other addresses.',
      get_name_domains: 'Your name on some 60 endings: yours, taken, for sale or free.',
      get_name_handles: 'Your name on GitHub, npm, Docker Hub and others.',
    },
  },
  {
    name: 'Working together',
    tools: {
      get_my_growth_tasks: 'Jobs you handed over from the dashboard.',
      finish_growth_task: 'Report one done. A link it claims is opened and looked at.',
      start_agent_run: 'Let you watch the work in your dashboard.',
      log_agent_step: 'One line of it. The answer carries what you wrote back.',
      end_agent_run: 'The work is over, and this is what changed.',
      make_client_report: 'A month on one page for a client: the numbers are frozen, the words are yours.',
    },
  },
];

interface Tool {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  _meta?: { ui?: { visibility?: string[] } };
}

process.env.DATA_DIR ||= mkdtempSync(join(tmpdir(), 'tools-'));
const { createApp } = await import('../apps/server/src/app');
const { everyTool } = await import('../apps/server/src/mcp/listing');
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
// A few are only for the cards in a chat, and no assistant is shown them.
const real = new Map(((await everyTool()) as Tool[]).filter((t) => !t._meta?.ui?.visibility).map((t) => [t.name, t]));

const written = GROUPS.flatMap((g) => Object.keys(g.tools));
const wrong = [
  ...[...real.keys()].filter((n) => !written.includes(n)).map((n) => `${n} has no line in scripts/tools.ts`),
  ...written.filter((n) => !real.has(n)).map((n) => `${n} is in scripts/tools.ts and not in the server`),
  ...written.filter((n, i) => written.indexOf(n) !== i).map((n) => `${n} is in scripts/tools.ts twice`),
];
if (wrong.length) {
  console.error(wrong.join('\n'));
  process.exit(1);
}

const may = (t: Tool) => (t.annotations?.readOnlyHint ? '' : t.annotations?.destructiveHint ? 'replaces' : 'writes');
const reads = [...real.values()].filter((t) => t.annotations?.readOnlyHint).length;
const page = `# ${real.size} tools for your agent

They are on your server, at \`/mcp\`. Settings → Connect AI shows how to connect Claude Code, Claude, Cursor, Codex and others.

${reads} of them can only read. **writes** keeps something new in RankTape, and **replaces** may overwrite or remove what was there. None of them touches your website's code or deploys anything: your agent does that, with your yes. What a key can and can't do is in [security](security.md).

An agent isn't shown all of this at once, because it picks badly from a long list. It sees at most 25 by name: the everyday ones, and every tool that can replace or remove something. The rest stand behind \`find_tools\` and four doors, one for each kind of work (reads; reads and opens the web; writes; writes and opens the web), so an app that asks you before a change still asks.

**(key)** marks what needs search data: on your own server that is an account of yours at DataForSEO, and a budget you set.

${GROUPS.map(
  (g) =>
    `## ${g.name}\n\n| | | |\n| --- | --- | --- |\n${Object.entries(g.tools)
      .map(([n, line]) => `| \`${n}\` | ${line} | ${may(real.get(n)!)} |`)
      .join('\n')}`,
).join('\n\n')}

This page is made by \`bun scripts/tools.ts\`, and CI fails when it no longer fits the server.
`;

if (process.argv.includes('--check')) {
  const fits = readFileSync(PAGE, 'utf8') === page;
  console.log(
    fits ? `docs/tools.md fits: ${real.size} tools.` : 'docs/tools.md is out of date. Run: bun scripts/tools.ts',
  );
  process.exit(fits ? 0 : 1);
}
writeFileSync(PAGE, page);
console.log(`${real.size} tools written to docs/tools.md`);
process.exit(0);
