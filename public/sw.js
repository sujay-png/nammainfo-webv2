/* Namma Info service worker.
 * Kept deliberately minimal: it makes the dashboard installable and shows
 * push notifications. It does NOT cache anything, so users
 * always get the latest version and nothing can go stale. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Pass-through for page loads (needed by some older Android Chrome versions
// to allow installing). If the phone is offline, show a tiny notice.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#0a0a0a;color:#fafafa;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center"><div><h2>You are offline</h2><p style="opacity:.6">Connect to the internet to open Namma Info.</p></div></body>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } }
        )
    )
  );
});

// Alerts sent by src/lib/push/send.ts. Arrive even when the site is closed.
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {}
  // Always show something: phones withdraw permission after silent pushes.
  event.waitUntil(
    self.registration.showNotification(message.title || "Namma Info", {
      body: message.body || "",
      icon: "/icons/icon-192.png",
      tag: message.tag,
      renotify: Boolean(message.tag),
      data: { url: message.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).pathname === target.pathname);
      if (open) return open.focus();
      return self.clients.openWindow(target.href);
    })()
  );
});
