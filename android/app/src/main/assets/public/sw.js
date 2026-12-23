/* Lightweight PATH notification service worker.
 * Strictly handles push notifications and deep-link clicks without interfering
 * with API requests or development reloads.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'PATH', body: event.data.text() };
  }

  const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title : 'PATH';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const tag = typeof payload.tag === 'string' ? payload.tag : 'path-notification';
  const notificationId =
    typeof payload.notificationId === 'string' && payload.notificationId.trim()
      ? payload.notificationId.trim()
      : null;
  const target = payload.target && typeof payload.target === 'object' ? payload.target : null;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/path-icon.svg',
      badge: '/path-icon.svg',
      data: { notificationId, target },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const notificationId = typeof data.notificationId === 'string' ? data.notificationId : null;
  const target = data.target && typeof data.target === 'object' ? data.target : null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'PATH_NOTIFICATION_CLICK', notificationId, target });
          return;
        }
      }
      if (self.clients.openWindow) {
        const params = new URLSearchParams();
        if (notificationId) params.set('nId', notificationId);
        if (target && target.screen) params.set('nScreen', String(target.screen));
        if (target && target.section) params.set('nSection', String(target.section));
        if (target && target.subtab) params.set('nSubtab', String(target.subtab));
        if (target && target.classroomId) params.set('nClassroom', String(target.classroomId));
        if (target && target.itemId) params.set('nItem', String(target.itemId));
        const query = params.toString();
        return self.clients.openWindow(query ? `/?${query}` : '/');
      }
    }),
  );
});
