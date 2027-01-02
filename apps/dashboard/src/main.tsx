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

// An open tab after an update asks for files the new release replaced: load the new release instead of
// failing.
window.addEventListener('vite:preloadError', () => {
  reloadOnce();
});

// A pressed notification brings this dashboard forward and to the right page.
listenForOpen();

// What this screen asked the server for last time is asked for now, all at once, while the rest gets ready
// (api.ts).
const clientLink =
  window.location.pathname.match(/^\/r\/([\w-]+)/)?.[1] ??
  ('__TAPE__' in window ? (new URLSearchParams(window.location.search).get('r') ?? undefined) : undefined);
if (!clientLink) warmFirst();

// A client opening their report gets that page and nothing of the dashboard.
const OpenReport = lazy(() => import('./pages/OpenReport'));

// The Dashboard and Live open on the Earth: fetch its code and first map now, beside the sign-in check,
// instead of after it. On a slow connection the planet then appears seconds sooner. (Same folder as
// EARTH_ASSETS in LiveGlobe.)
const firstView = new URLSearchParams(location.search).get('view');
if (!clientLink && (!firstView || firstView === 'overview' || firstView === 'live')) {
  void import('@ranktape/earth/engine').then((m) => m.warmEarth('/assets/earth/v1/')).catch(() => undefined);
}

/** Shows sign-in until there is a session (or a share link), then the dashboard. */
function AuthGate() {
  const [me, setMe] = useState<Me | null>(null);
  // Failed tries in a row at reaching the server.
  const [fails, setFails] = useState(0);
  const load = useCallback(
    () =>
      fetch('/api/auth/me', { credentials: 'same-origin' })
        .then((r) => {
          if (r.status >= 500) throw new Error(String(r.status));
          return r.json() as Promise<Me>;
        })
        .then((m) => {
          // Remembered for the next opening only: whether to start fetching the dashboard before this check
          // answers.
          signedNow(Boolean(m.user));
          setMe(m);
          // Someone who has notifications on for this browser: keep them arriving under this sign-in.
          if (m.user) void keepOn(m.user.id);
          setFails(0);
        })
        .catch(() => setFails((n) => n + 1)),
    [],
  );
  // Can't reach the server (a release going out, a dropped connection): keep trying by itself, a little
  // slower each time, so the page comes back on its own instead of waiting for someone to press reload.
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
  // The logo in index.html covers the wait; it goes once there is something to show. The dashboard itself
  // takes it away when its first page is on screen (App.tsx), so no spinner flashes in between.
  const q0 = new URLSearchParams(window.location.search);
  const toApp = Boolean(me?.user) && !q0.get('invite') && !q0.get('connect-cli') && !q0.get('in') && !q0.get('notme');
  const toShare = Boolean(me) && window.location.pathname.startsWith('/share/');
  useEffect(() => {
    if (offline || (me && !toApp && !toShare)) bootDone();
  }, [me, offline, toApp, toShare]);
  useEffect(() => {
    // Never stuck behind the logo, whatever happens.
    const t = setTimeout(bootDone, 8000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    void load();
    // Any request that finds the session gone sends people back here.
    const onExpired = () => void load();
    window.addEventListener('rt:unauthenticated', onExpired);
    return () => window.removeEventListener('rt:unauthenticated', onExpired);
  }, [load]);
  if (!me && offline) return <Connecting />;
  if (!me) return null;
  const show = (screen: ReactNode) => <WriteTo.Provider value={me.features.contact ?? null}>{screen}</WriteTo.Provider>;
  const q = new URLSearchParams(window.location.search);
  // /share/<site>: a private link (?share=token) or a public dashboard; the server decides access.
  const shared = window.location.pathname.startsWith('/share/');
  const invite = q.get('invite');
  // The buttons in our mails, whoever is signed in here right now.
  const link = q.get('in');
  if (link) return show(<FromMail link={link} features={me.features} onDone={() => void load()} />);
  const notMe = q.get('notme');
  if (notMe) return show(<NotMe token={notMe} onDone={() => void load()} />);
  if (!me.user && !shared) return show(<Login features={me.features} onDone={() => void load()} />);
  if (me.user && invite) return show(<AcceptInvite token={invite} onDone={() => void load()} />);
  // `npx ranktape connect` sends people here to approve their computer.
  const cli = q.get('connect-cli');
  if (me.user && cli) return <ConnectCli code={cli} />;
  return show(<App me={me.user ? me : null} reloadMe={() => void load()} />);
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
