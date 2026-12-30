// Service worker: keeps the app itself available with no signal, and shows push notifications.
// Your data's offline storage is handled separately by Firebase (or the phone, in local mode).
//
// The one line to change per app: VERSION. Bump it whenever you publish changed files,
// so phones pick up the update. Add any new files you create to APP_FILES.
const VERSION = 'meal-planner-v22';
const APP_FILES = ['./app.js', './styles.css', './ingredients.js', './recipe-pdf.js'];

// Shared, identical in every app below this line.
const CORE_FILES = [
  './', './index.html', './app.config.js', './firebase-config.js', './manifest.webmanifest',
  './core/framework.js', './core/util.js', './core/store-local.js', './core/store-firebase.js', './core/push.js', './core/base.css',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];
const FIREBASE_CDN = 'https://www.gstatic.com/firebasejs/';
const FONTS = ['https://fonts.googleapis.com/', 'https://fonts.gstatic.com/'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // cache: 'reload' skips the browser's HTTP cache so a new version never caches old files
    await cache.addAll([...CORE_FILES, ...APP_FILES].map((u) => new Request(u, { cache: 'reload' })));
    // Pre-fetch the Firebase libraries so the very first offline open works.
    // (Service workers can't import modules, so read the settings out of the files' text.)
    try {
      const cfg = await (await fetch('./firebase-config.js')).text();
      const app = await (await fetch('./app.config.js')).text();
      const version = cfg.match(/FIREBASE_VERSION\s*=\s*['"]([^'"]+)/)?.[1];
      const configured = !/firebaseConfig\s*=\s*null/.test(cfg);
      const push = /push:\s*\{\s*enabled:\s*true/.test(app);
      const libs = ['firebase-app.js', 'firebase-firestore.js', 'firebase-auth.js', ...(push ? ['firebase-messaging.js'] : [])];
      if (version && configured) await cache.addAll(libs.map((f) => `${FIREBASE_CDN}${version}/${f}`));
    } catch { /* fetched and cached on first use instead */ }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Stale-while-revalidate: answer instantly from the cache (no waiting on weak signal),
// then refresh the cache in the background when there is signal.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = req.url.startsWith(FIREBASE_CDN) || FONTS.some((f) => req.url.startsWith(f));
  if (!sameOrigin && !cdn) return; // leave Firestore and sign-in traffic alone

  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = req.mode === 'navigate' ? './index.html' : req;
    const cached = await cache.match(key, { ignoreSearch: req.mode === 'navigate' });
    const network = fetch(req).then((res) => {
      if (res.ok || res.type === 'opaque') cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { e.waitUntil(network); return cached; }
    return (await network) || new Response('Offline', { status: 503, statusText: 'Offline' });
  })());
});

// ---- Push notifications (sent by the Cloud Function in /functions; harmless when unused) ----
self.addEventListener('push', (e) => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch { msg = { data: { body: e.data?.text() || '' } }; }
  const d = msg.data || msg.notification || msg;
  e.waitUntil(self.registration.showNotification(d.title || 'New update', {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: d.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find((c) => c.url.startsWith(self.registration.scope));
    if (open) return open.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
