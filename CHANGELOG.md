# What changed

## 0.7.0

Easier to try, and easier to check.

**New**

- `./demo.sh`: a made-up shop with 90 days of visits on your own computer, open in a minute, gone with `./demo.sh off`.
- `bun run claims`: 22 claims about how well the engines judge, tried on websites where the truth is known. [How the numbers are worked out](docs/calculations.md) has the formula, the limits, the code and the test of each.
- A day of crashes, full disks and lost answers, played against the code that saves visits. It found four mistakes, which are mended, and the days that found them stay in the test.
- `./setup.sh` fetches a ready-made image for Intel and ARM servers, so nothing is built on yours. `--build` still builds it from your folder, and `RANKTAPE_VERSION` keeps you on one version.
- Pages on [security](docs/security.md), [troubleshooting](docs/troubleshooting.md), [every tool](docs/tools.md), [everything in it](docs/everything.md) and [the map of the code](docs/how-it-works.md). The code carries its comments now.
- On a phone, maps and charts keep their place when you look at another part of the screen and come back.

**Mended**

- "Delete this person's data" left their clicks and arrivals behind, and knew only their newest 50 IDs. It empties every table that names them now, and a test fails when a new table is forgotten.
- `/api/health` told a stranger everything when the proxy in front sent only `X-Real-IP`, as our own guide for nginx does.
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
