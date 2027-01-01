import { useEffect, useRef } from 'react';

export type AiSignal =
  | { type: 'asking'; agent: string | null; computer: string; domain: string }
  | { type: 'approved'; agent: string | null; site: { id: string; domain: string } }
  | { type: 'denied' };

const CHANNEL = 'omh-ai';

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
