import { createElement, lazy, useState, type ComponentType } from 'react';

/**
 * Moving between pages should feel like one steady app, not a website reloading. The first screen may arrive
 * with a little motion; after that (the page is "settled") screens swap in place: no fading in, no cards
 * rising one by one, no numbers counting up from zero again. A remembered answer shows at once while a fresh
 * one loads (see api.ts).
 */
export const settled = (): boolean => document.documentElement.hasAttribute('data-settled');

/** The first screen is on: from now on pages swap in place (once its own entrance has played out). */
export function settle(): void {
  if (settled() || settling) return;
  settling = true;
  setTimeout(() => document.documentElement.setAttribute('data-settled', ''), 900);
}
let settling = false;

/**
 * The loading logo in index.html: it stays until the first real screen is ready, so nothing flickers in
 * between.
 */
export const booting = (): boolean => Boolean(document.getElementById('rt-boot'));
export function bootDone(): void {
  document.getElementById('rt-boot')?.remove();
}

const warmers: Array<() => Promise<unknown>> = [];

/**
 * A page whose code downloads only when needed, like React.lazy, but which can be fetched ahead of time
 * (warmAll). Once fetched it shows at once: no spinner while its code arrives.
 */
export function page<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
): ComponentType<P> & { warm: () => Promise<unknown>; ready: () => boolean } {
  let ready: ComponentType<P> | null = null;
  let loading: Promise<unknown> | null = null;
  const warm = () =>
    (loading ??= load().then(
      (m) => {
        ready = m.default;
      },
      (e) => {
        loading = null;
        throw e;
      },
    ));
  warmers.push(warm);
  const Waiting = lazy(() => warm().then(() => ({ default: ready! })));
  function Page(props: P) {
    // Chosen once, so a page never swaps between the two (that would start it over).
    const [Shown] = useState<ComponentType<P>>(() => ready ?? (Waiting as unknown as ComponentType<P>));
    return createElement(Shown, props);
  }
  /**
   * Fetch this page's code now (App.tsx does it for the screen the address bar names, before sign-in has
   * answered).
   */
  Page.warm = warm;
  /** Its code is here: it shows at once, with no spinner. */
  Page.ready = () => ready !== null;
  return Page;
}

/**
 * Something every screen may need, but not the first one: fetched with the other pages' code, once there is
 * time.
 */
export function later(bring: () => Promise<unknown>): void {
  if (warmedAll) void bring().catch(() => undefined);
  else warmers.push(bring);
}

/** Fetch every page's code while the browser is idle, so moving to any page is instant. */
export function warmAll(): void {
  if (warmedAll) return;
  warmedAll = true;
  const go = () => warmers.forEach((w) => void w().catch(() => undefined));
  if ('requestIdleCallback' in window) window.requestIdleCallback(go, { timeout: 2500 });
  else setTimeout(go, 1200);
}
let warmedAll = false;
