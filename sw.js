// Notifications de My Assistant (pas de cache).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.titre || "My Assistant", { body: d.corps || "", icon: "icon-192.png", vibrate: [200, 100, 200] }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(l => {
    const f = l.find(c => c.url.includes("/MonAssistant/"));
    return f ? f.focus() : clients.openWindow("./");
  }));
});
