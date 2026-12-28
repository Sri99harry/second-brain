import { all, boot, canReloadForUpdate, findByTitle, get, saveDetailed, subscribe } from "./store.js";
import { parseRoute, go, setActive } from "./router.js";
import { TYPES, TYPE_LABEL } from "./parser.js";
import { setRelation } from "./para.js";
import {
  BOOK_STATUS,
  BOOK_STATUS_DEFAULT,
  CINEMA_STATUS,
  CINEMA_STATUS_DEFAULT,
  isMediaType,
  PROJECT_STATUS,
  TASK_PRIORITY,
} from "./catalog.js";
import { startGate } from "./auth-gate.js";
import { closeMediaSheet, isMediaSheetOpen, openMediaSheet } from "./media-sheet.js";
import { openCinemaAddTitle } from "./cinema/add-title.js";
import { renderHome } from "./views/home.js";
import { brainIsLive, leaveBrain, renderBrain } from "./views/brain.js";import { renderSearch } from "./views/search.js";
import { renderProjects } from "./views/projects.js";
import { renderTags } from "./views/tags.js";
import { renderNode } from "./views/node.js";
import { renderTriage } from "./views/triage.js";
import { renderShelves } from "./views/shelves.js";
import { renderPlaylists } from "./views/playlists.js";
import { cinemaIsLive, leaveCinema, renderCinema, resetCinemaEntrance } from "./views/cinema.js";
import { booksIsLive, leaveBooks, renderBooks } from "./views/books.js";
import { renderSettings } from "./views/settings.js";
import { isFillRunning } from "./tmdb-bulk.js";
import { toast, hideToast, esc, titleKey } from "./util.js";
import { installMediaDetail } from "./views/media-detail.js";

const view = document.getElementById("view");
const layer = document.getElementById("sheet-layer");
const form = document.getElementById("capture-form");
const captureText = document.getElementById("capture-text");
const captureType = document.getElementById("capture-type");

for (const select of document.querySelectorAll("select[data-types]")) {
  select.innerHTML = TYPES.map((type) => `<option value="${type}">${TYPE_LABEL[type]}</option>`).join("");
}

const captureDetails = document.getElementById("capture-details");
const kindChips = [...document.querySelectorAll(".kind-chip")];

// Only what the chosen type needs, so the sheet stays one line plus one control.
function captureFields(type) {
  if (type === "project") {
    return `<div class="field">
        <label class="label" for="cap-status">Status</label>
        <select class="select" id="cap-status">${PROJECT_STATUS.map(
          (status) => `<option value="${status}"${status === "Inbox" ? " selected" : ""}>${status}</option>`,
        ).join("")}</select>
      </div>`;
  }
  if (type === "task") {
    return `<div class="capture-row">
        <div class="field">
          <label class="label" for="cap-priority">Priority</label>
          <select class="select" id="cap-priority"><option value="">None</option>${TASK_PRIORITY.map(
            (level) => `<option value="${level}">${level}</option>`,
          ).join("")}</select>
        </div>
        <div class="field">
          <label class="label" for="cap-due">Due date</label>
          <input class="input" id="cap-due" type="date" />
        </div>
      </div>`;
  }
  if (type === "resource") {
    return `<div class="field">
        <label class="label" for="cap-url">URL</label>
        <input class="input" id="cap-url" type="url" inputmode="url" maxlength="500" placeholder="https://" />
      </div>`;
  }
  if (type === "book") {
    return `<div class="capture-row">
        <div class="field">
          <label class="label" for="cap-status">Status</label>
          <select class="select" id="cap-status">${BOOK_STATUS.map(
            (status) =>
              `<option value="${status}"${status === BOOK_STATUS_DEFAULT ? " selected" : ""}>${status}</option>`,
          ).join("")}</select>
        </div>
        <div class="field">
          <label class="label" for="cap-author">Author</label>
          <input class="input" id="cap-author" type="text" maxlength="140" list="cap-authors" placeholder="Who wrote it" />
          <datalist id="cap-authors">${savedValues("author")
            .map((label) => `<option value="${esc(label)}"></option>`)
            .join("")}</datalist>
        </div>
      </div>`;
  }
  if (type === "movie" || type === "series") {
    return `<div class="capture-row">
        <div class="field">
          <label class="label" for="cap-status">Status</label>
          <select class="select" id="cap-status">${CINEMA_STATUS.map(
            (status) =>
              `<option value="${status}"${status === CINEMA_STATUS_DEFAULT ? " selected" : ""}>${status}</option>`,
          ).join("")}</select>
        </div>
        <div class="field">
          <label class="label" for="cap-rating">Rating</label>
          <input class="input" id="cap-rating" type="text" maxlength="40" list="cap-ratings" placeholder="e.g. Masterpiece" />
          <datalist id="cap-ratings">${savedValues("ratingLabel")
            .map((label) => `<option value="${esc(label)}"></option>`)
            .join("")}</datalist>
        </div>
      </div>`;
  }
  return "";
}

// Values already saved under one meta key, so the sheet suggests the vocabulary
// in use instead of inventing one: Notion's Rating and Author are custom labels.
function savedValues(key) {
  const seen = new Set();
  for (const node of all()) {
    const label = String(node.meta?.[key] ?? "").trim();
    if (label) seen.add(label);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function paintCaptureType(type = captureType.value) {
  captureType.value = type;
  for (const chip of kindChips) chip.setAttribute("aria-pressed", String(chip.dataset.kind === type));
  const markup = captureFields(type);
  captureDetails.innerHTML = markup;
  captureDetails.hidden = !markup;
}

function readCaptureMeta(type) {
  const value = (id) => String(captureDetails.querySelector(`#${id}`)?.value ?? "").trim();
  if (type === "project") return { status: value("cap-status") || "Inbox" };
  if (type === "task") return { priority: value("cap-priority"), dueDate: value("cap-due"), done: false };
  if (type === "resource") return { url: value("cap-url") };
  if (type === "book") {
    const status = value("cap-status") || BOOK_STATUS_DEFAULT;
    const author = value("cap-author");
    return { status, done: status === "Done", ...(author ? { author } : {}) };
  }
  if (type === "movie" || type === "series") {
    return { status: value("cap-status") || CINEMA_STATUS_DEFAULT, ratingLabel: value("cap-rating") };
  }
  return {};
}

const routes = {
  // The landing is the interactive brain; the old dashboard keeps every link it
  // had, now on its own route.
  home: renderBrain,
  dashboard: renderHome,
  search: renderSearch,
  projects: renderProjects,
  cinema: renderCinema,
  books: renderBooks,
  playlists: renderPlaylists,
  // Old Shelves links (including ?kind=playlist) land on Playlists instead of a
  // redirect, so no hash ever bounces back and forth.
  shelves: renderShelves,
  tags: renderTags,
  node: renderNode,
  triage: renderTriage,
  settings: renderSettings,
};

const titles = {
  home: "Second Brain",
  dashboard: "Index — Second Brain",
  search: "Search — Second Brain",
  projects: "Projects — Second Brain",
  cinema: "Cinema — Second Brain",
  books: "Books — Second Brain",
  playlists: "Playlists — Second Brain",
  shelves: "Playlists — Second Brain",
  tags: "Tags — Second Brain",
  node: "Node — Second Brain",
  triage: "Link Triage — Second Brain",
  settings: "Settings — Second Brain",
};

let booted = false;

const sectionLabels = {
  dashboard: "Index",
  search: "Search",
  projects: "Projects",
  cinema: "Cinema",
  books: "Books",
  playlists: "Playlists",
  shelves: "Playlists",
  tags: "Tags",
  node: "Note",
  triage: "Link Triage",
  settings: "Settings",
};

const crumbEl = document.getElementById("crumb");

// The breadcrumb is the only place the shell says where you are now that the
// rail is gone, so it is painted on every hash change and cleared on the brain.
function paintCrumb(route) {
  if (!crumbEl) return;
  if (route.name === "home") {
    crumbEl.innerHTML = "";
    return;
  }
  let leaf = sectionLabels[route.name] ?? "Library";
  if (route.name === "node" && route.param) {
    const node = all().find((item) => item.id === route.param);
    if (node?.title) leaf = node.title;
  }
  crumbEl.innerHTML = `<a href="#/projects">Library</a><span class="crumb-sep" aria-hidden="true">/</span><span aria-current="page">${esc(leaf)}</span>`;
}

function render() {
  if (!booted) return;
  const route = parseRoute();
  if (!routes[route.name]) {
    location.replace("#/home");
    return;
  }
  setActive(route.name === "shelves" ? "playlists" : route.name);
  paintCrumb(route);
  // The brain owns the whole viewport: shell chrome steps aside and its canvas
  // stops as soon as any other route takes over.
  document.body.classList.toggle("on-brain", route.name === "home");
  if (route.name !== "home" && brainIsLive()) leaveBrain();
  // The Cinema room keeps shell chrome and hides the floating add button.
  document.body.classList.toggle("on-cinema", route.name === "cinema");
  document.body.classList.toggle("on-books", route.name === "books");
  // v67: the four ordinary rooms wear the same void-and-glass palette as the
  // three portals; Music adds its own constellation stage on top of it.
  document.body.classList.toggle(
    "on-void",
    route.name === "playlists" ||
      route.name === "projects" ||
      route.name === "search" ||
      route.name === "triage",
  );
  document.body.classList.toggle("on-playlists", route.name === "playlists");
  if (route.name !== "cinema") {
    if (cinemaIsLive()) leaveCinema();
    // Reset the entrance preference when leaving the room.
    resetCinemaEntrance();
  }
  // Release the book portal's renderer when leaving its room.
  if (route.name !== "books" && booksIsLive()) leaveBooks();
  // Cinema and Books are the two shelves that need the full width; every other
  // view keeps the reading column.
  view.classList.toggle(
    "view-wide",
    route.name === "cinema" || route.name === "books" || route.name === "playlists",
  );
  try {
    routes[route.name](view, route);
  } catch (error) {
    console.error(error);
    view.innerHTML = `<div class="error-banner" role="alert"><span aria-hidden="true">!</span><span>This view could not be drawn. Your data is untouched — reload to try again.</span></div>`;
  }
  document.title = titles[route.name] ?? titles.home;
  // v74: every room but the brain fades in once when the route lands (190ms,
  // opacity only, reduced motion in CSS). The brain owns its own entrance.
  view.classList.remove("view-enter");
  if (route.name !== "home") {
    void view.offsetWidth; // restart the keyframes when the shell reuses this node
    view.classList.add("view-enter");
  }
  if (booted) {
    window.scrollTo({ top: 0, behavior: "instant" });
    view.scrollTo({ top: 0, behavior: "instant" });
  }
}

let lastFocus = null;
let sheetOpen = false;
let ignoreSheetClickUntil = 0;
// Set by the "+ New note" button on a project: the note it saves is filed under
// that project with the same [[Title]] token the importer writes.
let captureRelation = "";
const captureRelationHint = document.getElementById("capture-relation");

window.addEventListener("sb:capture", (event) => {
  captureRelation = String(event.detail?.relation ?? "").trim();
  openSheet(event.detail?.type ?? "note");
  if (captureRelationHint) {
    captureRelationHint.hidden = !captureRelation;
    captureRelationHint.textContent = captureRelation ? `Filed under “${captureRelation}”` : "";
  }
});

function openSheet(type = "") {
  if (sheetOpen) {
    if (type) paintCaptureType(type);
    captureText.focus({ preventScroll: true });
    return;
  }
  sheetOpen = true;
  if (type) paintCaptureType(type);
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
  paintCaptureType("thought");
  captureRelation = "";
  if (captureRelationHint) {
    captureRelationHint.hidden = true;
    captureRelationHint.textContent = "";
  }
}

for (const chip of kindChips) {
  chip.addEventListener("click", () => {
    paintCaptureType(chip.dataset.kind);
    captureText.focus({ preventScroll: true });
  });
}
captureType.addEventListener("change", () => paintCaptureType(captureType.value));
paintCaptureType("thought");

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const raw = captureText.value.replace(/\r\n/g, "\n").trim();
  if (!raw) {
    captureText.focus();
    return;
  }
  const [first, ...rest] = raw.split("\n");
  const title = first.trim();
  const body = rest.join("\n").trim();
  const content = captureRelation ? setRelation(body, captureRelation) : body;
  const result = saveDetailed({
    title, type: captureType.value, content, tags: [], meta: readCaptureMeta(captureType.value),
  }, { draftId: form.dataset.retryDraft });
  if (!result.ok) {
    if (result.draftId) form.dataset.retryDraft = result.draftId;
    toast("Couldn't save. Check browser storage and retry.");
    captureText.focus();
    return;
  }
  delete form.dataset.retryDraft;
  const node = result.node;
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
    if (media.dataset.openMediaGroup === "screen") openCinemaAddTitle(media);
    else openMediaSheet(media.dataset.openMediaGroup);
    return;
  }

  const open = event.target.closest("[data-open-capture]");
  if (open) {
    event.preventDefault();
    openSheet(open.dataset.captureType || "");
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
    const source = get(create.dataset.linkSource);
    const link = source?.links.find(entry => titleKey(entry.title) === titleKey(title));
    if (!link || link.id != null || findByTitle(title)) {
      toast("This link is unresolved. No destination was selected.");
      return;
    }
    const result = saveDetailed(
      { title, type: "thought", content: "", tags: [] },
      { draftId: create.dataset.retryDraft },
    );
    if (!result.ok) {
      if (result.draftId) create.dataset.retryDraft = result.draftId;
      toast("Couldn't create the node. Check browser storage and retry.");
      return;
    }
    delete create.dataset.retryDraft;
    const links = source.links.map(entry => entry === link ? { ...entry, id: result.node.id } : entry);
    const linked = saveDetailed({ id: source.id, links });
    toast(linked.ok ? "Created node and saved the link" : "Created node. The link could not be saved.");
    go(`/node/${result.node.id}`);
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
    // Cinema runs its own search on this page, so the shortcut belongs to it.
    if (parseRoute().name === "cinema") return;
    event.preventDefault();
    go("/search");
    requestAnimationFrame(() => document.getElementById("search-input")?.focus());
  }
});

subscribe(() => {
  if (!booted) return;
  if (!layer.hidden || isMediaSheetOpen()) return;
  // The TMDB bulk fill commits after every title; redrawing the page that often
  // would reset the scroll position and the progress card. It repaints once, when
  // the run ends.
  if (isFillRunning()) return;
  // The brain repaints its own counts; a full render would reset the bloom.
  if (parseRoute().name === "home") return;
  render();
});

// The bulk fill asks for one repaint when it stops, finishes or pauses.
window.addEventListener("sb:redraw", () => {
  if (!booted) return;
  if (!layer.hidden) return;
  render();
});

window.addEventListener("hashchange", () => {
  if (isMediaSheetOpen()) closeMediaSheet();
  if (sheetOpen) closeSheet();
  render();
});

booted = false;
window.addEventListener("sb:account-locked", () => {
  booted = false;
  document.getElementById("view")?.replaceChildren();
});

window.addEventListener("sb:before-update", event => {
  if (booted && (!canReloadForUpdate() || isFillRunning())) event.preventDefault();
});

startGate({
  onSignedIn: () => {
    // A clean browser must start empty and wait for the owner's existing records.
    boot({ seedSamples: false });
    installMediaDetail();
    if (layer.hidden === false && !sheetOpen) {
      layer.hidden = true;
      document.body.style.overflow = "";
    }
    booted = true;
    render();
  },
});

