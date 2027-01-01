import { loadLinks } from '../links/store';
import { loadRates } from '../revenue/fx';
import { loadSites } from './app';
import { openDb } from './sql';

export async function startDb(): Promise<void> {
  await openDb();
  await Promise.all([loadSites(), loadLinks(), loadRates()]);
}
