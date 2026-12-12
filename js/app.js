import { boot, findByTitle, save, subscribe } from "./store.js";
import { parseRoute, go, setActive } from "./router.js";
import { TYPES, TYPE_LABEL } from "./parser.js";
import { isMediaType } from "./catalog.js";
import { startGate } from "./auth-gate.js";
import { closeMediaSheet, isMediaSheetOpen, openMediaSheet } from "./media-sheet.js";
import { renderHome } from "./views/home.js";
import { renderSearch } from "./views/search.js";
import { renderTags } from "./views/tags.js";
import { renderNode } from "./views/node.js";
import { renderShelves } from "./views/shelves.js";
import { renderSettings } from "./views/settings.js";
import { toast, hideToast } from "./util.js";

const view = document.getElementById("view");
const layer = document.getElementById("sheet-layer");
const form = document.getElementById("capture-form");
const captureText = document.getElementById("capture-text");
const captureType = document.getElementById("capture-type");

for (const select of document.querySelectorAll("select[data-types]")) {
  select.innerHTML = TYPES.map((type) => `<option value="${type}">${TYPE_LABEL[type]}</option>`).join("");
}

const routes = {
  home: renderHome,
  search: renderSearch,
  shelves: renderShelves,
  tags: renderTags,
  node: renderNode,
  settings: renderSettings,
};

const titles = {
  home: "Second Brain — Night Index",
  search: "Search — Second Brain",
  shelves: "Shelves — Second Brain",
  tags: "Tags — Second Brain",
  node: "Node — Second Brain",
  settings: "Settings — Second Brain",
};

let booted = false;

function render() {
  const route = parseRoute();
  if (!routes[route.name]) {
    location.replace("#/home");
    return;
  }
  setActive(route.name);
  try {
    routes[route.name](view, route);
  } catch (error) {
    console.error(error);
    view.innerHTML = `<div class="error-banner" role="alert"><span aria-hidden="true">!</span><span>This view could not be drawn. Your data is untouched — reload to try again.</span></div>`;
  }
  document.title = titles[route.name] ?? titles.home;
  if (booted) {
    window.scrollTo({ top: 0, behavior: "instant" });
    view.scrollTo({ top: 0, behavior: "instant" });
  }
}

let lastFocus = null;
let sheetOpen = false;
let ignoreSheetClickUntil = 0;

function openSheet() {
  if (sheetOpen) {
    captureText.focus({ preventScroll: true });
    return;
  }
  sheetOpen = true;
  lastFocus = document.activeElement;
  // Touch opens the sheet on pointerup; the click the browser fires afterwards lands
  // on whatever now sits under the finger, which would hit a sheet control by accident.
  ignoreSheetClickUntil = Date.now() + 400;
  layer.hidden = false;
  layer.removeAttribute("aria-hidden");
  document.body.style.overflow = "hidden";
  requestAnimationFrame(() => captureText.focus({ preventScroll: true }));
}

function closeSheet() {
  const wasOpen = sheetOpen;
  sheetOpen = false;
  layer.hidden = true;
  layer.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  const target = lastFocus;
  lastFocus = null;
  if (wasOpen && target && document.contains(target) && typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }
}

function resetSheet() {
  form.reset();
  captureType.value = "thought";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const raw = captureText.value.replace(/\r\n/g, "\n").trim();
  if (!raw) {
    captureText.focus();
    return;
  }
  const [first, ...rest] = raw.split("\n");
  const title = first.trim();
  const content = rest.join("\n").trim();
  const node = save({ title, type: captureType.value, content, tags: [] });
  const isMedia = isMediaType(node.type);
  closeSheet();
  resetSheet();
  if (parseRoute().name !== "home") go("/home");
  else render();
  toast(isMedia ? "Captured — add details" : "Captured", {
    label: isMedia ? "Add media details" : "Open",
    run: () => go(isMedia ? `/node/${node.id}?edit=1` : `/node/${node.id}`),
  });
});

const fab = document.getElementById("fab");
let fabHandledAt = 0;

function activateFab(event) {
  const now = Date.now();
  if (now - fabHandledAt < 500) return;
  fabHandledAt = now;
  event.preventDefault();
  openSheet();
}

fab.addEventListener("click", activateFab);

fab.addEventListener("pointerup", (event) => {
  if (event.pointerType === "mouse") return;
  activateFab(event);
});

document.addEventListener("click", (event) => {
  if (layer.contains(event.target) && Date.now() < ignoreSheetClickUntil) {
    ignoreSheetClickUntil = 0;
    event.preventDefault();
    return;
  }

  const media = event.target.closest("[data-open-media]");
  if (media) {
    event.preventDefault();
    if (!layer.hidden) closeSheet();
    openMediaSheet(media.dataset.openMediaGroup);
    return;
  }

  const open = event.target.closest("[data-open-capture]");
  if (open) {
    event.preventDefault();
    openSheet();
    return;
  }

  if (event.target.closest("[data-close-sheet]")) {
    closeSheet();
    return;
  }

  const tag = event.target.closest("[data-tag]");
  if (tag) {
    event.preventDefault();
    go(`/search?tag=${encodeURIComponent(tag.dataset.tag)}`);
    return;
  }

  const create = event.target.closest("[data-create-link]");
  if (create) {
    event.preventDefault();
    const title = create.dataset.createLink.trim();
    if (!title) return;
    const existing = findByTitle(title);
    const node = existing ?? save({ title, type: "thought", content: "", tags: [] });
    toast(existing ? "Already in the brain" : "Created node");
    go(`/node/${node.id}`);
  }
});

layer.addEventListener("mousedown", (event) => {
  if (event.target === layer) closeSheet();
});

document.addEventListener("keydown", (event) => {
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");

  if (event.key === "Escape") {
    if (isMediaSheetOpen()) {
      closeMediaSheet();
      return;
    }
    if (!layer.hidden) {
      closeSheet();
      return;
    }
    hideToast();
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    const openTag = document.getElementById("capture-text");
    if (!layer.hidden) {
      openTag.focus();
      return;
    }
    go("/search");
    requestAnimationFrame(() => document.getElementById("search-input")?.focus());
    return;
  }

  if (!inField && !event.metaKey && !event.ctrlKey && event.key === "/") {
    event.preventDefault();
    go("/search");
    requestAnimationFrame(() => document.getElementById("search-input")?.focus());
  }
});

window.addEventListener("sb:agent-blocked", () => {
  toast("Brain Agent arrives in step 3 — use + to capture for now");
});

subscribe(() => {
  if (!booted) return;
  if (!layer.hidden || isMediaSheetOpen()) return;
  render();
});

window.addEventListener("hashchange", () => {
  if (isMediaSheetOpen()) closeMediaSheet();
  if (sheetOpen) closeSheet();
  render();
});

booted = false;

startGate({
  onSignedIn: () => {
    boot();
    if (layer.hidden === false && !sheetOpen) {
      layer.hidden = true;
      document.body.style.overflow = "";
    }
    booted = true;
    render();
  },
});

if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {
        /* offline caching is a bonus, not a requirement */
      });
  });

  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    if (sessionStorage.getItem("sb:sw-ready")) location.reload();
    else sessionStorage.setItem("sb:sw-ready", "1");
  });
}
