import { useEffect, useState } from 'react';
import { fingerprint } from '@ranktape/shared/src/passkey';
import { toast, useData } from '../api';
import { useApp } from '../context';
import {
  addPasskey,
  codeFromPasskey,
  giveKey,
  myPasskeys,
  openWithPasskey,
  passkeysWork,
  type PasskeyKey,
  type SiteKeys,
} from '../passkey';
import { codeThisVisit } from '../recKey';
import { Icon } from './icons';
import { KeyEntry } from './recordings';
import { Button } from './ui';

/**
 * Recording keys and passkeys on screen (passkey.ts does the work). Where this browser has no key: "Open with
 * my passkey" when a passkey holds it, the printed key otherwise. Where it has one: whether your passkey
 * holds it, and for an admin, each teammate's passkey with a fingerprint to compare out loud and "Give key".
 */

const failed = (e: unknown) => {
  const err = e as Error;
  // Closing the passkey window isn't a failure worth a red note.
  if (err.name === 'NotAllowedError' || err.name === 'AbortError') return;
  toast(err.message, 'bad');
};

function usePasskeys(): { keys: PasskeyKey[] | null; works: boolean | null; reload: () => void } {
  const [keys, setKeys] = useState<PasskeyKey[] | null>(null);
  const [works, setWorks] = useState<boolean | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    void passkeysWork().then(setWorks);
    myPasskeys().then(setKeys, (e) => (console.warn('[passkey] list', (e as Error).message), setKeys([])));
  }, [n]);
  return { keys, works, reload: () => setN((x) => x + 1) };
}

function Fingerprint({ publicKey }: { publicKey: string }) {
  const [fp, setFp] = useState('');
  useEffect(() => void fingerprint(publicKey).then(setFp), [publicKey]);
  return (
    <span
      className="tnum font-mono text-[15px] text-muted"
      title="The same letters on their screen mean the same key: we couldn’t have swapped it"
    >
      {fp}
    </span>
  );
}

/**
 * No key in this browser: open it with a passkey that holds it, or paste the printed key. Once pasted, the
 * page moves on at once; "Keep with passkey" waits there (PasskeyKeys), with the code still in this page's
 * memory.
 */
export function KeyHere({ onAdded, expect }: { onAdded: () => void; expect?: string }) {
  const { base, site, me } = useApp();
  const d = useData<SiteKeys>(me?.user ? `${base}/keys` : null);
  const { keys, works, reload } = usePasskeys();
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState(false);
  const mine = d.data?.mine ?? [];
  const canOpen =
    works !== false && !!keys?.some((k) => k.rp_id === location.hostname && mine.some((s) => s.key_id === k.id));

  const open = async () => {
    setBusy(true);
    try {
      if (await openWithPasskey(site.id, keys!, mine)) onAdded();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };
  const join = async () => {
    setBusy(true);
    try {
      await addPasskey(me!.user!);
      toast('Passkey added. An admin can give you the key now.');
      reload();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  if (canOpen && !paste)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" icon="key" loading={busy} onClick={() => void open()}>
          Open with my passkey
        </Button>
        <button
          type="button"
          className="text-[16px] text-ink-2 underline underline-offset-4"
          onClick={() => setPaste(true)}
        >
          Paste my key instead
        </button>
      </div>
    );
  return (
    <div className="space-y-3">
      <KeyEntry onAdded={() => onAdded()} expect={expect} />
      {me?.user && works !== false && keys && !keys.length && !mine.length && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[16px] text-ink-2">
          No key? Add your passkey, and an admin can give you one.
          <Button size="sm" icon="user" loading={busy} onClick={() => void join()}>
            Add my passkey
          </Button>
        </p>
      )}
    </div>
  );
}

/** This browser has the key: is it kept with your passkey, and (for an admin) who else holds it. */
export function PasskeyKeys() {
  const { base, site, me, isAdmin } = useApp();
  const d = useData<SiteKeys>(me?.user ? `${base}/keys` : null);
  const { keys, works, reload } = usePasskeys();
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState<null | ((code: string) => Promise<void>)>(null);
  if (!me?.user || !d.data?.lock || works === false || !keys) return null;
  const { lock, mine, team } = d.data;
  const here = keys.filter((k) => k.rp_id === location.hostname);
  const held = mine.some((s) => s.lock_key === lock);

  /** The code, from memory, from a passkey that holds it, or typed once more. */
  const withCode = async (what: string, then: (code: string) => Promise<void>) => {
    setBusy(what);
    try {
      const code = codeThisVisit(site.id) ?? (held ? await codeFromPasskey(site.id, keys, mine, lock) : null);
      if (code) await then(code);
      else setAsking(() => then);
    } catch (e) {
      failed(e);
    } finally {
      setBusy('');
    }
  };
  const done = (note: string) => {
    toast(note);
    setAsking(null);
    reload();
    d.reload();
  };
  const keepMine = () =>
    withCode('me', async (code) => {
      await giveKey(base, site.id, code, lock, here.length ? here : [await addPasskey(me.user!)]);
      done('Your passkey holds the key now');
    });
  const give = (m: SiteKeys['team'][number]) =>
    withCode(m.user_id, async (code) => {
      await giveKey(
        base,
        site.id,
        code,
        lock,
        m.keys.filter((k) => !k.holds),
      );
      done(`${m.name} has the key now`);
    });

  const others = team.filter((m) => !m.you && m.keys.length);
  const without = team.filter((m) => !m.you && !m.keys.length).length;
  const myKey = team.find((m) => m.you)?.keys[0] ?? here[0];
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {held ? (
          <p className="flex items-center gap-2 text-[16px] text-ink-2">
            <Icon name="check" size={17} className="text-[var(--d1)]" /> Your passkey holds it.
          </p>
        ) : (
          <p className="text-[16px] text-ink-2">
            Keep it with your passkey, to open it anywhere without the printed key.
          </p>
        )}
        {held ? (
          myKey && <Fingerprint publicKey={myKey.public_key} />
        ) : (
          <Button size="sm" icon="key" loading={busy === 'me'} onClick={() => void keepMine()}>
            Keep with passkey
          </Button>
        )}
      </div>
      {isAdmin && others.length > 0 && (
        <ul className="divide-y divide-[var(--border)]" aria-label="Who holds the key">
          {others.map((m) => (
            <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <span className="flex min-w-0 items-center gap-3">
                <span className="truncate text-[16px]">{m.name}</span>
                <Fingerprint publicKey={m.keys[0]!.public_key} />
              </span>
              {m.keys.every((k) => k.holds) ? (
                <span className="flex items-center gap-1.5 text-[15px] text-ink-2">
                  <Icon name="check" size={15} className="text-[var(--d1)]" /> Has the key
                </span>
              ) : (
                <Button size="sm" icon="key" loading={busy === m.user_id} onClick={() => void give(m)}>
                  Give key
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {isAdmin && without > 0 && (
        <p className="text-[15px] text-muted">
          {without === 1 ? '1 teammate has' : `${without} teammates have`} no passkey yet. They add one on this page.
        </p>
      )}
      {asking && (
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <p className="text-[16px] text-ink-2">
            Paste your key once more to pass it on. It’s locked in this browser first; we never see it.
          </p>
          <KeyEntry label="Use it" expect={lock} onAdded={(code) => void asking(code).catch(failed)} />
        </div>
      )}
    </div>
  );
}
