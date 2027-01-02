# What changed

## Next

- `bun run claims` holds the answer about a release against a stronger opponent than a t-test: a structural time-series model. [Neither sees clearly more](docs/calculations.md#did-this-release-help); the page says where each is better.

## 0.7.0

Easier to try, and easier to check.

**New**

- `./demo.sh`: a made-up shop with 90 days of visits, and people walking through it, on your own computer. Gone with `./demo.sh off`.
- `bun run claims`: 30 claims about how well the engines judge, tried on made-up websites where the truth is known, and on the real daily readers of 300 Wikipedia articles. [How the numbers are worked out](docs/calculations.md) has the formula, the limits, the code and the test of each.
- `bun run yours visits.csv`: "did this release help?", asked of every day of your own website, from an export of Plausible, Umami, Fathom, Matomo or Google Analytics, or any file with a date and a number on each line. It names the days on which something changed. Nothing to install on a server, and nothing leaves your computer.
- A day of crashes, full disks and lost answers, played against the code that saves visits. It found four mistakes, which are mended, and the days that found them stay in the test.
- `./setup.sh` fetches a ready-made image for Intel and ARM servers, so nothing is built on yours. It is about 125 MB to download. `--build` still builds it from your folder, and `RANKTAPE_VERSION` keeps you on one version.
- Pages on [security](docs/security.md), [troubleshooting](docs/troubleshooting.md), [every tool](docs/tools.md), [everything in it](docs/everything.md) and [the map of the code](docs/how-it-works.md). The code carries its comments now.
- On a phone, maps and charts keep their place when you look at another part of the screen and come back.

**Mended**

- "Delete this person's data" left their clicks and arrivals behind, and knew only their newest 50 IDs. It empties every table that names them now, and a test fails when a new table is forgotten.
- `/api/health` told a stranger everything when the proxy in front sent only `X-Real-IP`, as our own guide for nginx does.
- A locked prediction about money was held against how far *visits* swing. Money swings far more, so on small shops it came out "right" in up to 17 of 100 cases where nothing had happened. Each number is held against itself now: 2 to 4 of 100.
- A release that was clearly noticed on day 7 could say "too small to tell" on day 14, on websites younger than about three months.
- `WEB_MAPS=1` could not work: two programs it needs were missing.
- GitHub could not be connected on a server of one's own: the app asked for a name that was taken, in an account that was ours.
- A busy first second could leave the dashboard blank.

**When you update**

- Everyone signs in once more, and in attribution mode a returning visitor starts with a new ID. The names of both have changed.
- What 0.6.0 locked stays locked: its recordings, and the names and emails of signed-in people it has seen so far. Names come back with each person's next visit. The words that go into a lock have changed this once, so that a website can move to RankTape Cloud and back with everything readable, and a test holds them still from now on.
- Teammates who open recordings with a passkey paste the key once more.
- A script that was pinned to one exact file has a new address: take its line from Settings → Install → More again.

## 0.6.0

The first open release: the whole product that runs [RankTape Cloud](https://ranktape.com), on a server of your own.

- Visitors, sources, sales, funnels, journeys, retention, recordings, alerts and a live globe
- Google Search Console, AI answers and AI robots, a site check and keywords
- Rivals: three searches worth your time, what each would bring you, and what came of the ones you took on
- An MCP server for your own AI
- `./setup.sh`, `./update.sh`, `./backup.sh` and `./restore.sh`
- A website moves to RankTape Cloud and back with everything it has
