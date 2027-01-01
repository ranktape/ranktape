=== RankTape: revenue-first analytics ===
Contributors: ranktape
Tags: analytics, woocommerce, attribution, privacy, live visitors
Requires at least: 6.3
Tested up to: 6.9
Requires PHP: 7.4
Stable tag: 0.6.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

See which pages, posts, links and AI assistants bring visitors who buy. Privacy-friendly, no cookies by default.

== Description ==

RankTape shows where your money comes from, not just your traffic:

* Visitors, sources and pages, including visits from ChatGPT, Perplexity, Gemini and other AI assistants.
* WooCommerce orders matched to the visit, link or campaign that brought them, refunds included.
* Where visitors hesitate, rage-click or leave, so you know what to fix first.
* An optional live widget that shows the real number of people on your site right now.
* Ask your own AI (Claude, ChatGPT, Cursor) about your data through RankTape's MCP server.

No cookies by default, no IP addresses stored, no cross-site tracking.

== External service ==

This plugin connects your site to RankTape (https://ranktape.com), a hosted analytics service, or to your own RankTape server if you set one.

* On every page it loads the RankTape tracker (`/js/omh.js`) and, if you turn it on, the live widget (`/js/live.js`) from that server.
* Visitors' browsers send page views and interactions to that server.
* When an AI or search bot (never a person) opens a page, your site tells that server which page, the bot's name and its address, so you can see who reads you.
* WooCommerce sends paid and refunded orders to that server through webhooks you connect in the plugin settings.

Terms of service: https://ranktape.com/terms
Privacy policy: https://ranktape.com/privacy

== Installation ==

1. Add your site in RankTape.
2. Install and activate this plugin, then open Settings → RankTape and check the domain.
3. For WooCommerce revenue: in RankTape open Revenue → WooCommerce, copy the webhook URL and secret into the plugin settings, and save. The plugin creates the webhooks for you.

== Frequently Asked Questions ==

= Do I need a cookie banner? =

Not for RankTape's default mode: it uses no cookies and stores no personal data. If you match WooCommerce orders, a session cookie with a random visit reference is set on your own domain; it contains no personal data and is removed when the browser closes. If you turn on "Recognise returning visitors", RankTape stores a random id in the browser, which may need consent in the EU and UK.

= Will my own visits be counted? =

Not while you are logged in as an administrator (you can change this).

= Does it work with the block checkout and HPOS? =

Yes. Both the classic and the block checkout are supported, and the plugin is compatible with WooCommerce High-Performance Order Storage.

== Changelog ==

= 0.6.0 =
* Adding your site to Google Search Console needs no file any more: the plugin shows Google the proof by itself.

= 0.5.0 =
* See ChatGPT, Claude, Perplexity and the search engines read your pages: which page, and when.

= 0.4.0 =
* New setting: own tracking domain. Stops most ad blockers hiding your visitors.

= 0.3.0 =
* First release: tracker, live widget, WooCommerce order matching and webhook setup.
