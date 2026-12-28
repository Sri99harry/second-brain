// Link Triage: one screen for the notes and resources that belong nowhere yet.
// Each card is readable without opening it — title, type, source site and the
// first lines of the body — and a sticky bar files a whole batch at once. State
// lives out here because every save repaints the app.
import { flush, all, save } from "../store.js";
import { TYPE_LABEL } from "../parser.js";
import { esc, toast } from "../util.js";
import { emptyState } from "../rows.js";
import {
  TRIAGE_SORTS,
  sourceHost,
  triageAssign,
  triageGroups,
  triageMatch,
  triageSort,
  unlinkedQueue,
} from "../link-lib.js";

const state = {
  query: "",
  sort: "domain",
  dest: "",
  picked: new Set(),
  expanded: new Set(),
};

let bound = false;

function reset() {
  state.query = "";
  state.sort = "domain";
  state.dest = "";
  state.picked.clear();
  state.expanded.clear();
}

// A body written for reading, not for the parser: links lose their brackets and
// markdown loses its marks, so the snippet is the prose the note carries.
function plain(content) {
  return String(content ?? "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[`*_>]+/g, "")
    .replace(/\s*\n+\s*/g, " · ")
    .replace(/\s+/g, " ")
    .trim();
}

function queueNodes() {
  return unlinkedQueue(all());
}

function visibleQueue() {
  const filtered = triageMatch(queueNodes(), { query: state.query });
  return triageSort(filtered, state.sort);
}

function destinationNodes() {
  return triageGroups(all()).flatMap((group) => group.items);
}

function currentDest(destinations) {
  const found = destinations.find((node) => node.id === state.dest);
  if (found) return found;
  const first = destinations[0] ?? null;
  state.dest = first ? first.id : "";
  return first;
}

function pickedNodes() {
  const nodes = all();
  return [...state.picked].map((id) => nodes.find((node) => node.id === id)).filter(Boolean);
}

function card(node) {
  const text = plain(node.content);
  const long = text.length > 180;
  const open = state.expanded.has(node.id);
  const host = sourceHost(node);
  const checked = state.picked.has(node.id);
  return `<li class="triage-card${checked ? " is-picked" : ""}" data-triage-card="${esc(node.id)}">
      <label class="triage-pick-wrap">
        <input class="triage-pick" type="checkbox" data-triage-pick="${esc(node.id)}"${
          checked ? " checked" : ""
        } aria-label="Select ${esc(node.title)}" />
      </label>
      <div class="triage-main">
        <div class="triage-top">
          <a class="triage-title" href="#/node/${esc(node.id)}">${esc(node.title)}</a>
          <span class="pill triage-badge" data-type="${esc(node.type)}">${esc(TYPE_LABEL[node.type] ?? node.type)}</span>
        </div>
        <div class="triage-meta">
          ${host ? `<span class="triage-host" title="${esc(host)}">${esc(host)}</span>` : `<span class="triage-host is-empty">no source</span>`}
          ${node.tags?.length ? `<span class="triage-tags">${node.tags.slice(0, 3).map((tag) => `#${esc(tag)}`).join(" ")}</span>` : ""}
        </div>
        ${
          text
            ? `<p class="triage-snippet${open ? " is-open" : ""}" id="triage-body-${esc(node.id)}" data-triage-body="${esc(node.id)}">${esc(text)}</p>
          ${
            long
              ? `<button class="triage-more" type="button" data-triage-more="${esc(node.id)}" aria-expanded="${
                  open ? "true" : "false"
                }" aria-controls="triage-body-${esc(node.id)}">${open ? "Less" : "More"}</button>`
              : ""
          }`
            : `<p class="triage-snippet is-empty">No body yet — open it to write one.</p>`
        }
        <a class="triage-open" href="#/node/${esc(node.id)}">Open <span aria-hidden="true">→</span></a>
      </div>
    </li>`;
}

function listHtml() {
  const visible = visibleQueue();
  if (!visible.length) {
    if (state.query.trim()) {
      return emptyState({
        title: `No unlinked item matches “${state.query.trim()}”`,
        body: "Try fewer words, or clear the search to see the whole queue.",
        actionLabel: "Clear search",
        actionAttr: "data-triage-clearsearch",
      });
    }
    return emptyState({
      title: "Nothing waiting to be linked",
      body: "Every note and resource is filed under a project, area, notebook or topic. New captures land here until they are.",
      actionLabel: "Back to Projects",
      href: "#/projects",
    });
  }
  return `<ul class="triage-list">${visible.map(card).join("")}</ul>`;
}

function barHtml() {
  const destinations = destinationNodes();
  const visible = visibleQueue();
  if (!destinations.length) {
    return `<div class="triage-bar triage-bar-empty" data-triage-bar>
        <p class="triage-hint">There is nowhere to file these yet. Create a project or an area first.</p>
        <a class="btn btn-primary btn-sm" href="#/projects">Go to Projects</a>
      </div>`;
  }
  const dest = currentDest(destinations);
  const groups = triageGroups(all());
  const picked = pickedNodes(visible);
  const options = groups
    .map(
      (group) =>
        `<optgroup label="${esc(group.label)}">${group.items
          .map(
            (node) =>
              `<option value="${esc(node.id)}"${node.id === dest?.id ? " selected" : ""}>${esc(
                node.title,
              )}</option>`,
          )
          .join("")}</optgroup>`,
    )
    .join("");
  const label = picked.length
    ? `Assign ${picked.length} to ${dest?.title ?? "…"}`
    : "Assign 0 selected";
  return `<div class="triage-bar" data-triage-bar>
      <label class="field triage-dest">
        <span>Send to</span>
        <select class="select" data-triage-dest aria-label="Destination">${options}</select>
      </label>
      <div class="triage-actions">
        <button class="btn btn-quiet btn-sm" type="button" data-triage-all>Select all shown</button>
        <button class="btn btn-quiet btn-sm" type="button" data-triage-clear${picked.length ? "" : " disabled"}>Clear</button>
        <button class="btn btn-primary" type="button" data-triage-assign${picked.length ? "" : " disabled"}>${esc(label)}</button>
      </div>
      <p class="triage-status" data-triage-status aria-live="polite">${picked.length} selected of ${visible.length} shown</p>
    </div>`;
}

function syncBar(view) {
  const bar = view.querySelector("[data-triage-bar]");
  if (!bar) return;
  const destinations = destinationNodes();
  if (!destinations.length) return;
  const dest = currentDest(destinations);
  const picked = pickedNodes();
  const assign = bar.querySelector("[data-triage-assign]");
  const clear = bar.querySelector("[data-triage-clear]");
  const status = bar.querySelector("[data-triage-status]");
  if (assign) {
    assign.disabled = picked.length === 0;
    assign.textContent = picked.length
      ? `Assign ${picked.length} to ${dest?.title ?? "…"}`
      : "Assign 0 selected";
  }
  if (clear) clear.disabled = picked.length === 0;
  if (status) status.textContent = `${picked.length} selected of ${visibleQueue().length} shown`;
}

function paintList(view) {
  const list = view.querySelector("[data-triage-list]");
  if (list) list.innerHTML = listHtml();
  syncBar(view);
}

function bind(view) {
  if (bound) return;
  bound = true;
  view.addEventListener("input", (event) => {
    if (!event.target.matches("[data-triage-q]")) return;
    state.query = event.target.value;
    paintList(view);
  });
  view.addEventListener("change", (event) => {
    const target = event.target;
    if (target.matches("[data-triage-sort]")) {
      state.sort = target.value || "domain";
      paintList(view);
      return;
    }
    if (target.matches("[data-triage-dest]")) {
      state.dest = target.value;
      syncBar(view);
      return;
    }
    if (target.matches("[data-triage-pick]")) {
      const id = target.dataset.triagePick;
      if (target.checked) state.picked.add(id);
      else state.picked.delete(id);
      target.closest(".triage-card")?.classList.toggle("is-picked", target.checked);
      syncBar(view);
    }
  });
  view.addEventListener("click", (event) => {
    const target = event.target;
    if (!target.closest("[data-triage-page]")) return;
    const more = target.closest("[data-triage-more]");
    if (more) {
      const id = more.dataset.triageMore;
      const open = !state.expanded.has(id);
      if (open) state.expanded.add(id);
      else state.expanded.delete(id);
      const body = view.querySelector(`[data-triage-body="${id}"]`);
      body?.classList.toggle("is-open", open);
      more.textContent = open ? "Less" : "More";
      more.setAttribute("aria-expanded", open ? "true" : "false");
      return;
    }
    if (target.closest("[data-triage-clearsearch]")) {
      state.query = "";
      const input = view.querySelector("[data-triage-q]");
      if (input) input.value = "";
      paintList(view);
      input?.focus();
      return;
    }
    if (target.closest("[data-triage-all]")) {
      for (const node of visibleQueue()) state.picked.add(node.id);
      paintList(view);
      return;
    }
    if (target.closest("[data-triage-clear]")) {
      state.picked.clear();
      paintList(view);
      return;
    }
    if (target.closest("[data-triage-assign]")) {
      const destinations = destinationNodes();
      const host = currentDest(destinations);
      if (!host) return;
      const picked = pickedNodes();
      if (!picked.length) return;
      const updates = triageAssign(host, picked, all());
      for (const update of updates) save(update, { silent: true });
      const ok = updates.length ? flush() : true;
      for (const node of picked) state.picked.delete(node.id);
      if (!ok) toast("Storage is full — the links did not save. Free some space and retry.");
      else toast(updates.length ? `Linked ${picked.length} into ${host.title}` : `Already linked to ${host.title}`);
    }
  });
}

export function renderTriage(view) {
  const destinations = destinationNodes();
  const queue = queueNodes();
  const queued = new Set(queue.map((node) => node.id));
  for (const id of [...state.picked]) if (!queued.has(id)) state.picked.delete(id);
  for (const id of [...state.expanded]) if (!queued.has(id)) state.expanded.delete(id);
  if (destinations.length && !destinations.some((node) => node.id === state.dest)) {
    state.dest = destinations[0].id;
  }
  const sort = TRIAGE_SORTS.some((entry) => entry.id === state.sort) ? state.sort : "domain";
  state.sort = sort;
  const options = TRIAGE_SORTS.map(
    (entry) =>
      `<option value="${entry.id}"${entry.id === sort ? " selected" : ""}>${esc(entry.label)}</option>`,
  ).join("");
  view.innerHTML = `<div class="triage-page" data-triage-page>
      <header class="page-head triage-head">
        <h1 class="page-title">Link Triage</h1>
        <span class="pill triage-count" data-triage-count aria-live="polite">${queue.length} unlinked</span>
      </header>
      <p class="hint">Notes and resources with no project, area, notebook or topic. Read the card, tick it, send a whole lecture set at once.</p>
      <div class="triage-tools">
        <label class="field triage-search">
          <span class="sr-only">Search the queue</span>
          <input type="search" data-triage-q placeholder="Search title or body…" value="${esc(state.query)}" autocomplete="off" />
        </label>
        <label class="field triage-sort">
          <span>Sort</span>
          <select class="select" data-triage-sort aria-label="Sort the queue">${options}</select>
        </label>
      </div>
      ${barHtml()}
      <div data-triage-list>${listHtml()}</div>
    </div>`;
  bind(view);
}

window.addEventListener("hashchange", () => {
  if (!location.hash.startsWith("#/triage")) reset();
});
