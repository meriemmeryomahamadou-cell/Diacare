/* ==========================================================
   sw.js - Service Worker
   يستقبل الإشعارات من الخادم حتى والتطبيق مسكر.
   ========================================================== */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// وصل إشعار من الخادم: نعرضوه
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }

  event.waitUntil(
    self.registration.showNotification(data.title || 'DiaCare', {
      body: data.body || '',
      tag: data.tag || 'diacare',     // نفس الـtag: الإشعار الجديد يعوّض القديم
      renotify: true,                 // ويرن من جديد
      requireInteraction: true,       // يبقى ظاهر حتى تضغطي عليه
      data: { hash: data.hash || '' },
    })
  );
});

// ضغطتي على الإشعار: نفتحو التطبيق في الصفحة المناسبة
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const hash = (event.notification.data && event.notification.data.hash) || '';

  event.waitUntil((async () => {
    const scope = self.registration.scope;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

    for (const win of windows) {                    // التطبيق مفتوح؟ نركزو عليه
      if (win.url.startsWith(scope)) {
        await win.focus();
        win.postMessage({ go: hash.replace('#', '') });
        return;
      }
    }
    await self.clients.openWindow(scope + 'index.html' + hash);   // مسكر؟ نفتحوه
  })());
});