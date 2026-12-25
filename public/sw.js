/* dropin service worker.
 * - Opens with no connection (the camera screen), network first.
 * - Push: the server sends an empty push; this asks /api/feed what's new and
 *   shows one notification (replacing the last), plus the app badge.
 * Never caches /api. Bump CACHE when the shell files change. */
const CACHE = "dropin-v14";
const SHELL = ["/", "/app.js", "/app.css", "/pwa/icon.svg", "/uu-typewriter.woff2", "/courier-prime-400.woff2", "/courier-prime-400-italic.woff2", "/courier-prime-700.woff2"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/cdn-cgi/")) return;
  const key = req.mode === "navigate" ? "/" : url.pathname;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === "basic") (await caches.open(CACHE)).put(key, res.clone());
      return res;
    } catch {
      return (await (await caches.open(CACHE)).match(key)) || Response.error();
    }
  })());
});

const WORD = { photo: "a photo", video: "a video", voice: "a voice note", note: "a note", song: "a song" };
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let title = "dropin", body = "Something new";
    try {
      const r = await fetch("/api/feed", { credentials: "same-origin" });
      if (r.ok) {
        const { posts = [] } = await r.json();
        const fresh = posts.filter((p) => p.unseen);
        const last = fresh[fresh.length - 1];
        if (last) {
          title = last.by.name;
          body = last.kind === "note" ? last.text.slice(0, 120) : `sent ${WORD[last.kind] || "something"}`;
          if (fresh.length > 1) body += ` · ${fresh.length} new`;
        }
        if (self.navigator.setAppBadge) self.navigator.setAppBadge(fresh.length).catch(() => {});
      }
    } catch { /* offline or signed out: the plain notification still shows */ }
    const open = await self.clients.matchAll({ type: "window" });
    open.forEach((c) => c.postMessage("refresh"));
    await self.registration.showNotification(title, { body, tag: "dropin", renotify: true, icon: "/pwa/icon-192.png", badge: "/pwa/icon-192.png" });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open[0]) { await open[0].focus(); open[0].postMessage("refresh"); return; }
    await self.clients.openWindow("/#stack");
  })());
});
