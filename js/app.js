import { boot, findByTitle, save, subscribe } from "./store.js";
import { parseRoute, go, setActive } from "./router.js";
import { renderHome } from "./views/home.js";
import { renderSearch } from "./views/search.js";
import { renderTags } from "./views/tags.js";
import { renderNode } from "./views/node.js";
import { renderSettings } from "./views/settings.js";
import { toast, hideToast } from "./util.js";

const view = document.getElementById("view");
const layer = document.getElementById("sheet-layer");
const form = document.getElementById("capture-form");
const captureText = document.getElementById("capture-text");
const captureType = document.getElementById("capture-type");

const routes = {
  home: renderHome,
  search: renderSearch,
  tags: renderTags,
  node: renderNode,
  settings: renderSettings,
};

const titles = {
  home: "Second Brain — Night Index",
  search: "Search — Second Brain",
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
  if (booted) window.scrollTo({ top: 0, behavior: "instant" });
}

let lastFocus = null;

function openSheet() {
  lastFocus = document.activeElement;
  layer.hidden = false;
  document.body.style.overflow = "hidden";
  requestAnimationFrame(() => captureText.focus({ preventScroll: true }));
}

function closeSheet() {
  layer.hidden = true;
  document.body.style.overflow = "";
  if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus({ preventScroll: true });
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
  closeSheet();
  resetSheet();
  if (parseRoute().name !== "home") go("/home");
  else render();
  toast("Captured", { label: "Open", run: () => go(`/node/${node.id}`) });
});

document.getElementById("fab").addEventListener("click", openSheet);

document.addEventListener("click", (event) => {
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
  if (!layer.hidden) return;
  render();
});

window.addEventListener("hashchange", render);

boot();
booted = true;
render();

if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {
      /* offline caching is a bonus, not a requirement */
    });
  });
}
