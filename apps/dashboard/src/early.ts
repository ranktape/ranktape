/**
 * Questions asked before the screen that needs them is up, so its answers are already on their way. Each
 * answer is used once, and only while it is fresh.
 *
 * An answer nobody came for is dangerous: the screen had asked by itself already, and the spare would be
 * handed to whoever asks next. That was a list read again after "Sign out" was pressed, and it still showed
 * the browser that had just been signed out. So a save throws every spare away: what is read after it is read
 * anew.
 */
export const EARLY_FRESH_MS = 10_000;

export function earlyAnswers(ask: (u: string) => Promise<Response>, now: () => number = Date.now) {
  const held = new Map<string, { at: number; answer: Promise<Response> }>();
  const letGo = (u: string, answer: Promise<Response>) => {
    held.delete(u);
    // Its body is let go too, so the browser can use the line for something else.
    void answer.then((r) => r.body?.cancel()).catch(() => {});
  };
  const dropStale = () => {
    for (const [u, e] of held) if (now() - e.at >= EARLY_FRESH_MS) letGo(u, e.answer);
  };
  return {
    /** Ask now, for whoever needs it in a moment. */
    warm(u: string): void {
      dropStale();
      if (held.has(u)) return;
      const answer = ask(u);
      answer.catch(() => {});
      held.set(u, { at: now(), answer });
    },
    /** The answer to this question, if it was asked early and is still true. */
    take(u: string): Promise<Response> | null {
      dropStale();
      const e = held.get(u);
      held.delete(u);
      return e?.answer ?? null;
    },
    /** Something was saved: every answer from before it is history. */
    dropAll(): void {
      for (const [u, e] of held) letGo(u, e.answer);
    },
    dropStale,
  };
}
