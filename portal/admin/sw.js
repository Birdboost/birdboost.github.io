// Birdboost admin: shows new shop orders and chat messages on an admin's phone,
// even when it's locked. Separate from the ambassador portal's notifications, so
// switching one off doesn't switch off the other. It doesn't store any pages.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = {}; }
  e.waitUntil(self.registration.showNotification(m.title || "Birdboost admin", {
    body: m.body || "",
    icon: "/portal/icon-192.png",
    badge: "/portal/badge.png",
    tag: m.tag || undefined,
    renotify: !!m.tag,
    data: { url: m.url || "/portal/admin/" },
  }));
});

const adminWindows = async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
  .filter((w) => new URL(w.url).pathname.startsWith("/portal/admin"));

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/portal/admin/", self.location.origin).href;
  e.waitUntil((async () => {
    const [w] = await adminWindows();
    if (w) { await w.focus(); w.postMessage({ type: "bb-open", url }); return; }
    await self.clients.openWindow(url);
  })());
});

// If the phone renews its notification address, keep it.
self.addEventListener("pushsubscriptionchange", (e) => e.waitUntil(adminWindows().then((ws) => ws.forEach((w) => w.postMessage({ type: "bb-resubscribe" })))));
