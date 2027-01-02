# How the numbers are worked out

Each part says the rule, shows it at work, names the file and its test, and says what it can't do.

The measurements come from one command. It makes up websites where the truth is known (whether a release changed anything, how many visits an AI sent, which visits were one robot), takes the real daily readers of 300 Wikipedia articles, hands both to the same code that judges yours, and ends with 1 when something promised here doesn't hold:

```bash
bun run claims             # half a minute, no database, nothing leaves your computer
bun run claims --seed 7    # other made-up websites, other days
```

Where a table gives two numbers, they are the lowest and the highest of twelve seeds. The figures are drawn by [`scripts/figures.ts`](../scripts/figures.ts) from that same code.

Made-up websites prove the arithmetic. They don't prove that every real website behaves like them. What they look like stands at the top of each `*.sim.ts` file, and if yours is different in a way that matters, that is worth [an issue](https://github.com/ranktape/ranktape/issues).

1. [Did this release help?](#did-this-release-help)
2. [What was said before](#what-was-said-before)
3. [Is yesterday out of the ordinary?](#is-yesterday-out-of-the-ordinary)
4. [The next two weeks](#the-next-two-weeks)
5. [Visits an AI sent that don't say so](#visits-an-ai-sent-that-dont-say-so)
6. [Where the clicks from Google went](#where-the-clicks-from-google-went)
7. [What if this page climbed?](#what-if-this-page-climbed)
8. [Robots that pass for people](#robots-that-pass-for-people)
9. [Did we lose any visits?](#did-we-lose-any-visits)
10. [Which visit brought this sale?](#which-visit-brought-this-sale)
11. [How big is this website?](#how-big-is-this-website)

## Did this release help?

A website with 50 visits a day moves more by itself than most releases move it. So the question isn't "is this week better than last week?" but "is this more than this website moves when nothing happens?"

<picture><source media="(prefers-color-scheme: dark)" srcset="images/one-release-dark.svg"><img src="images/one-release.svg" alt="One release, held against the same before-and-after taken on 147 days when nothing went live" width="760"></picture>

1. Take `y = ln(visits + ½)` for each day. For every day after the release and each same weekday in the four weeks before it, take the difference. The shift is the **median of all those differences** (Hodges and Lehmann, 1963). A day with ten times the visits moves it by one place in the line, not by its size.
2. Take the same number on **every earlier day when nothing went live**, up to a year back. That is how far this website wanders by chance, its own growth included.
3. `z = shift ÷ √(mean of the squares of those quiet shifts)`. It counts only past `2.3 + 1.7·√(56 ÷ quiet days)`: 4.7 with four weeks of quiet days, 3.0 with a year. Who knows less has to be surer.
4. Look once a day, from day 7 to day 28. The line is set for all 22 looks together, so looking every day is free. The first look past it is the answer, and it stays.

When the release says which pages it changed, `y` is `ln(those pages + ½) − ln(all other pages + ½)`. Google, the season and the weekday move both, and cancel.

| Releases that changed nothing, called better or worse | |
| --- | --- |
| this week beside last week, more than 10% apart | 55 to 59% |
| a t-test, 28 days before and after, looked at once | 11 to 15% |
| a t-test, looked at every day | 24 to 28% |
| **RankTape, looked at every day** | **1 to 3%** |

The t-test promises 5%. It misses that because days aren't independent: a good week stays good for a while.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/nothing-changed-dark.svg"><img src="images/nothing-changed.svg" alt="A hundred made-up releases that changed nothing. Called better or worse by this week beside last week: 55. By a t-test looked at every day: 26. By RankTape looked at every day: 1." width="760"></picture>

| Releases that did something, noticed within 28 days | |
| --- | --- |
| twice the visits | 98 to 99% |
| half as many again | 60 to 69% |
| a fifth more | 11 to 17% |

**On real days.** Websites we make up ourselves can flatter us. Wikimedia publishes how often every article is read on every day, with robots left out. We took 300 titles at even steps through its alphabetical list of about 10,000 vital articles, two years of each, picked five random days in every one, and asked as if something had gone live on them. The line above had been set before we had these numbers, and it wasn't moved for them.

| A random day, nothing released: said that something had changed | |
| --- | --- |
| this week beside last week, more than 10% apart | 29 to 32% |
| a t-test, 28 days before and after, looked at once | 46 to 49% |
| a t-test, looked at every day | 62 to 67% |
| **RankTape, looked at every day** | **3 to 5%** |

| With readers added from that day on: noticed by RankTape within 28 days | |
| --- | --- |
| twice the readers | 92 to 96% |
| half as many again | 74 to 77% |
| a fifth more | 21 to 26% |

Things do happen to articles, so not every yes in the first table has to be wrong, in any row. In the second one we multiplied the real numbers, which is a cleaner step than most releases make. The numbers are [in this repo](../scripts/fixtures/wikipedia/readers.tsv), and `bun scripts/wikipedia.ts` asks Wikimedia whether they are theirs.

**Against a better opponent.** A t-test is easy to beat. So we took the model a statistician would take: a level that wanders from day to day, a weekday pattern and noise, fitted by maximum likelihood to the days before, a year at most, and its forecast held against what came. CausalImpact does the same when it has no control series. On days made by that very model it is wrong 4 to 8 times in 100, as it should be. Looked at every day, like ours:

| | made-up websites | the articles |
| --- | --- | --- |
| nothing released, at its usual line of 1.96 standard errors: said that something had changed | 19 to 23% | 8 to 13% |
| the line at which it is wrong as seldom as RankTape | 3.3 to 3.8 | 2.3 to 3.0 |
| half as many visits again, noticed at that line | 54 to 76% | 62 to 76% |
| the same, noticed by RankTape | 62 to 68% | 73 to 79% |

So neither sees clearly more than the other. The difference is the line. The model needs another one for every kind of website, and nobody tells you which one yours needs. RankTape reads it off your own quiet days. If you know a model that does better, its place is [`scripts/lib/usual-ways.ts`](../scripts/lib/usual-ways.ts), and we would like to see it win.

**On your own website.** An article isn't a shop, so ask it about yours. It takes an export of Plausible, Umami, Fathom, Matomo or Google Analytics, or any file with a date and a number on each line, and puts the question to every single day: had something gone live then, who would have said that it changed something? It names the days on which something did. You know whether it is right.

```bash
bun run yours visits.csv
bun run yours visits.csv --released 2026-11-03,2026-12-01    # what came of these
```

**What it can't do.** Small changes on small websites stay invisible. It then says "too small to tell" and how big a change would have shown. The size on the day a release is noticed reads high: a true +50% shows as about +60% that day and +55% on day 28 (the winner's curse), so the size is worked out again every day and only the yes or no stays. And something else that happened on the very day of the release looks like the release.

[`grow/proof.ts`](../apps/server/src/grow/proof.ts) · [test](../apps/server/src/grow/proof.test.ts) · [the made-up websites](../apps/server/src/grow/proof.sim.ts)

## What was said before

If you look at ten numbers after a release, one of them went up. So you, or your agent, can lock **one** prediction when the release goes live: one measure, one direction, a smallest size, one page, and 7, 14 or 28 days. Medicine does the same with trials, for the same reason.

- The row can't be changed: a Postgres trigger refuses it. Each one carries the SHA-256 of what it says, its time, and the hash of the one before. The hash you get is your receipt.
- When the days are over it is graded *right*, *wrong* or *can't tell*, and nothing else that moved is counted in its favour.
- *Right* needs two things: it moved at least as much as you said, and further than that very number moves by itself. So the same sums are taken around every quiet day of the past year, `w = ln((after + s) ÷ (before + s))` with `s` half a day's worth, and the real one has to clear `1.65 + 0.6·√(56 ÷ quiet days)` times their root mean square. Money is held against money, not against visits: it swings far more.
- *Can't tell* is the answer when the search engine or AI it was about has not read the page again since the change. An answer can't come from a page nobody has read.

| "Up by at least 10% in 14 days", called right | |
| --- | --- |
| nothing had happened: visits from Google, from AI answers, money from sales | 3 to 5%, 2 to 5%, 2 to 4% |
| the release had doubled the visits: visits from Google | 95 to 97% |
| the same seen in the money, with 600 visits a day | 77 to 86% |
| the same with 60 visits a day | 15 to 24% |

**What it can't do.** A shop with ten sales a fortnight sells twenty in some fortnights, for no reason at all. A release that doubled its sales mostly gets *can't tell* there, and that is the truth.

[`grow/predictions.ts`](../apps/server/src/grow/predictions.ts) · [test](../apps/server/src/grow/predictions.test.ts) · who has read what since when: [`grow/seen.ts`](../apps/server/src/grow/seen.ts)

## Is yesterday out of the ordinary?

<picture><source media="(prefers-color-scheme: dark)" srcset="images/the-brain-dark.svg"><img src="images/the-brain.svg" alt="Guard, detect, diagnose, doubt, explain, verify" width="760"></picture>

**Detect.** At 20 visits a day, chance alone moves a day by 45%. So days are compared on a scale where their noise has a spread of one:

```
y = 2·√k · asinh( √( (visits + ⅜) ÷ k ) )
```

`k` says how much this website swings beyond pure chance. With `k → ∞` it becomes Anscombe's `2·√(visits + ⅜)` from 1948; for websites that swing wildly it bends into a logarithm. The normal day comes from the last eight weeks: a factor for each weekday, and means with the extremes cut off, so that last month's launch doesn't become this month's normal.

The spread isn't believed either. The last 120 days are played again, each judged only by the days before it, and the band is widened until the website's own past gives no more false alarms than it should. Yesterday is worth a word at three spreads, 25% and five visits. If a website's own past would have given more than two such days a month, the bar goes up until it wouldn't.

**Doubt.** Seven tests try to explain the change away: is the day complete, did the script run all day, are these robots, was Google rolling out an update, did a release go out, is it a single page, is it just the weekday or a holiday. A test that can't run says so and never counts as passed.

**Verify.** The sentence is made from the facts that are left. Then it is read again: every number, name and weekday in it has to be in the facts, and the word *because* is only allowed when the evidence has earned it. A sentence that fails isn't shown.

| | |
| --- | --- |
| false alarms for one website in a month, over visits, Google, AI and sales | 0.40 to 0.46 |
| the script broke for a day, 20 visits a day or more: noticed | 95 to 100% |
| three times the visits for a day, on a calm website: noticed | 98 to 100% |
| the same on a website that swings wildly | 9 to 26% |

**What it can't do.** That last line. Where three times the visits isn't rare, it mostly keeps quiet.

[`notice/`](../apps/server/src/notice): [`detect.ts`](../apps/server/src/notice/detect.ts), [`doubt.ts`](../apps/server/src/notice/doubt.ts), [`verify.ts`](../apps/server/src/notice/verify.ts) · [test](../apps/server/src/notice/detect.test.ts)

The numbers on the home screen also say whether they are usual: the range most of the last 28 comparable periods fell in (Tuesdays for a Tuesday). It is the 5th to the 95th percentile of what really happened, without a bell curve. An ordinary day still lands outside about one time in six, so it only ever says "high for a Tuesday". [`normal.ts`](../packages/shared/src/normal.ts)

## The next two weeks

<picture><source media="(prefers-color-scheme: dark)" srcset="images/forecast-dark.svg"><img src="images/forecast.svg" alt="A forecast of two weeks with its bands, and the days that came" width="760"></picture>

The middle line is the website's own week: each weekday's usual share, times the recent level, where a day counts half as much as the same day a week later. The bands come from the same method run from each of the last 91 days as if it were today. How far the real days fell from it, in the first week ahead and in the second, is the band (split conformal prediction). Nothing is assumed about the shape of the errors.

| | |
| --- | --- |
| the band that promises 80% held the real day | 78 to 80% |
| the band that promises 95% | 94 to 95% |
| its miss, beside the miss of "same day last week" | 76 to 80% of it |

The dashboard shows how often the bands have held on your own website.

**What it can't do.** See a launch coming. It knows your past, not your calendar.

[`forecast.ts`](../packages/shared/src/forecast.ts) · [test](../packages/shared/src/forecast.test.ts)

## Visits an AI sent that don't say so

Many people who press a link in an AI app arrive without a word about it, and every analytics tool files them under "Direct". But both halves leave a trace: when somebody asks, the assistant's reader opens your page that moment, and if they press the link, a person lands on the same page minutes later.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/hidden-ai-dark.svg"><img src="images/hidden-ai.svg" alt="Landings without a trail, in the minutes before and after an AI read the same page" width="760"></picture>

Count the landings without a trail in the minutes after each reading, and in the same minutes before it. Who came by chance is as likely on one side as on the other. Only people the answer sent are all on one. Neuroscience has used this since 1967 to tell whether one nerve cell makes another one fire (the cross-correlogram: Perkel, Gerstein and Moore).

- The noise is measured from day to day, and never taken smaller than chance.
- The same readings, moved by exactly one day, must show nothing. If they do, something else happens at that hour every day, and nothing is said.
- Some assistants answer from a page they kept. How many is known from the visits that do say "ChatGPT", and the estimate is scaled by that.
- No visit is moved. They stay "Direct" in every count, and the estimate stands beside it with its range.

| 200 hidden among 1,500 others, on 200 websites | |
| --- | --- |
| found them | 99 to 100% |
| its likely range held the true number | 99 to 100% |
| its estimate, on average | 195 to 202 |
| none were hidden, and it found some | 0.5 to 3.5% |
| none were hidden, but a post took off and people and AI came at once | 0% |

**What it can't do.** It assumes that hidden visits are read as often as the ones that say so. And it needs two weeks and twenty readings, so it needs to see the readers: through Vercel's logs, or a few lines on your server.

[`hidden.ts`](../packages/shared/src/hidden.ts) · [test](../packages/shared/src/hidden.test.ts)

## Where the clicks from Google went

"Clicks are down 36%" has a handful of possible reasons, and Search Console doesn't say which.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/where-clicks-went-dark.svg"><img src="images/where-clicks-went.svg" alt="2,521 clicks became 1,610: a page left Google, pages slipped, the same place was pressed less, fewer people searched" width="760"></picture>

For each search:

```
clicks = times shown × usual click rate of its place × how much it is pressed there
```

All three moved at once, so each gets its **Shapley value**: what it changed, averaged over every order they could have moved in. For a product of three there is a closed form, with no logarithm, so a search with no clicks on one side is no special case:

```
share of a = (a₁ − a₀) · ( (b₀c₀ + b₁c₁)/3 + (b₀c₁ + b₁c₀)/6 )
```

Pages that left Google's index are counted first, whole. Searches seen on one side only, and the ones Google keeps private, are the last line. So the lines add up to the change, to the click.

| | |
| --- | --- |
| the lines add up to the change | always |
| one thing was changed, and it is named as the main reason | 98 to 100% |
| nothing was changed, and it says so | 95 to 98% |

**What it can't do.** Say why Google moved a page. It never tries.

[`gsc/why.ts`](../apps/server/src/gsc/why.ts) · [test](../apps/server/src/gsc/why.test.ts)

## What if this page climbed?

Drag a search from place 8 to place 3 and see what it would bring. The click rates are the website's own, for places where it was shown at least 200 times, made never to rise as the place falls. A search that gets twice the usual clicks keeps doing so, less so if it has few. The range is how far real moves on this website fell from that guess. Places it never reached aren't offered.

| | |
| --- | --- |
| the range that promises 80% held what came | 82 to 83% |
| the same for climbs into the top three | 78 to 80% |

**What it can't do.** Know a place nobody on your website has had.

[`whatif.ts`](../packages/shared/src/whatif.ts) · [test](../packages/shared/src/whatif.test.ts)

## Robots that pass for people

**One at a time.** Signs add up, and a visitor is turned away at 100. No sign is enough alone, except a program found driving the browser: people do sit behind a VPN in a server farm, and some keep their clock on UTC.

| | |
| --- | --- |
| a program drives the browser | 100 |
| the address belongs to rented servers | 60 |
| the browser says one version in its line and another in its own list | 60 |
| the mouse moved in ten steps of exactly the same length | 60 |
| clock on UTC · no language · a Chrome three years old · a screen of 800 × 600 · a hit our script didn't number | 40 each |

**In crowds.** A robot that rents the home addresses of strangers passes all of that. So visits are judged once more, together, when they are over.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/one-robot-dark.svg"><img src="images/one-robot.svg" alt="Fourteen visits from nine countries within 36 seconds, among four weeks of visits" width="760"></picture>

How likely is this crowd if they are people, how likely if it is one robot? What people do is measured on the website's own visitors, so a website whose readers leave quickly isn't punished for it. They are set aside at 10,000 to 1, and only if at least 85% of the crowd left within four seconds without doing anything: in a crowd that is half people we would know that robots stand in it, but not which ones. Whoever stayed, pressed, typed, signed in or paid stays, whatever crowd they stand in. Nothing is deleted, and one press brings them back.

| | |
| --- | --- |
| one robot with fourteen names, all taken out | always |
| people taken for it, in every 10,000 | 0 to 1 |

**What it can't do.** Catch a robot that comes alone, from a home address, and behaves. A robot counted is the smaller wrong than a person thrown out.

[`ingest/posing.ts`](../apps/server/src/ingest/posing.ts) · [`robots/swarm.ts`](../apps/server/src/robots/swarm.ts) · [test](../apps/server/src/robots/swarm.test.ts)

## Did we lose any visits?

<picture><source media="(prefers-color-scheme: dark)" srcset="images/a-visit-dark.svg"><img src="images/a-visit.svg" alt="Script, door, queue, ClickHouse, with the disk behind the queue, and the ledger" width="760"></picture>

**The ledger** works like a bank's. For every website and hour, what arrived has to equal what was kept out (by reason), repeated, pinged and counted, and what was counted has to equal what is saved, waiting and lost. *Waiting* is counted where the rows really are, never worked out from the rest. What is left over has to be 0. Anything else is an alarm, `unbalanced` in [`/api/health`](troubleshooting.md#visits-dont-add-up): a visit went missing and nobody wrote it down. [`ingest/ledger.ts`](../apps/server/src/ingest/ledger.ts)

**The loss meter** counts what never reached the server. The script numbers the hits of a page load 1, 2, 3 …, so a gap is a hit that left the browser and didn't arrive. It is a floor: a load whose last hits were lost looks complete, and a blocked script says nothing at all. [`ingest/loss.ts`](../apps/server/src/ingest/loss.ts)

**Bad days.** A test plays whole days of 30,000 visits on a pretend clock, with the real queue, the real ledger and real files, while the database goes down, gets flaky, or takes a save and loses the answer, the disk fills up, and the server is restarted, killed, and killed in the middle of a write. The same seed gives the same day, so a day that finds a mistake finds it again until it is mended. Days 16, 99, 102 and 104 did, and stay in the test.

| | |
| --- | --- |
| days played | 600 |
| visits | 18 million |
| counted twice, or gone without being counted as lost | 0 |

**What it can't do.** Save what was only in the memory of a server that is killed. Those few visits are lost, and the count above says "counted as lost" because of them.

[`db/clickhouse.ts`](../apps/server/src/db/clickhouse.ts) · [`db/spool.ts`](../apps/server/src/db/spool.ts) · [`db/badday.test.ts`](../apps/server/src/db/badday.test.ts)

## Which visit brought this sale?

<picture><source media="(prefers-color-scheme: dark)" srcset="images/a-sale-dark.svg"><img src="images/a-sale.svg" alt="The ways a payment finds its visit, in the order they are tried" width="760"></picture>

Payment companies send the same message twice, sometimes both at the same moment. So every payment is stored once, by its own number, one delivery at a time, and a refund comes off the source that got the sale. A guess by time is only made when a single visit was there, it is marked "likely", and it is never passed on to the renewals.

What a sale, a refund, a renewal and revenue are stands once, in [`analytics/money.ts`](../apps/server/src/analytics/money.ts), and a test fails on any report that writes its own rule. A refund is a payment below zero, never an order, so a sum is always the money that stayed.

**What it can't do.** Know about a buyer who saw your post on a phone and paid on a laptop without signing in. That sale says "not tied to a visit".

[`revenue/attribution.ts`](../apps/server/src/revenue/attribution.ts) · [test](../apps/server/src/revenue/tie.test.ts)

## How big is this website?

**Domain Performance** is a scale for people, not for links:

```
DP = 10 · log₁₀( people who came by themselves in 28 days )
```

10 people are 10, 100 are 20, a million are 60, and three points more is twice as many, for a new website as for the biggest. People who came through an ad are left out, so it can't be bought. When it moves, each way in (search, AI, links, by name) gets its share of the points. Logarithms don't add up, so the points are shared out by the logarithmic mean of the two totals, the one weight with which the parts add up exactly (LMDI: Ang, 2004).

**What it can't do.** Say anything about a website nobody counts. It is counted, never guessed.

[`performance.ts`](../packages/engine/src/performance.ts) · [test](../packages/engine/src/performance.test.ts)

**Who links to it** comes from Common Crawl's public map of the web: about 126 million websites and 1.5 billion links. With `WEB_MAPS=1` it is kept on your own disk at five bytes a link, cut so that any website opens with a few small reads. What one link adds is arithmetic:

```
score = base + 0.85 · Σ ( their score ÷ how many websites they link to )
```

Worked out this way for 55,609 websites and their 1.2 million links, the score is the published one to six digits. So every point has a name, and what one more link would add can be worked out before you ask for it. [`linkmap/book.ts`](../apps/server/src/linkmap/book.ts)
