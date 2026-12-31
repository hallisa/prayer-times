// إصدار ذاكرة التخزين المؤقت — غيّر الرقم عند تحديث التطبيق مستقبلاً
const CACHE_NAME = 'prayer-times-pwa-v1';

// الملفات المحلية الأساسية المطلوب تخزينها فور التثبيت
const LOCAL_ASSETS = [
    './',
    './index.html',
    './manifest.json'
];

// الموارد الخارجية (مكتبة Adhan.js و Tailwind والخطوط) ليعمل التطبيق دون إنترنت
const CDN_ASSETS = [
    'https://cdn.jsdelivr.net/npm/adhan@4.4.3/lib/bundles/adhan.umd.min.js',
    'https://cdn.tailwindcss.com'
];

// 1) مرحلة التثبيت: حفظ الملفات الأساسية في الكاش
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async cache => {
            await cache.addAll(LOCAL_ASSETS);
            // نحاول تخزين ملفات CDN بأمان حتى لا يفشل التثبيت إذا انقطع الإنترنت لحظياً
            await Promise.allSettled(
                CDN_ASSETS.map(url =>
                    fetch(url, { mode: 'cors' })
                        .then(res => { if (res.ok) return cache.put(url, res.clone()); })
                        .catch(() => {})
                )
            );
        }).then(() => self.skipWaiting())
    );
});

// 2) مرحلة التفعيل: حذف الإصدارات القديمة من الكاش والسيطرة على الصفحات المفتوحة
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(
                keys
                    .filter(key => key !== CACHE_NAME)
                    .map(key => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

// 3) اعتراض الطلبات (Offline-First للثوابت + Network-First للصفحة الرئيسية)
self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);

    // استثناء خدمة البحث عن اسم المدينة (Nominatim) من الكاش لتظل محدثة
    if (url.hostname.includes('nominatim.openstreetmap.org')) return;

    // طلبات التنقل وصفحة HTML: نحاول الشبكة أولاً ثم نعود للكاش عند انقطاع الإنترنت
    if (req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html')) {
        event.respondWith(
            fetch(req)
                .then(response => {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
                    return response;
                })
                .catch(() => caches.match('./index.html'))
        );
        return;
    }

    // باقي الملفات (Adhan.js، الخطوط، الأنماط): الكاش أولاً مع تحديث صامت في الخلفية
    event.respondWith(
        caches.match(req).then(cached => {
            const networkFetch = fetch(req)
                .then(response => {
                    if (response && (response.ok || response.type === 'opaque')) {
                        const copy = response.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
                    }
                    return response;
                })
                .catch(() => cached);

            return cached || networkFetch;
        })
    );
});

// 4) فتح أو تركيز نافذة التطبيق عند النقر على الإشعار
self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
            for (const client of clients) {
                if ('focus' in client) return client.focus();
            }
            if (self.clients.openWindow) return self.clients.openWindow('./index.html');
        })
    );
});

// 5) استقبال رسائل تحديث فورية من الصفحة
self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});