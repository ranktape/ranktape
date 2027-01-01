import { useEffect, useState } from 'react';
import { fromB64, openBox } from '@ranktape/shared/src/seal';
import { identityLabel, type SealedIdentity } from '@ranktape/shared/src/identity';
import { keysKnown } from './recKey';

export type Who =
  | { state: 'open'; id: string; traits: Record<string, string>; name: string }
  | { state: 'locked' | 'nobox' | 'opening' };

const opened = new Map<string, Promise<SealedIdentity | null>>();

async function openWho(siteId: string, userKey: string, box: string): Promise<SealedIdentity | null> {
  const bytes = fromB64(box);
  const label = identityLabel(userKey);
  for (const k of await keysKnown(siteId)) {
    try {
      const plain = await openBox(k.pair, bytes, label);
      const who = JSON.parse(new TextDecoder().decode(plain)) as SealedIdentity;
      if (typeof who?.id === 'string')
        return { id: who.id, traits: who.traits && typeof who.traits === 'object' ? who.traits : {} };
    } catch {}
  }
  return null;
}

export const nameOf = (w: SealedIdentity) => w.traits.name || w.traits.email || w.id;

export const shortKey = (userKey: string) => userKey.slice(0, 6).toUpperCase();

export function useWho(siteId: string, userKey: string | null | undefined, box: string | null | undefined): Who {
  const [who, setWho] = useState<Who>({ state: box ? 'opening' : 'nobox' });
  useEffect(() => {
    if (!userKey || !box) return setWho({ state: 'nobox' });
    const k = `${siteId}|${userKey}|${box.slice(0, 64)}|${box.length}`;
    let p = opened.get(k);
    if (!p) {
      if (opened.size > 2000) opened.clear();
      opened.set(k, (p = openWho(siteId, userKey, box)));
      void p.then((w) => w || opened.delete(k));
    }
    let live = true;
    setWho({ state: 'opening' });
    void p.then((w) => live && setWho(w ? { state: 'open', ...w, name: nameOf(w) } : { state: 'locked' }));
    return () => {
      live = false;
    };
  }, [siteId, userKey, box]);
  return who;
}
