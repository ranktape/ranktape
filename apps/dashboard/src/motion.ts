import { createElement, lazy, useState, type ComponentType } from 'react';

export const settled = (): boolean => document.documentElement.hasAttribute('data-settled');

export function settle(): void {
  if (settled() || settling) return;
  settling = true;
  setTimeout(() => document.documentElement.setAttribute('data-settled', ''), 900);
}
let settling = false;

export const booting = (): boolean => Boolean(document.getElementById('omh-boot'));
export function bootDone(): void {
  document.getElementById('omh-boot')?.remove();
}

const warmers: Array<() => Promise<unknown>> = [];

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
    const [Shown] = useState<ComponentType<P>>(() => ready ?? (Waiting as unknown as ComponentType<P>));
    return createElement(Shown, props);
  }
  Page.warm = warm;
  Page.ready = () => ready !== null;
  return Page;
}

export function later(bring: () => Promise<unknown>): void {
  if (warmedAll) void bring().catch(() => undefined);
  else warmers.push(bring);
}

export function warmAll(): void {
  if (warmedAll) return;
  warmedAll = true;
  const go = () => warmers.forEach((w) => void w().catch(() => undefined));
  if ('requestIdleCallback' in window) window.requestIdleCallback(go, { timeout: 2500 });
  else setTimeout(go, 1200);
}
let warmedAll = false;
