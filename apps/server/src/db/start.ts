import { loadLinks } from '../links/store';
import { loadRates } from '../revenue/fx';
import { loadSites } from './app';
import { openDb } from './sql';

/** Opens the app database (bringing its schema up to date), then fills the in-memory lookups every visit uses. */
export async function startDb(): Promise<void> {
  await openDb();
  await Promise.all([loadSites(), loadLinks(), loadRates()]);
}
