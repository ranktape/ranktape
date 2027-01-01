# DataForSEO's documented example answers (verbatim)

Copied from DataForSEO's public API docs on 22 Dec 2026, unchanged. No paid call was made.

- `chatgpt-task-get.docs.json`: the example answer on
  https://docs.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/
  It holds `fan_out_queries` (strings: the searches ChatGPT ran), `search_results` (type `chatgpt_search_result`:
  url, domain, title, description, breadcrumb; "all web search outputs the model retrieved when looking up
  information, including duplicates and unused entries"; no rank field, so the order is the position) and `sources`
  (type `chat_gpt_source`: "the sources the model actually cited or relied on in its final answer").
  Note: in this example the cited Wikipedia pages are not in `search_results`, and URLs carry `?utm_source=chatgpt.com`.
- `gemini-task-get.docs.json`: the example answer on
  https://docs.dataforseo.com/v3/ai_optimization/gemini/llm_scraper/task_get/advanced/
  It has `sources` only: no `fan_out_queries`, no `search_results`.

Google AI Mode (https://docs.dataforseo.com/v3/serp/google/ai_mode/task_get/advanced/) documents only
`ai_overview_reference` items (cited pages), no searches; its example JSON on the docs page does not parse, so it is
not copied here.
