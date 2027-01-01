import { useCallback, useEffect, useState } from 'react';

type PushState = 'checking' | 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on';

const WHO = 'omh_push_user';
const SEEN = 'omh_push_seen';

const store = {
  get: (k: string, s: Storage = localStorage): string | null => {
    try {
      return s.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null, s: Storage = localStorage): void => {
    try {
      if (v === null) s.removeItem(k);
      else s.setItem(k, v);
    } catch {}
  },
};

const isApple = (): boolean =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const onHomeScreen = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const canPush = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array): boolean => {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
};

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || "Couldn't reach RankTape. Check your internet and try again.");
  return j;
}

const worker = async (): Promise<ServiceWorkerRegistration> => {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
};
const current = async (): Promise<PushSubscription | null> => {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
};

export async function pushState(userId: string): Promise<PushState> {
  if (!canPush()) return isApple() && !onHomeScreen() ? 'needs-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted' || store.get(WHO) !== userId) return 'off';
  return (await current().catch(() => null)) ? 'on' : 'off';
}

export async function turnOn(userId: string): Promise<PushState> {
  if (!canPush()) return isApple() && !onHomeScreen() ? 'needs-install' : 'unsupported';
  const answer = await Notification.requestPermission();
  if (answer === 'denied') return 'blocked';
  if (answer !== 'granted') return 'off';
  const [reg, { key }] = await Promise.all([worker(), call<{ key: string }>('GET', '/api/push')]);
  const want = bytes(key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && (!sameKey(sub.options.applicationServerKey, want) || store.get(WHO) !== userId)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  await call('POST', '/api/push/devices', sub.toJSON());
  store.set(WHO, userId);
  store.set(SEEN, '1', sessionStorage);
  return 'on';
}

async function turnOff(): Promise<PushState> {
  const sub = await current().catch(() => null);
  store.set(WHO, null);
  if (sub) {
    await call('DELETE', '/api/push/devices', { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  }
  return 'off';
}

export async function sendTest(): Promise<boolean> {
  const sub = await current();
  if (!sub) return false;
  return (await call<{ ok: boolean }>('POST', '/api/push/test', { endpoint: sub.endpoint })).ok;
}

export async function leaveThisBrowser(): Promise<void> {
  if (!canPush() || !store.get(WHO)) return;
  store.set(WHO, null);
  const going = current()
    .then((sub) => sub?.unsubscribe())
    .catch(() => undefined);
  await Promise.race([going, new Promise((r) => setTimeout(r, 1200))]);
}

export async function keepOn(userId: string): Promise<void> {
  if (
    !canPush() ||
    Notification.permission !== 'granted' ||
    store.get(WHO) !== userId ||
    store.get(SEEN, sessionStorage)
  )
    return;
  store.set(SEEN, '1', sessionStorage);
  try {
    const [reg, { key }] = await Promise.all([worker(), call<{ key: string }>('GET', '/api/push')]);
    const want = bytes(key);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options.applicationServerKey, want)) {
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    await call('POST', '/api/push/devices', sub.toJSON());
  } catch {}
}

export function listenForOpen(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent<{ omhOpen?: unknown }>) => {
    const to = e.data?.omhOpen;
    if (typeof to !== 'string') return;
    try {
      const u = new URL(to, location.origin);
      if (u.origin !== location.origin) return;
      history.pushState(null, '', u.pathname + u.search);
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch {}
  });
}

export function usePush(userId: string | undefined): {
  state: PushState;
  busy: boolean;
  error: string;
  on: () => void;
  off: () => void;
} {
  const [state, setState] = useState<PushState>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    if (!userId) return;
    void pushState(userId).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [userId]);
  const run = useCallback((what: () => Promise<PushState>) => {
    setBusy(true);
    setError('');
    void what()
      .then(setState)
      .catch((e: Error) => setError(e.message || 'That did not work. Try again.'))
      .finally(() => setBusy(false));
  }, []);
  return { state, busy, error, on: () => userId && run(() => turnOn(userId)), off: () => run(turnOff) };
}
