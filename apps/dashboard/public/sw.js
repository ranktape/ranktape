/*
 * RankTape on this device. It does two things: shows what the server sends, and opens the dashboard when a
 * notification is pressed. It keeps no copy of anything and never answers a page's requests, so the dashboard
 * always comes straight from the server.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Only ever our own pages: an address from anywhere else opens the dashboard's front page instead. */
function ours(address) {
  try {
    const u = new URL(address || '/', self.location.origin);
    if (u.origin === self.location.origin) return u.href;
  } catch (_) {
    /* not an address */
  }
  return self.location.origin + '/';
}

self.addEventListener('push', (e) => {
  let n = null;
  try {
    const d = e.data ? e.data.json() : null;
    if (d && d.web_push === 8030 && d.notification && typeof d.notification === 'object') n = d.notification;
  } catch (_) {
    /* not ours: shown as a plain "RankTape" below, because a browser expects every push to show something */
  }
  const options = {
    body: n ? text(n.body, 600) : '',
    icon: '/assets/app-192.v2.png',
    badge: '/assets/app-badge.v2.png',
    lang: 'en',
    data: { url: n ? text(n.navigate, 2000) : '' },
  };
  const tag = n ? text(n.tag, 120) : '';
  if (tag) {
    // The newest word on one subject takes the place of the one before, and still makes itself heard.
    options.tag = tag;
    options.renotify = true;
  }
  e.waitUntil(self.registration.showNotification((n && text(n.title, 200)) || 'RankTape', options));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = ours(e.notification.data && e.notification.data.url);
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of open) {
        if (!('focus' in c)) continue;
        try {
          // A dashboard that is already open goes there itself, without loading again.
          c.postMessage({ omhOpen: url });
          await c.focus();
          return;
        } catch (_) {
          /* that window can't be brought forward: open a new one */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

function bytes(base64url) {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const say = (method, body) => fetch('/api/push/devices', { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/* The browser gave this device a new address (it does that now and then): tell the server, so alerts keep arriving. */
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(
    (async () => {
      try {
        let now = e.newSubscription || null;
        if (!now) {
          const r = await fetch('/api/push', { credentials: 'same-origin' });
          if (!r.ok) return;
          now = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes((await r.json()).key) });
        }
        await say('POST', now);
        if (e.oldSubscription && e.oldSubscription.endpoint !== now.endpoint) await say('DELETE', { endpoint: e.oldSubscription.endpoint });
      } catch (_) {
        /* signed out, or offline: the dashboard sets it right the next time it is opened */
      }
    })(),
  );
});
