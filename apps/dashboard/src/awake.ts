import { useEffect } from 'react';

/**
 * The computer keeps its screen on while `on` is true: an Earth left turning shouldn't go dark after two
 * minutes. Browsers let go of it whenever the tab is hidden, so it is asked for again on the way back. Where
 * there is no such thing, or the battery is too low, the screen sleeps as always.
 */
export function useAwake(on: boolean): void {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let held: WakeLockSentinel | null = null;
    let over = false;
    const ask = () => {
      if (document.hidden || over) return;
      navigator.wakeLock.request('screen').then(
        (lock) => {
          if (over) void lock.release();
          else held = lock;
        },
        () => undefined,
      );
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      void held?.release();
    };
  }, [on]);
}
