import { all, backlinksOf, get, outgoingLinks, remove, save } from "../store.js";
import { renderBody, TYPES, TYPE_LABEL, TYPE_MARK } from "../parser.js";
import { emptyState } from "../rows.js";
import { esc, fmtDateTime, fmtRelative } from "../util.js";
import { go } from "../router.js";

function titleMap() {
  const map = new Map();
  for (const node of all()) map.set(node.title.trim().toLowerCase(), node);
  return map;
}

function notFound(view, id) {
  view.innerHTML = `
    <div class="crumbs"><a href="#/home">Index</a> / Missing</div>
    <div style="margin-top: var(--s5)">
      ${emptyState({
        title: "That node is gone",
        body: "It may have been deleted, or this device has a different brain loaded. Your other nodes are safe.",
        actionLabel: "Back to the index",
        href: "#/home",
      })}
    </div>
    <p class="hint" style="margin-top: var(--s4)">Requested id: <code>${esc(id ?? "none")}</code></p>
  `;
}

export function renderNode(view, route) {
  const node = get(route.param);
  if (!node) {
    notFound(view, route.param);
    return;
  }
  if (route.query.get("edit") === "1") renderEditor(view, node);
  else renderReader(view, node);
}

function renderReader(view, node) {
  const inbound = backlinksOf(node);
  const outbound = outgoingLinks(node);
  const done = Boolean(node.meta?.done);
  const bodyHtml = renderBody(node.content, titleMap());

  view.innerHTML = `
    <article>
      <header class="node-head">
        <div class="crumbs">
          <a href="#/home">Index</a>
          <span aria-hidden="true">/</span>
          <a href="#/search?type=${esc(node.type)}">${esc(TYPE_LABEL[node.type])}</a>
        </div>
        <h1 class="node-h1">${esc(node.title)}</h1>
        <div class="node-sub">
          <span class="badge"><span aria-hidden="true">${TYPE_MARK[node.type]}</span>${esc(TYPE_LABEL[node.type])}</span>
          <span>created ${esc(fmtDateTime(node.createdAt))}</span>
          <span>updated ${esc(fmtRelative(node.updatedAt))}</span>
          <span>${inbound.length} linked from</span>
        </div>
        ${node.tags.length ? `<div class="tag-row">${node.tags
          .map((tag) => `<button class="tag" type="button" data-tag="${esc(tag)}">#${esc(tag)}</button>`)
          .join("")}</div>` : ""}
        <div class="node-actions">
          <a class="btn btn-quiet btn-sm" href="#/node/${esc(node.id)}?edit=1">Edit</a>
          ${
            node.type === "task"
              ? `<button class="done-toggle" type="button" data-toggle-done aria-pressed="${done}">
                  <span aria-hidden="true">${done ? "✓" : "○"}</span>${done ? "Done" : "Mark done"}
                </button>`
              : ""
          }
          <button class="btn btn-quiet btn-sm" type="button" data-delete-node>Delete</button>
        </div>
      </header>

      ${
        bodyHtml
          ? `<div class="prose">${bodyHtml}</div>`
          : `<p class="lede" style="color: var(--muted-2)">No body yet. Edit to add markdown, #tags and [[links]].</p>`
      }

      <section class="panel" aria-labelledby="linked-from-heading">
        <div class="panel-head">
          <h2 id="linked-from-heading">Linked from</h2>
          <span class="count" style="color: var(--muted-2); font-family: var(--font-mono); font-size: 12px">${inbound.length}</span>
        </div>
        ${
          inbound.length
            ? `<div class="backlink-list">${inbound
                .map(
                  (other) => `<a class="backlink" href="#/node/${esc(other.id)}">
                    <span><span class="type-mark" style="display:inline-grid;vertical-align:middle;margin-right:8px" aria-hidden="true">${TYPE_MARK[other.type]}</span>${esc(other.title)}</span>
                    <span class="arrow" aria-hidden="true">→</span>
                  </a>`,
                )
                .join("")}</div>`
            : `<p class="hint">No other node links here yet. Write <code>[[${esc(node.title)}]]</code> inside another node and it will appear here automatically.</p>`
        }
      </section>

      ${
        outbound.length
          ? `<section class="panel" aria-labelledby="links-out-heading">
              <div class="panel-head">
                <h2 id="links-out-heading">Links out</h2>
                <span class="count" style="color: var(--muted-2); font-family: var(--font-mono); font-size: 12px">${outbound.length}</span>
              </div>
              <div class="backlink-list">${outbound
                .map((link) =>
                  link.node
                    ? `<a class="backlink" href="#/node/${esc(link.node.id)}"><span>${esc(link.title)}</span><span class="arrow" aria-hidden="true">→</span></a>`
                    : `<button class="backlink" type="button" data-create-link="${esc(link.title)}"><span>${esc(link.title)} <span class="meta-text">· not created</span></span><span class="arrow" aria-hidden="true">+</span></button>`,
                )
                .join("")}</div>
            </section>`
          : ""
      }
    </article>
  `;

  view.querySelector("[data-toggle-done]")?.addEventListener("click", () => {
    save({ id: node.id, meta: { ...node.meta, done: !done } });
  });

  view.querySelector("[data-delete-node]")?.addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? Links to it from other nodes will show as unlinked mentions.`)) return;
    remove(node.id);
    go("/home");
  });
}

function renderEditor(view, node) {
  const suggestions = all().filter((other) => other.id !== node.id);

  view.innerHTML = `
    <form class="editor" id="node-editor" novalidate>
      <div class="crumbs"><a href="#/node/${esc(node.id)}">← ${esc(node.title)}</a></div>
      <h1 class="page-title">Edit node</h1>
      <div class="field">
        <label class="label" for="ed-title">Title</label>
        <input class="input" id="ed-title" value="${esc(node.title)}" maxlength="140" required />
        <span class="hint" id="title-error" hidden style="color: var(--danger)">Give it a title so it can be linked.</span>
      </div>
      <div class="editor-row">
        <div class="field">
          <label class="label" for="ed-type">Type</label>
          <select class="select" id="ed-type">
            ${TYPES.map(
              (type) =>
                `<option value="${type}"${type === node.type ? " selected" : ""}>${TYPE_LABEL[type]}</option>`,
            ).join("")}
          </select>
        </div>
        <div class="field">
          <label class="label" for="ed-tags">Tags</label>
          <input class="input" id="ed-tags" value="${esc(node.tags.join(" "))}" placeholder="mindset writing" />
          <span class="hint">Space separated, no #. Tags written in the body are added too.</span>
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-content">Content</label>
        <div class="composer">
          <textarea class="textarea" id="ed-content" rows="12" spellcheck="true">${esc(node.content)}</textarea>
          <div class="autocomplete" id="link-autocomplete" role="listbox" aria-label="Link suggestions" hidden></div>
        </div>
        <span class="hint">Markdown-lite: <code>**bold**</code>, <code>- list</code>, <code>#tag</code>, and <code>[[another node]]</code> to link.</span>
      </div>
      <div class="editor-actions">
        <button class="btn btn-primary" type="submit">Save changes</button>
        <a class="btn btn-quiet" href="#/node/${esc(node.id)}">Cancel</a>
        <span class="spacer"></span>
        <button class="btn btn-danger" type="button" data-delete-node>Delete</button>
      </div>
    </form>
  `;

  const titleInput = view.querySelector("#ed-title");
  const titleError = view.querySelector("#title-error");
  const typeSelect = view.querySelector("#ed-type");
  const tagsInput = view.querySelector("#ed-tags");
  const textarea = view.querySelector("#ed-content");
  const listbox = view.querySelector("#link-autocomplete");

  let items = [];
  let activeIndex = 0;
  let range = null;

  function closeAutocomplete() {
    listbox.hidden = true;
    listbox.innerHTML = "";
    items = [];
    range = null;
  }

  function paintAutocomplete() {
    if (!items.length) {
      closeAutocomplete();
      return;
    }
    listbox.innerHTML = items
      .map(
        (item, index) =>
          `<button type="button" role="option" aria-selected="${index === activeIndex}" data-ac-index="${index}">
            <span>${esc(item.title)}</span>
            <span class="ac-key">${item.create ? "new" : "link"}</span>
          </button>`,
      )
      .join("");
    listbox.hidden = false;
  }

  function updateAutocomplete() {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const match = /\[\[([^[\]\n]{0,60})$/.exec(before);
    if (!match) {
      closeAutocomplete();
      return;
    }
    const fragment = match[1].trim().toLowerCase();
    range = {
      start: textarea.selectionStart - match[0].length,
      end: textarea.selectionStart,
    };
    const found = suggestions
      .filter((other) => !fragment || other.title.toLowerCase().includes(fragment))
      .slice(0, 6)
      .map((other) => ({ title: other.title, create: false }));
    const fragmentTitle = match[1].trim();
    if (fragmentTitle && !suggestions.some((other) => other.title.toLowerCase() === fragmentTitle.toLowerCase())) {
      found.push({ title: fragmentTitle, create: true });
    }
    items = found;
    activeIndex = 0;
    paintAutocomplete();
  }

  function applySuggestion(index) {
    const item = items[index];
    if (!item || !range) return;
    const text = `[[${item.title}]]`;
    const value = textarea.value;
    const caret = range.start + text.length;
    textarea.value = value.slice(0, range.start) + text + value.slice(range.end);
    textarea.setSelectionRange(caret, caret);
    textarea.focus();
    closeAutocomplete();
  }

  textarea.addEventListener("input", updateAutocomplete);
  textarea.addEventListener("click", updateAutocomplete);
  textarea.addEventListener("blur", () => setTimeout(closeAutocomplete, 120));

  textarea.addEventListener("keydown", (event) => {
    if (listbox.hidden || !items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      paintAutocomplete();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      paintAutocomplete();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      applySuggestion(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeAutocomplete();
    }
  });

  listbox.addEventListener("mousedown", (event) => {
    const button = event.target.closest("[data-ac-index]");
    if (!button) return;
    event.preventDefault();
    applySuggestion(Number(button.dataset.acIndex));
  });

  view.querySelector("#node-editor").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) {
      titleInput.setAttribute("aria-invalid", "true");
      titleError.hidden = false;
      titleInput.focus();
      return;
    }
    titleInput.removeAttribute("aria-invalid");
    const tags = tagsInput.value
      .split(/[\s,]+/)
      .map((tag) => tag.replace(/^#/, "").trim().toLowerCase())
      .filter(Boolean);
    const saved = save({
      id: node.id,
      title,
      type: typeSelect.value,
      content: textarea.value,
      tags,
      meta: node.meta,
    });
    go(`/node/${saved.id}`);
  });

  view.querySelector("[data-delete-node]").addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? This cannot be undone.`)) return;
    remove(node.id);
    go("/home");
  });
}
