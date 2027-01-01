import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SIGNUP_OPEN ??= '1';
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-test-'));
process.env.CLICKHOUSE_URL = 'http://127.0.0.1:9';
process.env.DEMO_LOGIN = '1';
process.env.APP_URL = 'http://localhost:3300';
delete process.env.RESEND_API_KEY;
delete process.env.BACKUP_S3_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TRUST_PROXY;

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
else delete process.env.DATABASE_URL;
const { startDb } = await import('./src/db/start');
await startDb();
