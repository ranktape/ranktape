import { db, getSite, type Site } from '../db/app';
import { busy } from '../lib/load';
import { checkAndVerify, type CheckResult } from './getfound';
import { GIVE_UP, nextLook, waiting } from './waiting';

/** At most this many websites a minute: each look is three small questions to their site and one to its DNS. */
const A_MINUTE = 40;

/** After a restart: who was waiting for their proof to be seen. */
export async function readWaiting(now = Date.now()): Promise<number> {
  const rows = await db.all<{ site_id: string; asked: string | null; looked: string | null }>(
    `SELECT site_id, config::jsonb->'found'->>'askedAt' AS asked, config::jsonb->'found'->'seen'->>'at' AS looked FROM integrations
     WHERE provider = 'gsc' AND secret_enc IS NOT NULL AND config LIKE '%"found"%' AND config::jsonb->>'property' IS NULL`,
  );
  for (const r of rows) {
    const asked = Number(r.asked ?? 0);
    if (asked && now - asked < GIVE_UP && !waiting.has(r.site_id))
      waiting.set(r.site_id, { asked, looked: Number(r.looked ?? asked) });
  }
  return waiting.size;
}

interface LookDeps {
  check?: (site: Site) => Promise<CheckResult>;
  tired?: () => boolean;
}

/** One minute's looks, those that waited longest first. Returns how many websites were looked at. */
export async function lookAgain(now = Date.now(), deps: LookDeps = {}): Promise<number> {
  const due = [...waiting]
    .filter(([, w]) => nextLook(w) <= now)
    .sort((a, b) => nextLook(a[1]) - nextLook(b[1]))
    .slice(0, A_MINUTE);
  let n = 0;
  const one = async ([id, w]: (typeof due)[number]) => {
    if ((deps.tired ?? busy)()) return;
    const site = getSite(id);
    if (!site || now - w.asked >= GIVE_UP) return void waiting.delete(id);
    w.looked = now;
    n++;
    const r = await (deps.check ?? checkAndVerify)(site);
    if (r.state !== 'not-there' && r.state !== 'google-said-no') waiting.delete(id);
  };
  for (let at = 0; at < due.length; at += 8)
    await Promise.all(
      due
        .slice(at, at + 8)
        .map((d) => one(d).catch((e) => console.error('[found] looking for the proof', d[0], (e as Error).message))),
    );
  return n;
}

export function startProofs(): () => void {
  void readWaiting().catch((e) => console.error('[found] who was waiting for a proof', (e as Error).message));
  let on = false;
  const t = setInterval(() => {
    if (on || !waiting.size || busy()) return;
    on = true;
    void lookAgain()
      .catch((e) => console.error('[found] looking for proofs', (e as Error).message))
      .finally(() => {
        on = false;
      });
  }, 60_000);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}
