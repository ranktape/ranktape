import { useEffect, useRef } from 'react';

/**
 * The approval page and the setup screen are usually two tabs of the same browser: the AI opens one while the
 * owner watches the other. This lets the approval tab tell the setup tab what's happening the same moment, so
 * the owner sees "Claude Code is connecting" instead of a screen that looks stuck. It never leaves the
 * browser (same site, same browser only), so nothing here needs to be trusted: the setup screen still waits
 * for the real site to appear.
 */

export type AiSignal =
  | { type: 'asking'; agent: string | null; computer: string; domain: string }
  | { type: 'approved'; agent: string | null; site: { id: string; domain: string } }
  | { type: 'denied' };

const CHANNEL = 'rt-ai';

export function tellOtherTabs(signal: AiSignal): void {
  try {
    const c = new BroadcastChannel(CHANNEL);
    c.postMessage(signal);
    c.close();
  } catch {}
}

export function useAiSignal(onSignal: (s: AiSignal) => void): void {
  const handler = useRef(onSignal);
  handler.current = onSignal;
  useEffect(() => {
    let c: BroadcastChannel | null = null;
    try {
      c = new BroadcastChannel(CHANNEL);
      c.onmessage = (e: MessageEvent<AiSignal>) => {
        if (e.data && typeof e.data === 'object' && 'type' in e.data) handler.current(e.data);
      };
    } catch {}
    return () => c?.close();
  }, []);
}
