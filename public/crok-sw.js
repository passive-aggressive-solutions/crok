/* CROK phone ring. Push and notification clicks only. The network stays the source. */
self.addEventListener("fetch", () => {
  /* Chrome installs a home-screen app when a fetch listener is present. */
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const tag = String(data.tag || "crok-call").slice(0, 32);
  const title = String(data.title || "CROK call").slice(0, 120);
  event.waitUntil(
    (async () => {
      const open = await self.registration.getNotifications({ tag });
      if (data.kind === "close" && !data.missed) {
        for (const note of open) note.close();
        return;
      }
      for (const note of open) note.close();
      const call = data.kind === "call";
      await self.registration.showNotification(title, {
        tag,
        renotify: call,
        requireInteraction: call,
        data: {
          conversationId: Number(data.conversationId) || 0,
          ringId: Number(data.ringId) || 0,
          kind: data.kind || "",
        },
        actions: call
          ? [
              { action: "answer", title: "Answer" },
              { action: "decline", title: "Decline" },
            ]
          : [],
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  if (event.action === "decline" && data.ringId) {
    event.waitUntil(
      fetch("/api/call-ring", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "decline", ringId: data.ringId }),
      }),
    );
    return;
  }
  const id = Number(data.conversationId);
  const url = id > 0 ? `/chat?call=${id}&accept=1` : "/chat";
  event.waitUntil(self.clients.openWindow(url));
});
