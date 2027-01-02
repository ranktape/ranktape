/**
 * Loaded before every test file (bunfig.toml). All test files share one process, so this is the one place
 * that decides where tests may write: a fresh in-memory Postgres, a ClickHouse address where nothing listens
 * (tests never touch real analytics), and no real email.
 */
import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SIGNUP_OPEN ??= '1';
process.env.NODE_ENV = 'test';
// Everything a test writes lies in one folder, and it goes when the last test is done.
const room = mkdtempSync(join(tmpdir(), 'rt-test-'));
process.env.TMPDIR = room;
process.env.DATA_DIR = mkdtempSync(join(room, 'data-'));
afterAll(() => rmSync(room, { recursive: true, force: true }));
process.env.CLICKHOUSE_URL = 'http://127.0.0.1:9';
process.env.DEMO_LOGIN = '1';
process.env.APP_URL = 'http://localhost:3300';
delete process.env.RESEND_API_KEY;
delete process.env.BACKUP_S3_URL;
// No real AI writes the brain's words in a test: a test that wants one passes a stand-in (notice/write.ts).
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TRUST_PROXY;

// A fresh in-memory Postgres for this run, with the same schema as production. TEST_DATABASE_URL runs the
// same tests on a real Postgres through the production driver instead: an empty database, never one holding
// real data.
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
else delete process.env.DATABASE_URL;
const { startDb } = await import('./src/db/start');
await startDb();
