import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { OwnerKey } from '@ranktape/shared/src/seal';
import { useData } from '../api';
import { useApp } from '../context';
import { keepKey, keyFromCode, keysHere, rememberCode } from '../recKey';
import { Icon } from './icons';
import { KeyHere } from './passkeys';
import { Button, Input, Modal, Spinner } from './ui';
import type { RecordedPart } from './player';

const Player = lazy(() => import('./player'));

export interface RecordedVisit {
  session_id: string;
  visitor_id: string;
  started: string;
  ended: string;
  parts: number;
  bytes: number;
  path: string;
}

/** The keys this browser holds for the site, and a way to read them again after one is added. */
export function useKeys(siteId: string): { keys: OwnerKey[] | null; reload: () => void } {
  const [keys, setKeys] = useState<OwnerKey[] | null>(null);
  const reload = useCallback(() => void keysHere(siteId).then(setKeys), [siteId]);
  useEffect(reload, [reload]);
  return { keys, reload };
}

/**
 * Paste the key once on a new device. Checked here: a code is turned into its key in this browser and never
 * sent.
 */
export function KeyEntry({
  onAdded,
  expect,
  label = 'Use this key here',
}: {
  onAdded: (code: string) => void;
  expect?: string;
  label?: string;
}) {
  const { site } = useApp();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setNote(null);
    try {
      const key = await keyFromCode(code);
      if (!key) return setNote('That isn’t a recording key. It has 13 groups of 4 letters and numbers.');
      await keepKey(site.id, key);
      rememberCode(site.id, code);
      // An older key is fine: it opens what was recorded before the key changed.
      if (expect && key.publicKey !== expect)
        setNote('Saved. This is an older key: it opens recordings made before your newest key.');
      setCode('');
      onAdded(code);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-…"
          aria-label="Your recording key"
          autoComplete="off"
          spellCheck={false}
          className="min-w-[240px] flex-1 font-mono"
        />
        <Button variant="primary" icon="key" loading={busy} disabled={!code.trim()} onClick={() => void add()}>
          {label}
        </Button>
      </div>
      {note && <p className="text-[15px] text-ink-2">{note}</p>}
    </div>
  );
}

/** One recorded visit: its pages, and the player once a key is here. */
export function Watch({ session }: { session: string }) {
  const { base, site } = useApp();
  const { keys, reload } = useKeys(site.id);
  const d = useData<{ parts: RecordedPart[] }>(`${base}/recordings/${encodeURIComponent(session)}`);
  if (!d.data || !keys)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );
  if (!d.data.parts.length)
    return (
      <p className="text-[16px] text-ink-2">This visit wasn’t recorded, or its recording is older than 30 days.</p>
    );
  if (!keys.length)
    return (
      <div className="space-y-4">
        <p className="text-[16px] leading-relaxed text-ink-2">
          <Icon name="lock" size={16} className="-mt-0.5 mr-1.5 inline" />
          This recording is locked with your key. Paste it once on this browser to watch. We never see it.
        </p>
        <KeyHere onAdded={reload} expect={site.settings?.rec?.key} />
      </div>
    );
  return (
    <Suspense
      fallback={
        <div className="grid h-60 place-items-center text-ink-2">
          <Spinner />
        </div>
      }
    >
      <Player base={base} session={session} domain={site.domain} parts={d.data.parts} keys={keys} />
    </Suspense>
  );
}

/** "Watch this visit", on a visit that was recorded. Nothing at all on one that wasn't. */
export function WatchVisit({ session }: { session: string }) {
  const { base, site, isShare } = useApp();
  const [open, setOpen] = useState(false);
  const asks = Boolean(site.settings?.rec?.key) && !isShare && Boolean(session);
  const d = useData<{ visits: RecordedVisit[] }>(
    asks ? `${base}/recordings?sessions=${encodeURIComponent(session)}` : null,
  );
  const v = d.data?.visits[0];
  if (!v) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="press card tile flex w-full items-center gap-4 !bg-surface px-5 py-4 text-left"
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-surface">
          <Icon name="play" size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-semibold tracking-[-0.012em]">Watch this visit</span>
          <span className="block text-[15px] text-muted">
            {v.parts === 1 ? '1 page' : `${v.parts} pages`} · <Icon name="lock" size={13} className="-mt-0.5 inline" />{' '}
            only you can open it
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="shrink-0 text-faint" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Watch this visit" width={1040}>
        {open && <Watch session={session} />}
      </Modal>
    </>
  );
}
