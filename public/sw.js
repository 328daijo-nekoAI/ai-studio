// 通知だけをするサービスワーカー。キャッシュはしない・fetch は触らない。
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const d = event.data;
  if (!d || d.type !== 'notify') return;
  event.waitUntil(
    self.registration.showNotification(String(d.title || 'AIスタジオ'), {
      body: String(d.body || ''),
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: 'ai-studio-job',
      renotify: true,
      vibrate: [200, 100, 200],
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) return c.focus();
      }
      return self.clients.openWindow('/');
    })
  );
});
