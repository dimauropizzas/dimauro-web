// Service worker · Gestión de Mesas Casa Di Mauro (solo avisos push + arranque instalable)
const CACHE = 'cdm-equipo-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Red primero (el estado de las mesas nunca debe venir de caché); la caja del HTML solo sirve sin conexión.
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin || !r.url.includes('/equipo/')) return;
  e.respondWith(fetch(r).then((res) => { const c = res.clone(); caches.open(CACHE).then((x) => x.put(r, c)); return res; }).catch(() => caches.match(r)));
});
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch (_) { d = { titulo: 'Casa Di Mauro', cuerpo: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'Casa Di Mauro', {
    body: d.cuerpo || '', tag: d.tag || 'llamado', renotify: true, requireInteraction: !!d.urgente,
    vibrate: [300, 150, 300, 150, 600], icon: '/equipo/icon-192.png', badge: '/equipo/icon-192.png', data: { url: d.url || '/equipo/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/equipo/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.includes('/equipo/') && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
