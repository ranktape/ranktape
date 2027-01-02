import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Mark } from './brand';
import { Button, Spinner } from './ui';

/**
 * Keeps one broken screen from blanking the whole dashboard.
 *
 * Two things used to leave an empty page: an open tab asking for files that a newer release had replaced, and
 * a screen that failed while drawing. The first loads the new release by itself (once, never in a loop); the
 * second shows a calm "try again" in place of that screen only, and tells us what broke.
 */

/** The error a browser gives when a screen's file is gone (a new release replaced it) or never arrived. */
function isStaleFiles(e: unknown): boolean {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|Loading (CSS )?chunk|Unable to preload CSS|ChunkLoadError|valid JavaScript MIME type/i.test(
    text,
  );
}

const RELOADED = 'rt_reloaded_at';

/** Loads the newest release, at most once a minute, so a file that is really missing can't make the page loop. */
export function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) || 0) < 60_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** Tells the server what broke, so it can be fixed without anyone having to describe a blank screen. */
function reportScreenError(error: unknown, where = '') {
  try {
    const e = error instanceof Error ? error : new Error(String(error));
    const body = JSON.stringify({
      message: `${e.name}: ${e.message}`.slice(0, 300),
      stack: (e.stack ?? '').slice(0, 1200),
      where: `${window.location.pathname}${window.location.search} ${where}`.slice(0, 200),
    });
    const blob = new Blob([body], { type: 'application/json' });
    if (!navigator.sendBeacon?.('/api/screen-error', blob)) {
      void fetch('/api/screen-error', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
      }).catch(() => {});
    }
  } catch {}
}

/**
 * While the server can't be reached: says so calmly and lets the retries (which run by themselves) do the
 * work.
 */
export function Connecting() {
  return (
    <div className="grid min-h-screen place-items-center p-6" role="status">
      <div className="flex flex-col items-center gap-5 text-center">
        <Mark size={30} />
        <p className="flex items-center gap-2.5 text-[20px] font-semibold tracking-[-0.02em] text-ink">
          <Spinner size={16} /> Connecting
        </p>
      </div>
    </div>
  );
}

interface Props {
  children: ReactNode;
  /** Changing it (another screen, another site) clears the problem, so moving on always works. */
  resetKey?: string;
  /** Fill the whole window (nothing else is left on screen). */
  full?: boolean;
  /** Where this guard sits, for the report. */
  name?: string;
  /**
   * What it holds is a help beside the screen: when that breaks it goes, and is reported, and the screen
   * stays as it is.
   */
  quiet?: boolean;
}

interface State {
  error: unknown;
  key?: string;
}

export class Guard extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error ?? new Error('Unknown') };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isStaleFiles(error) && reloadOnce()) return;
    reportScreenError(error, `${this.props.name ?? ''} ${(info.componentStack ?? '').trim().split('\n')[0] ?? ''}`);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.quiet) return null;
    const stale = isStaleFiles(error);
    return (
      <div
        className={`grid place-items-center px-6 text-center ${this.props.full ? 'min-h-screen' : 'min-h-[55vh]'}`}
        role="alert"
      >
        <div className="flex flex-col items-center gap-5">
          <Mark size={30} />
          <p className="text-[22px] font-semibold tracking-[-0.02em] text-ink">
            {stale ? 'RankTape just got better' : "This screen didn't load"}
          </p>
          <Button
            variant="primary"
            icon="refresh"
            onClick={() => {
              // A missing file stays missing until the page loads again; anything else can simply be drawn
              // again.
              if (stale || this.props.full) window.location.reload();
              else this.setState({ error: null });
            }}
          >
            {stale ? 'Load it' : 'Try again'}
          </Button>
        </div>
      </div>
    );
  }
}

/** In place of a card's insides when what it shows couldn't be had: says so, and asks again when pressed. */
export function Couldnt({ retry }: { retry: () => void }) {
  return (
    <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-3 py-6 text-center" role="alert">
      <p className="text-[16px] text-ink-2">Couldn't load this.</p>
      <Button size="sm" icon="refresh" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/**
 * Around one card's insides: if they fail while drawing, only this card says so; the rest of the page goes
 * on. Changing `resetKey` (another tab of the card, another period) clears it.
 */
export class CardGuard extends Component<{ children: ReactNode; resetKey?: string }, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error ?? new Error('Unknown') };
  }

  static getDerivedStateFromProps(props: { resetKey?: string }, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isStaleFiles(error) && reloadOnce()) return;
    reportScreenError(error, `card ${(info.componentStack ?? '').trim().split('\n')[0] ?? ''}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <Couldnt retry={() => this.setState({ error: null })} />;
  }
}
