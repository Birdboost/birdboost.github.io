// The Flock: shows Birdboost notifications on the phone, even when it's locked.
// It doesn't store pages offline, so ambassadors always see the latest portal.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = { body: e.data && e.data.text() }; }
  const opts = {
    body: m.body || "",
    icon: "/portal/icon-192.png",
    badge: "/portal/badge.png",
    tag: m.tag || undefined,
    renotify: !!m.tag,
    data: { url: m.url || "/portal/#home" },
  };
  if (m.image) opts.image = m.image;
  e.waitUntil(self.registration.showNotification(m.title || "Birdboost", opts));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/portal/#home", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).pathname.startsWith("/portal/") && !new URL(w.url).pathname.startsWith("/portal/admin")) {
        await w.focus();
        w.postMessage({ type: "bb-open", url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

// If the phone renews its notification address, keep it.
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    wins.forEach((w) => w.postMessage({ type: "bb-resubscribe" }));
  })());
});
