// إصدار ذاكرة التخزين المؤقت — تم رفعه إلى v2 لتحديث التطبيق تلقائياً على الأجهزة المثبتة
const CACHE_NAME = 'prayer-times-pwa-v2';

// الملفات الأساسية المطلوب تخزينها للعمل بدون إنترنت (Offline-First)
const CORE_ASSETS = [
    './',
    './index.html',
    './manifest.json'
];

// الموارد الخارجية (مكتبة الحساب الفلكي والواجهة) تُخزّن بأمان دون تعطيل التثبيت عند الفشل
const EXTERNAL_ASSETS = [
    'https://cdn.jsdelivr.net/npm/adhan@4.4.3/lib/bundles/adhan.umd.min.js',
    'https://cdn.tailwindcss.com'
];

// أيقونة الإشعار المدمجة للعمل دون اتصال بالإنترنت
const SW_ICON_DATA_URI = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' rx='42' fill='%23059669'/%3E%3Cpath d='M108 42a52 52 0 1 0 42 84A44 44 0 1 1 108 42z' fill='%23fef3c7'/%3E%3Ccircle cx='128' cy='62' r='6' fill='%23fef3c7'/%3E%3C/svg%3E";

// جدول التنبيهات الاحتياطي داخل Service Worker (يُفعّل فقط إذا تأخرت الصفحة 15 ثانية)
let scheduledAlerts = [];
let swBackupTimer = null;
const swFiredTags = new Set();

function formatArabicMinutesSw(minutes, useArabicDigits) {
    const n = Math.max(1, Math.round(Number(minutes) || 1));
    const fmt = v => (useArabicDigits ? String(v).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]) : String(v));
    if (n === 1) return 'دقيقة واحدة';
    if (n === 2) return 'دقيقتان';
    if (n >= 3 && n <= 10) return `${fmt(n)} دقائق`;
    return `${fmt(n)} دقيقة`;
}

async function checkSwBackupAlerts() {
    const nowMs = Date.now();
    const BACKUP_GRACE_MS = 15000;
    let nextWakeMs = Infinity;

    for (const alert of scheduledAlerts) {
        if (swFiredTags.has(alert.tag)) continue;

        const fireAtMs = alert.targetMs + BACKUP_GRACE_MS;
        const expireAtMs = alert.type === 'pre'
            ? alert.prayerTimeMs
            : alert.targetMs + 5 * 60000;

        if (nowMs >= expireAtMs) {
            swFiredTags.add(alert.tag);
            continue;
        }

        if (nowMs >= fireAtMs) {
            swFiredTags.add(alert.tag);
            let body = alert.body || '';
            if (alert.type === 'pre') {
                const remMin = Math.max(1, Math.min(alert.preMinutes, Math.ceil((alert.prayerTimeMs - nowMs) / 60000)));
                const remText = formatArabicMinutesSw(remMin, alert.useArabicDigits);
                body = alert.prayerKey === 'sunrise'
                    ? `يتبقى ${remText} على وقت الشروق (${alert.formattedTime})`
                    : `يتبقى ${remText} على أذان ${alert.prayerName} (${alert.formattedTime})`;
            }
            try {
                await self.registration.showNotification(alert.title, {
                    body,
                    icon: SW_ICON_DATA_URI,
                    badge: SW_ICON_DATA_URI,
                    dir: 'rtl',
                    lang: 'ar',
                    tag: alert.tag,
                    renotify: false,
                    requireInteraction: true,
                    vibrate: [200, 100, 200]
                });
            } catch (_) {}
        } else if (fireAtMs < nextWakeMs) {
            nextWakeMs = fireAtMs;
        }
    }

    if (swBackupTimer) {
        clearTimeout(swBackupTimer);
        swBackupTimer = null;
    }

    if (isFinite(nextWakeMs)) {
        const delay = Math.min(60000, Math.max(1000, nextWakeMs - Date.now()));
        swBackupTimer = setTimeout(checkSwBackupAlerts, delay);
    }
}

// 1) تثبيت Service Worker وتخزين الملفات الأساسية في الكاش
self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await Promise.allSettled(CORE_ASSETS.map(url => cache.add(url)));
        await Promise.allSettled(
            EXTERNAL_ASSETS.map(url =>
                fetch(url, { mode: 'cors' })
                    .then(res => { if (res && res.ok) return cache.put(url, res); })
                    .catch(() => {})
            )
        );
        self.skipWaiting();
    })());
});

// 2) تفعيل النسخة الجديدة وحذف أي كاش قديم
self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(
            keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
        );
        await self.clients.claim();
    })());
});

// 3) التعامل الذكي مع طلبات الشبكة (Network-first للصفحة، Cache-first للموارد)
self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (!url.protocol.startsWith('http')) return;

    // عدم تخزين طلبات تحديد اسم المدينة عبر Nominatim
    if (url.hostname.includes('nominatim.openstreetmap.org')) return;

    // للصفحة الرئيسية: الشبكة أولاً مع تحديث الكاش، ثم العودة للنسخة المخزنة عند الانقطاع
    if (req.mode === 'navigate' || url.pathname.endsWith('index.html')) {
        event.respondWith((async () => {
            try {
                const fresh = await fetch(req);
                if (fresh && fresh.ok) {
                    const cache = await caches.open(CACHE_NAME);
                    cache.put('./index.html', fresh.clone());
                }
                return fresh;
            } catch (_) {
                const cached = await caches.match('./index.html');
                return cached || caches.match('./') || new Response('التطبيق غير متصل بالإنترنت حالياً.', {
                    status: 503,
                    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                });
            }
        })());
        return;
    }

    // لباقي الملفات والمكتبات: الكاش أولاً مع تحديث صامت في الخلفية
    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(req);

        const networkPromise = fetch(req)
            .then(res => {
                if (res && (res.ok || res.type === 'opaque')) {
                    cache.put(req, res.clone());
                }
                return res;
            })
            .catch(() => null);

        if (cached) {
            event.waitUntil(networkPromise);
            return cached;
        }
        const net = await networkPromise;
        return net || new Response('', { status: 504 });
    })());
});

// 4) فتح التطبيق أو التركيز عليه عند الضغط على الإشعار
self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil((async () => {
        const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clientList) {
            if ('focus' in client) return client.focus();
        }
        if (self.clients.openWindow) return self.clients.openWindow('./index.html');
    })());
});

// 5) استقبال رسائل تحديث فورية وجدولة التنبيهات الاحتياطية من الصفحة
self.addEventListener('message', event => {
    const data = event.data;
    if (!data) return;

    if (data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    } else if (data.type === 'ALERT_FIRED' && data.tag) {
        swFiredTags.add(data.tag);
    } else if (data.type === 'SCHEDULE_ALERTS' && Array.isArray(data.alerts)) {
        scheduledAlerts = data.alerts;
        if (swFiredTags.size > 100) swFiredTags.clear();
        checkSwBackupAlerts();
    }
});
