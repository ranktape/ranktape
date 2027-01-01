export const EARLY_FRESH_MS = 10_000;

export function earlyAnswers(ask: (u: string) => Promise<Response>, now: () => number = Date.now) {
  const held = new Map<string, { at: number; answer: Promise<Response> }>();
  const letGo = (u: string, answer: Promise<Response>) => {
    held.delete(u);
    void answer.then((r) => r.body?.cancel()).catch(() => {});
  };
  const dropStale = () => {
    for (const [u, e] of held) if (now() - e.at >= EARLY_FRESH_MS) letGo(u, e.answer);
  };
  return {
    warm(u: string): void {
      dropStale();
      if (held.has(u)) return;
      const answer = ask(u);
      answer.catch(() => {});
      held.set(u, { at: now(), answer });
    },
    take(u: string): Promise<Response> | null {
      dropStale();
      const e = held.get(u);
      held.delete(u);
      return e?.answer ?? null;
    },
    dropAll(): void {
      for (const [u, e] of held) letGo(u, e.answer);
    },
    dropStale,
  };
}
