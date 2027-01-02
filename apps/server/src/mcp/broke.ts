import { resolve } from 'node:path';
import { config } from '../config';
import { TooBusy } from '../db/line';
import { HttpError } from '../lib/http';
import { newRef, noteError } from '../ops/endpoints';

/**
 * What an AI app is told when a tool breaks. The answer goes to somebody else's program, so it holds only
 * what we wrote for people. Everything the machine says itself (a file, the database, the network, a mistake
 * in our code) stays in this server's log, under the short code the person is given, as the dashboard does
 * (app.ts, onError).
 *
 * How the two are told apart: ours are plain `Error`s, or a class of ours that adds nothing. Whatever the
 * machine throws has a code (files, network, ClickHouse, Postgres) or a name of its own (TypeError,
 * SyntaxError, ZodError).
 */
const HOME = resolve(import.meta.dir, '../../../..');
const ours = (e: unknown): e is Error =>
  e instanceof Error &&
  e.name === 'Error' &&
  !('code' in e) &&
  !('errno' in e) &&
  ![HOME, config.dataDir].some((p) => e.message.includes(p));

export function brokeSays(tool: string, e: unknown): string {
  const slow = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
  if (e instanceof HttpError || e instanceof TooBusy || slow || ours(e))
    console.error('[mcp]', tool, (e as Error).message);
  if (e instanceof HttpError) return e.message;
  if (e instanceof TooBusy) return 'RankTape is busy for a moment. Try again in a few seconds.';
  if (ours(e)) return `Could not run ${tool}: ${e.message}`;
  if (slow) return `${tool} took too long to answer. Try it once more in a minute.`;
  const ref = newRef();
  noteError('TOOL', `/mcp/${tool}`, e, ref);
  console.error('[mcp]', ref, tool, e);
  return `Something went wrong in ${tool}. Try it once more in a minute. If it keeps happening, tell RankTape the code ${ref}.`;
}
