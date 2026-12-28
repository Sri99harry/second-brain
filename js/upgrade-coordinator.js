// Load the app graph only after checking the installed shell. An old v74
// controller cannot answer GET_VERSION, so never run new code against it.
import { CLIENT_BUILD_ID, CLIENT_CACHE_NAME, CLIENT_VERSION } from "./version-check.js";

function matchesShell(info) {
  return info?.buildId === CLIENT_BUILD_ID && info.clientVersion === CLIENT_VERSION &&
    info.cacheName === CLIENT_CACHE_NAME;
}

export async function queryControllerVersion(controller, { timeoutMs = 1000, MessageChannelCtor = globalThis.MessageChannel } = {}) {
  if (!controller || typeof controller.postMessage !== "function" || typeof MessageChannelCtor !== "function") {
    return null;
  }
  return new Promise((resolve) => {
    const channel = new MessageChannelCtor();
    const cleanup = () => {
      try { channel.port1.close?.(); } catch { /* ignore */ }
      try { channel.port2.close?.(); } catch { /* ignore */ }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      cleanup();
      resolve(event?.data && typeof event.data === "object" ? event.data : null);
    };
    try {
      controller.postMessage({ type: "GET_VERSION" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      cleanup();
      resolve(null);
    }
  });
}

export async function coordinateUpgrade({ workers, build, start, pause, reload, notify, canReload = () => true }) {
  let registration;
  let applying = false;
  let reloaded = false;
  const initial = workers?.controller;
  function reloadOnce() {
    if (reloaded) return;
    reloaded = true;
    pause();
    reload();
  }
  async function upgrade() {
    if (applying || reloaded) return;
    if (!canReload()) return notify("pending", upgrade);
    if (!registration?.waiting) {
      if (!registration) return reloadOnce();
      try { await registration.update(); } catch { notify("offline", upgrade); }
      return;
    }
    applying = true;
    pause();
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  }
  const offer = () => notify("available", upgrade);
  function watch() {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed" && workers.controller) offer();
    });
  }
  if (workers) {
    workers.addEventListener("controllerchange", async () => {
      if (!initial && !applying && matchesShell(await queryControllerVersion(workers.controller))) return;
      reloadOnce(); // Includes #/home. Durable store keys stay intact.
    });
    workers.addEventListener("message", event => {
      if (event.data?.type === "OTHER_CLIENTS") {
        applying = false;
        notify("other-tabs", upgrade);
      }
    });
    try {
      registration = await workers.register("./sw.js", { updateViaCache: "none" });
    } catch {
      registration = await workers.getRegistration?.().catch(() => null);
    }
    if (registration) {
      registration.addEventListener("updatefound", watch);
      watch();
      if (registration.waiting) offer();
    }
  }
  const controller = workers?.controller;
  const info = controller && await queryControllerVersion(controller);
  if (reloaded) return;
  if (build !== CLIENT_BUILD_ID || controller !== workers?.controller || (controller && !matchesShell(info))) {
    pause();
    notify("mixed", upgrade);
    return;
  }
  await start();
}

if (typeof document !== "undefined") {
  let pending;
  const messages = {
    available: "An update is ready. Save open edits before updating.",
    mixed: "App files are from different versions. Update before opening.",
    offline: "Connect to check for updates.",
    pending: "Finish saving local work before updating.",
    "other-tabs": "Sync paused. Close other Second Brain tabs, then update.",
    "update-required": "Sync paused. An update is needed to protect newer records.",
    "update-recommended": "A newer version is available.",
    "waiting-for-policy": "Saved locally. Waiting for an online compatibility check.",
    "policy-unavailable": "Sync paused. The compatibility check failed. Retry when online.",
  };
  const banner = document.createElement("button");
  banner.type = "button";
  banner.hidden = true;
  banner.style.cssText = "position:fixed;z-index:2147483647;bottom:1rem;left:5%;width:90%;padding:1rem;color:white;background:#322b55;border-radius:1rem";
  document.body.append(banner);
  function notify(status, action) {
    if (action) pending = action;
    if (status === "compatible" && pending) status = "available";
    banner.hidden = !messages[status];
    banner.textContent = (messages[status] ?? "") + (pending ? " Update" : " Retry");
    banner.onclick = () => {
      if (!confirm("Save any open edits first. Continue with the update or reload?")) return;
      if (pending) pending();
      else if (canReload()) {
        window.dispatchEvent(new Event("sb:pause-for-update"));
        location.reload();
      } else notify("pending");
    };
  }
  window.addEventListener("sb:compatibility", event => notify(event.detail));
  window.addEventListener("sb:sync", event => {
    if (event.detail.status === "update-required") notify("update-required");
  });
  window.addEventListener("sb:check-update", async () => {
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.update().catch(() => notify("offline"));
  });
  const canReload = () => window.dispatchEvent(new Event("sb:before-update", { cancelable: true }));
  coordinateUpgrade({
    canReload,
    workers: navigator.serviceWorker,
    build: document.querySelector('meta[name="sb-build"]')?.content,
    start: () => import("./app.js"),
    pause: () => window.dispatchEvent(new Event("sb:pause-for-update")),
    reload: () => location.reload(),
    notify,
  }).catch(() => notify("offline"));
}
