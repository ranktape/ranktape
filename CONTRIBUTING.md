# Helping out

Bugs and ideas are welcome as issues. For anything bigger than a small fix, open an issue before you write the code.

```bash
bun install
bun run dev
```

Before you send a pull request:

```bash
bun run format
bun run typecheck
bun run test
```

- A fix comes with a test that fails without it.
- A number on the screen has one rule behind it. Look for that rule before you write a second one: `apps/server/src/analytics`.
- Every read of ClickHouse goes through `query()` in `apps/server/src/db/clickhouse.ts`.
- Nothing about a visitor is stored that could name them.

By sending a change you agree that it is published under the licence of this project, and that RankTape may also use it in RankTape Cloud.
