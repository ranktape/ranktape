interface Stopping {
  stopTaking: () => void;
  loops: Array<() => unknown>;
  visits: () => Promise<void>;
  snapshots: Array<[string, () => Promise<unknown>]>;
  close: () => Promise<void>;
}

export async function stopInOrder(s: Stopping, limitMs = 10_000): Promise<void> {
  s.stopTaking();
  await Promise.allSettled(s.loops.map(async (stop) => stop()));
  try {
    await s.visits();
  } catch (e) {
    console.error('[shutdown] putting the visits away failed:', (e as Error).message);
  }
  await Promise.all(
    s.snapshots.map(async ([what, save]) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), limitMs)));
      try {
        if ((await Promise.race([save().then(() => 'done' as const), late])) === 'late')
          console.error(`[shutdown] ${what} took over ${limitMs / 1000} s: left behind`);
      } catch (e) {
        console.error(`[shutdown] ${what} could not be saved:`, (e as Error).message);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  try {
    await s.close();
  } catch (e) {
    console.error('[shutdown] closing the app database:', (e as Error).message);
  }
}
