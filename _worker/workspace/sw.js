// Service worker of the staff workspace: phone notifications for agenda reminders only (Workspace V2
// Phase 3, owner decision 2). Registered only when someone turns notifications on. No caching and no
// fetch handler: the page always loads from the network, behind Cloudflare Access.
//
// Pushes carry no data. On a push this worker asks the workspace which reminders are open, over the
// person's own signed-in session, and shows them. If the session has expired it shows a general
// notice instead (a push must always show something).
'use strict';

var API = '/api/workspace/agenda/reminders';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });

function clock(iso) {
  try { return new Date(iso).toLocaleTimeString('ar-IQ', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }); } catch (e) { return ''; }
}
function day(e) { return e.all_day ? e.start_date : new Date(Date.parse(e.start_at) + 3 * 3600000).toISOString().slice(0, 10); }
function when(e) {
  if (e.all_day) return 'طوال اليوم، ' + new Date(e.start_date + 'T12:00:00Z').toLocaleDateString('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return 'الساعة ' + clock(e.start_at) + ' بتوقيت بغداد';
}

self.addEventListener('push', function (event) {
  // says which device this is, so a test notification shows on the device it was meant for
  event.waitUntil(self.registration.pushManager.getSubscription().catch(function () { return null; }).then(function (sub) {
    return fetch(API, { method: 'POST', credentials: 'include', redirect: 'manual', body: JSON.stringify({ endpoint: sub ? sub.endpoint : '' }),
      headers: { 'X-AB-WS': '1', Accept: 'application/json', 'Content-Type': 'application/json' } });
  })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (d) {
      var list = [];
      if (d && d.test) list.push({ title: 'تنبيه تجريبي', body: 'التنبيهات تعمل على هذا الجهاز.', tag: 'test', url: '#/agenda' });
      var open = d && d.reminders ? d.reminders : [];
      // the reminders this push was sent for (the server says which); older ones were shown before
      var ids = d && d.fresh ? d.fresh : [];
      var fresh = open.filter(function (e) { return ids.indexOf(e.id) >= 0; });
      (fresh.length ? fresh : list.length ? [] : open).slice(0, 3).forEach(function (e) {
        list.push({ title: 'تذكير: ' + e.title, body: when(e) + (e.location ? ' · ' + e.location : ''), tag: 'ev-' + e.id + '-' + e.remind_at, url: '#/agenda/day/' + day(e) });
      });
      if (!list.length) list.push({ title: 'أجندة مجموعة البحراني', body: d ? 'لديك تذكير في الأجندة.' : 'لديك تذكير في الأجندة. افتح مساحة العمل لعرضه.', tag: 'agenda', url: '#/agenda' });
      return Promise.all(list.map(function (n) {
        return self.registration.showNotification(n.title, { body: n.body, tag: n.tag, lang: 'ar', dir: 'rtl', icon: '/images/favicon-192.png', badge: '/images/favicon-96.png', data: { url: n.url } });
      }));
    }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var hash = (event.notification.data && event.notification.data.url) || '#/agenda';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (wins) {
    for (var i = 0; i < wins.length; i++) {
      if (wins[i].url.indexOf('/workspace/') >= 0) { wins[i].postMessage({ open: hash }); return wins[i].focus(); }
    }
    return self.clients.openWindow('/workspace/' + hash);
  }));
});
