/* ==========================================================
   push.js
   تفعيل الإشعارات في هذا الجهاز (Service Worker + Push).
   ========================================================== */

// المفتاح يجي من الخادم بصيغة base64، والمتصفح يحتاجو كأرقام
function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// نسجلو الـservice worker (يخدم غير في localhost أو HTTPS)
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return Promise.resolve(null);
  return navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .catch(() => null);
}

// الحالة: 'insecure' | 'unsupported' | 'denied' | 'off' | 'on'
async function getPushState() {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';

  const registration = await registerServiceWorker();
  if (!registration) return 'unsupported';

  const subscription = await registration.pushManager.getSubscription();
  return subscription && Notification.permission === 'granted' ? 'on' : 'off';
}

// نطلبو الإذن، نشتركو، ونعلمو الخادم
async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';

  const registration = await registerServiceWorker();
  if (!registration) return 'unsupported';

  const { key } = await api('/api/push/key');
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  await api('/api/push/subscribe', { method: 'POST', body: subscription.toJSON() });
  return 'on';
}

async function disablePush() {
  const registration = await registerServiceWorker();
  const subscription = registration && await registration.pushManager.getSubscription();
  if (!subscription) return;
  try {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: subscription.endpoint } });
  } catch (e) { /* نكملو */ }
  await subscription.unsubscribe();
}