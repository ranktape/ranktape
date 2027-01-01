import { noteMine } from './mine';
import { lazy, StrictMode, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { bootDone } from './motion';
import { signedNow, warmFirst, type Me } from './api';
import { AcceptInvite, FromMail, Login, NotMe, WriteTo } from './components/Login';
import { ConnectCli } from './components/ConnectCli';
import { Connecting, Guard, reloadOnce } from './components/Guard';
import { keepOn, listenForOpen } from './push';

window.addEventListener('vite:preloadError', () => {
  reloadOnce();
});

listenForOpen();

const clientLink =
  window.location.pathname.match(/^\/r\/([\w-]+)/)?.[1] ??
  ('__TAPE__' in window ? (new URLSearchParams(window.location.search).get('r') ?? undefined) : undefined);
if (!clientLink) warmFirst();

const OpenReport = lazy(() => import('./pages/OpenReport'));

const firstView = new URLSearchParams(location.search).get('view');
if (!clientLink && (!firstView || firstView === 'overview' || firstView === 'live')) {
  void import('@ranktape/earth/engine').then((m) => m.warmEarth('/assets/earth/v1/')).catch(() => undefined);
}

function AuthGate() {
  const [me, setMe] = useState<Me | null>(null);
  const [fails, setFails] = useState(0);
  const load = useCallback(
    () =>
      fetch('/api/auth/me', { credentials: 'same-origin' })
        .then((r) => {
          if (r.status >= 500) throw new Error(String(r.status));
          return r.json() as Promise<Me>;
        })
        .then((m) => {
          signedNow(Boolean(m.user));
          setMe(m);
          if (m.user) void keepOn(m.user.id);
          setFails(0);
        })
        .catch(() => setFails((n) => n + 1)),
    [],
  );
  useEffect(() => {
    if (!fails) return;
    const t = setTimeout(() => void load(), Math.min(15_000, 1500 * 2 ** (fails - 1)));
    const back = () => void load();
    window.addEventListener('online', back);
    return () => {
      clearTimeout(t);
      window.removeEventListener('online', back);
    };
  }, [fails, load]);
  const offline = fails > 0;
  const q0 = new URLSearchParams(window.location.search);
  const toApp = Boolean(me?.user) && !q0.get('invite') && !q0.get('connect-cli') && !q0.get('in') && !q0.get('notme');
  const toShare = Boolean(me) && window.location.pathname.startsWith('/share/');
  useEffect(() => {
    if (offline || (me && !toApp && !toShare)) bootDone();
  }, [me, offline, toApp, toShare]);
  useEffect(() => {
    const t = setTimeout(bootDone, 8000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    void load();
    const onExpired = () => void load();
    window.addEventListener('omh:unauthenticated', onExpired);
    return () => window.removeEventListener('omh:unauthenticated', onExpired);
  }, [load]);
  if (!me && offline) return <Connecting />;
  if (!me) return null;
  const show = (screen: ReactNode) => <WriteTo.Provider value={me.features.contact ?? null}>{screen}</WriteTo.Provider>;
  const q = new URLSearchParams(window.location.search);
  const shared = window.location.pathname.startsWith('/share/');
  const invite = q.get('invite');
  const link = q.get('in');
  if (link) return show(<FromMail link={link} features={me.features} onDone={() => void load()} />);
  const notMe = q.get('notme');
  if (notMe) return show(<NotMe token={notMe} onDone={() => void load()} />);
  if (!me.user && !shared) return show(<Login features={me.features} onDone={() => void load()} />);
  if (me.user && invite) return show(<AcceptInvite token={invite} onDone={() => void load()} />);
  const cli = q.get('connect-cli');
  if (me.user && cli) return <ConnectCli code={cli} />;
  return show(<App me={me.user ? me : null} reloadMe={() => void load()} />);
}

noteMine();

if (/^\/admin(\/|$)/.test(window.location.pathname) && !sessionStorage.getItem('omh_admin_fix')) {
  sessionStorage.setItem('omh_admin_fix', '1');
  window.location.reload();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Guard full name="app">
      {clientLink ? (
        <Suspense fallback={null}>
          <OpenReport token={clientLink} />
        </Suspense>
      ) : (
        <AuthGate />
      )}
    </Guard>
  </StrictMode>,
);
