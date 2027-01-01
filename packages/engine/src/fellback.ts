export type FailureSink = (what: string, who: string, e: unknown) => void;

const toTerminal: FailureSink = (what, who, e) =>
  console.error(`${what} failed for ${who}: ${e instanceof Error ? e.message : String(e)}`);

let sink: FailureSink | null = typeof process !== 'undefined' && process.env?.RANKTAPE_DEBUG ? toTerminal : null;

export function sayFailuresTo(to: FailureSink | null): void {
  sink = to;
}

export function tell(what: string, who: string, e: unknown): void {
  sink?.(what, who, e);
}

export function orElse<T>(value: T, what: string, who: string): (e: unknown) => T {
  return (e) => {
    tell(what, who, e);
    return value;
  };
}
