/* lecApp service worker — makes the app installable and usable offline.
   - navigation (HTML): network first, falls back to the cached shell
   - build assets (hashed): cache first, they never change name
   - cross-origin requests (Firestore, Auth): ignored, handled by the SDK */

const CACHE_NAME = 'lecapp-v8';

// Assets the launcher needs to draw the app icon in the device's app list:
// the manifest plus every icon, cached at install time so the logo resolves
// even on the first offline launch after installation.
const PRECACHE_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icons/icon.svg',
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((store) => store.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Push notifications (FCM Web Push): display in the system notification
// panel even when the app is closed. The payload comes from the Cloud
// Function triggered on mass creation (see functions/index.js).
//
// Data-only message (no `notification` block) so this service worker alone
// decides when to display something: FCM would otherwise auto-display the
// notification even though the open app already showed its own.
self.addEventListener('push', (event) => {
  const payload = { title: 'lecApp', body: 'Nouvelle messe programmée', url: '/', massId: null };
  try {
    const data = event.data ? event.data.json() : null;
    // FCM wraps a data-only message as { data: {...}, from, fcmMessageId }.
    const raw = (data && data.data) || data || {};
    const notification = (data && data.notification) || {};
    payload.title = raw.title || notification.title || payload.title;
    payload.body = raw.body || notification.body || payload.body;
    payload.url = raw.url || notification.url || (notification.click_action || '/');
    payload.massId = raw.massId || raw.mass_id || null;
  } catch (e) {
    // Non-JSON payload: keep the defaults.
  }

  event.waitUntil(
    (async () => {
      // Toujours afficher, même si une fenêtre est visible :
      //  - iOS/Safari retire l'autorisation à un site qui reçoit un push sans
      //    rien afficher ;
      //  - le tag commun avec la notification locale (`mass-<id>`, voir
      //    src/lib/notifications.ts) fait que les deux se remplacent au lieu
      //    de s'empiler.
      await self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: payload.massId ? `mass-${payload.massId}` : 'lecapp-mass',
        // SON : l'API Notifications n'expose pas d'option `sound`. C'est le
        // canal système « par défaut » qui sonne, à condition que `silent`
        // reste false — sinon le navigateur range l'alerte dans un canal muet
        // (Android surtout, où le canal est mémorisé par le système).
        // `renotify: false` évite de re-sonner quand la notification locale de
        // l'app (même tag `mass-<id>`) est simplement remplacée.
        silent: false,
        renotify: false,
        vibrate: [200, 100, 200],
        timestamp: Date.now(),
        data: { url: payload.url, massId: payload.massId },
      });
    })(),
  );
});

// Tapping the notification opens (or focuses) the app.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const cache = caches.open(CACHE_NAME).then((store) => store.put.bind(store));

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          cache.then((put) => put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match('/'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((response) => {
          const copy = response.clone();
          cache.then((put) => put(request, copy));
          return response;
        }),
    ),
  );
});