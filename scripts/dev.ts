/** `bun run dev`: both databases in Docker, the server and the dashboard, all started again when a file changes. */
const root = new URL('..', import.meta.url).pathname;
const run = (cmd: string[], cwd = root, env: Record<string, string> = {}) =>
  Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdio: ['inherit', 'inherit', 'inherit'] });

const databases = run(['docker', 'compose', '-f', 'docker-compose.dev.yml', 'up', '-d', '--wait']);
if (await databases.exited) process.exit(1);

const server = run(['bun', '--watch', 'src/index.ts'], `${root}apps/server`, {
  DATABASE_URL: 'postgres://ranktape:ranktape@127.0.0.1:5433/ranktape',
  CLICKHOUSE_URL: 'http://127.0.0.1:8123',
  CLICKHOUSE_DB: 'ranktape',
  CLICKHOUSE_USER: 'ranktape',
  CLICKHOUSE_PASSWORD: 'ranktape',
});
const dashboard = run(['bun', 'run', 'dev'], `${root}apps/dashboard`);

const stop = () => {
  server.kill();
  dashboard.kill();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
await Promise.race([server.exited, dashboard.exited]);
stop();
