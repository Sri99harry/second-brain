import { esc } from "../util.js";
import { formatIconSvg } from "../cinema-library-adapter.js";

// Ambient, surface and accent colors sampled from the entrance artwork.
const palettes = {
  genres: ["#8c201f", "#533d28", "#eeb56e"],
  languages: ["#2a363e", "#434e54", "#ced1d7"],
  "world-cinema": ["#7c5031", "#242723", "#c59d75"],
  "actors-world": ["#614531", "#1e1c19", "#c29370"],
  "directors-world": ["#252c33", "#3e3036", "#a18c88"],
  "writers-world": ["#3b4842", "#5a5649", "#c7beab"],
  "characters-world": ["#2d1e30", "#543d47", "#ac8881"],
  "best-of-cinema": ["#1c3342", "#526775", "#c7bcb2"],
  "the-art-of-cinema": ["#5a4a3c", "#343733", "#f6d5a9"],
  adaptations: ["#493a46", "#4f4c5e", "#d2b6af"],
  analytics: ["#08281f", "#2b4631", "#9cb58d"],
};

export function themeCinemaLanding(view, kind, { people = false, tools = false, palette = palettes[kind] } = {}) {
  const [ambient, surface, accent] = palette ?? ["#393431", "#51443c", "#dcc7ac"];
  const shell = document.createElement("div");
  shell.className = "cinema-landing lib-formats-page";
  shell.dataset.cinemaTheme = kind;
  shell.toggleAttribute("data-people-landing", people);
  shell.toggleAttribute("data-cinema-tools", tools);
  shell.style.setProperty("--landing-ambient", ambient);
  shell.style.setProperty("--landing-surface", surface);
  shell.style.setProperty("--landing-accent", accent);
  const content = document.createElement("div");
  content.className = "lib-formats-inner cinema-landing-content";
  content.append(...view.childNodes);
  shell.append(content);
  view.append(shell);
}

// Keep the number of rendered cards and image requests bounded per collection.
const COLLECTION_PAGE_SIZE = 48;

function collectionCard({ name, count, href, key, personKey, profileId, missing, artwork, note }, icon, layout) {
  const art = `<span class="lib-format-art" aria-hidden="true">${formatIconSvg(icon)}
    ${artwork ? `<img src="${esc(artwork)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}</span>`;
  const caption = `<span class="lib-format-caption">
    <span class="lib-format-name">${esc(name)}</span>
    ${count ? `<span class="lib-format-count">${esc(count)}</span>` : ""}
    ${note ? `<span class="lib-format-count">${esc(note)}</span>` : ""}
  </span>`;
  const portrait = layout === "grid";
  const face = portrait ? `<span class="lib-format-face">${art}${caption}</span>`
    : `${layout === "list" ? `<span class="cinema-collection-thumb">${art}</span>` : ""}${caption}`;
  const classes = (portrait ? "lib-format-card" : "cinema-collection-row") +
    (href ? " cat-card" : "") + (missing ? " is-missing" : "");
  const action = profileId == null ? `data-action="person" data-key="${esc(personKey)}"`
    : `data-act="open" data-id="${esc(profileId)}"`;
  return `<li class="lib-format-item">${href
    ? `<a class="${classes}" href="${esc(href)}" data-category-card="${esc(key)}">${face}</a>`
    : `<button class="${classes}" type="button" ${action}>${face}</button>`}</li>`;
}

export function mountCinemaCollection(host, {
  label, icon, items = [], describe = item => item, variant = "posters", state = {},
  searchable = false, defaultSort = "Default order", empty = "No matching results.",
}) {
  const library = variant === "library";
  const hasControls = library || searchable;
  let layout = variant === "index" ? "index" : library && state.layout === "list" ? "list" : "grid";
  let query = "", order = state.order || "", page = state.page || 0, results;
  let pointed = null, focused = null, nearby = [];

  host.classList.add("cinema-collection");
  host.dataset.collectionVariant = variant;
  host.innerHTML = `
    <div class="cinema-collection-controls"${hasControls ? "" : " hidden"}>
      ${searchable ? `<label>Search <input class="btn" type="search" aria-label="Search ${esc(label)}" data-collection-search></label>` : ""}
      ${hasControls ? `<label>Sort <select class="btn" aria-label="Sort ${esc(label)}" data-collection-sort>
        <option value="">${esc(defaultSort)}</option>
        ${defaultSort === "Name A–Z" ? "" : '<option value="asc">Name A–Z</option>'}
        <option value="desc">Name Z–A</option>
      </select></label>` : ""}
      ${library ? `<label>View <select class="btn" aria-label="${esc(label)} view" data-collection-layout>
        <option value="grid">Portrait grid</option><option value="list">Compact list</option>
      </select></label>` : ""}
    </div>
    <p class="cinema-collection-status" role="status" aria-atomic="true"></p>
    <div role="region" aria-label="${esc(label)}">
      <ul class="cinema-collection-items" role="list"></ul>
      <p class="cinema-collection-empty" hidden>${esc(empty)}</p>
    </div>
    <nav class="cinema-collection-pagination" aria-label="${esc(label)} pages" hidden>
      <button class="btn" type="button" data-collection-page="-1">Previous page</button>
      <span data-collection-page-label></span>
      <button class="btn" type="button" data-collection-page="1">Next page</button>
    </nav>`;
  const list = host.querySelector("ul");
  const status = host.querySelector("[role=status]");
  const pagination = host.querySelector("nav");
  const [previous, next] = pagination.querySelectorAll("button");
  const layoutSelect = host.querySelector("[data-collection-layout]");
  const orderSelect = host.querySelector("[data-collection-sort]");
  if (layoutSelect) layoutSelect.value = layout;
  if (orderSelect) orderSelect.value = order;

  function highlight() {
    const active = pointed || focused;
    for (const item of nearby) item.classList.remove("is-nearby");
    nearby = [];
    list.toggleAttribute("data-pointer-active", !!pointed);
    if (!active || layout !== "grid") return;
    const columns = getComputedStyle(list).gridTemplateColumns.split(" ").length;
    const index = Number(active.dataset.collectionIndex);
    const row = Math.floor(index / columns), col = index % columns;
    for (let r = Math.max(0, row - 1); r <= row + 1; r++) {
      for (let c = Math.max(0, col - 1); c <= Math.min(col + 1, columns - 1); c++) {
        const item = list.children[r * columns + c];
        if (!item || item === active) continue;
        item.classList.add("is-nearby");
        nearby.push(item);
      }
    }
  }

  function render() {
    const pages = Math.max(1, Math.ceil(results.length / COLLECTION_PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    Object.assign(state, { layout, order, page });
    const start = page * COLLECTION_PAGE_SIZE;
    const end = Math.min(start + COLLECTION_PAGE_SIZE, results.length);
    pointed = focused = null;
    highlight();
    list.dataset.collectionLayout = layout;
    list.classList.toggle("cat-grid", results.length > 0 && !!describe(results[start]).href);
    list.innerHTML = results.slice(start, end).map(item => collectionCard(describe(item), icon, layout)).join("");
    Array.from(list.children).forEach((item, index) => { item.dataset.collectionIndex = index; });
    list.hidden = !results.length;
    host.querySelector(".cinema-collection-empty").hidden = !!results.length;
    status.textContent = pages > 1 ? `${start + 1}–${end} of ${results.length} results`
      : `${results.length} ${results.length === 1 ? "result" : "results"}`;
    status.classList.toggle("cinema-collection-count-hidden", !hasControls && pages === 1);
    pagination.hidden = pages < 2;
    previous.disabled = page === 0;
    next.disabled = page === pages - 1;
    host.querySelector("[data-collection-page-label]").textContent = `Page ${page + 1} of ${pages}`;
  }

  function refresh() {
    results = query ? items.filter(item => item.name.toLocaleLowerCase().includes(query)) : items;
    if (order) {
      const direction = order === "asc" ? 1 : -1;
      results = [...results].sort((a, b) => direction * a.name.localeCompare(b.name));
    }
    render();
  }

  const cardItem = target => target?.closest?.(".lib-format-item");
  list.addEventListener("pointerover", event => {
    if (event.pointerType === "touch" || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const item = cardItem(event.target);
    if (pointed !== item) { pointed = item; highlight(); }
  });
  list.addEventListener("pointerout", event => {
    if (!pointed || cardItem(event.relatedTarget) === pointed) return;
    pointed = null;
    highlight();
  });
  list.addEventListener("focusin", event => {
    focused = event.target.matches(":focus-visible") ? cardItem(event.target) : null;
    highlight();
  });
  list.addEventListener("focusout", () => { focused = null; highlight(); });
  list.addEventListener("error", event => {
    if (event.target.matches("img")) event.target.remove();
  }, true);
  host.addEventListener("click", event => {
    const control = event.target.closest("[data-collection-page]");
    if (!control || control.disabled) return;
    page += Number(control.dataset.collectionPage);
    render();
    const first = list.querySelector("a, button");
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "center" });
  });
  host.addEventListener("input", event => {
    if (!event.target.matches("[data-collection-search]")) return;
    query = event.target.value.trim().toLocaleLowerCase();
    page = 0;
    refresh();
  });
  host.addEventListener("change", event => {
    if (event.target === layoutSelect) {
      layout = layoutSelect.value;
      render();
    } else if (event.target === orderSelect) {
      order = orderSelect.value;
      page = 0;
      refresh();
    }
  });
  refresh();
  return {
    setItems(next) {
      items = next;
      page = 0;
      refresh();
    },
  };
}

const boundGalleries = new WeakSet();

export function bindCinemaGallery(gallery) {
  if (boundGalleries.has(gallery)) return;
  boundGalleries.add(gallery);
  const viewport = gallery.querySelector(".lib-formats-viewport");
  const navigation = gallery.querySelector(".lib-formats-navigation");
  const [previous, next] = navigation.querySelectorAll("button");
  const cards = [...viewport.querySelectorAll(".lib-format-card")];
  const behavior = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";

  function updateNavigation() {
    const end = viewport.scrollWidth - viewport.clientWidth;
    navigation.hidden = end < 2;
    previous.setAttribute("aria-disabled", String(viewport.scrollLeft < 2));
    next.setAttribute("aria-disabled", String(viewport.scrollLeft >= end - 2));
  }
  viewport.addEventListener("scroll", updateNavigation, { passive: true });
  const observer = new ResizeObserver(() => {
    if (viewport.isConnected) updateNavigation();
    else observer.disconnect();
  });
  observer.observe(viewport);
  updateNavigation();

  navigation.addEventListener("click", event => {
    const button = event.target.closest("[data-format-scroll]");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    const direction = Number(button.dataset.formatScroll);
    const left = viewport.getBoundingClientRect().left;
    const padding = parseFloat(getComputedStyle(viewport).scrollPaddingLeft);
    const offsets = cards.map(card => card.getBoundingClientRect().left - left - padding);
    const step = direction > 0 ? offsets.find(value => value > 2) : offsets.findLast(value => value < -2);
    viewport.scrollBy({ left: step ?? direction * viewport.clientWidth, behavior: behavior() });
  });
  viewport.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = cards.indexOf(event.target);
    if (index < 0) return;
    let target;
    switch (event.key) {
      case "ArrowLeft": target = cards[index - 1]; break;
      case "ArrowRight": target = cards[index + 1]; break;
      case "Home": target = cards[0]; break;
      case "End": target = cards.at(-1); break;
      default: return;
    }
    event.preventDefault();
    if (!target) return;
    target.focus({ preventScroll: true });
    if (event.key === "Home" || event.key === "End") {
      viewport.scrollTo({ left: event.key === "Home" ? 0 : viewport.scrollWidth, behavior: behavior() });
      return;
    }
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: behavior() });
  });
}
