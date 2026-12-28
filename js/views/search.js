import { all, stats } from "../store.js";
import { tagCounts, TYPES, TYPE_LABEL } from "../parser.js";
import { emptyState, nodeList } from "../rows.js";
import { esc } from "../util.js";

function searchHref({ q = "", type = "all", tag = "" }) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (type !== "all") params.set("type", type);
  if (tag) params.set("tag", tag);
  const qs = params.toString();
  return `#/search${qs ? `?${qs}` : ""}`;
}

function normaliseQuery(value) {
  return value.trim().replace(/^#/, "").toLowerCase();
}

export function renderSearch(view, route) {
  const nodes = all();
  const counts = stats();
  const topTags = tagCounts(nodes).slice(0, 10);

  // `query` is the spelling the brain's My Book branch uses; `q` stays canonical.
  let query = route.query.get("q") || route.query.get("query") || "";
  const type = route.query.get("type") || "all";
  const tag = route.query.get("tag") || "";

  const matches = (node) => {
    if (type !== "all" && node.type !== type) return false;
    if (tag && !node.tags.includes(tag)) return false;
    const needle = normaliseQuery(query);
    if (!needle) return true;
    const haystack = [
      node.title,
      node.content,
      node.type,
      TYPE_LABEL[node.type] ?? "",
      node.tags.map((t) => `#${t}`).join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  };

  const typeChips = [{ key: "all", label: "All", count: counts.nodes }]
    .concat(
      TYPES.map((t) => ({ key: t, label: TYPE_LABEL[t], count: counts.byType[t] ?? 0 })).filter(
        (item) => item.count > 0 || item.key === type,
      ),
    )
    .map((item) => {
      const active = type === item.key;
      return `<a class="chip${active ? " is-active" : ""}" href="${searchHref({ q: query, type: item.key, tag })}"${
        active ? ' aria-current="true"' : ""
      }>${esc(item.label)}<span class="n">${item.count}</span></a>`;
    })
    .join("");

  const tagChips = topTags
    .map((entry) => {
      const active = tag === entry.tag;
      return `<a class="chip${active ? " is-active" : ""}" href="${
        active ? searchHref({ q: query, type }) : searchHref({ q: query, type, tag: entry.tag })
      }"${active ? ' aria-current="true"' : ""}>#${esc(entry.tag)}<span class="n">${entry.count}</span></a>`;
    })
    .join("");

  const activeTagPill = tag
    ? `<p class="result-count" id="active-tag">Filtering by <button type="button" class="tag" data-clear-tag>#${esc(tag)} ×</button></p>`
    : "";

  view.innerHTML = `
    <div class="section-head" style="margin-bottom: var(--s4)">
      <h1 class="page-title">Search the brain</h1>
      <span class="count">${nodes.length} nodes</span>
    </div>

    <form class="search-bar" id="search-form" role="search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
      <label class="sr-only" for="search-input">Search everything</label>
      <input id="search-input" name="q" type="search" autocomplete="off" placeholder="Title, text or #tag" value="${esc(query)}" />
      <button class="clear" type="button" data-clear-query aria-label="Clear search"${
        query ? "" : " hidden"
      }>×</button>
    </form>

    <div class="chips" role="group" aria-label="Filter by type">${typeChips}</div>
    ${topTags.length ? `<div class="chips" role="group" aria-label="Filter by tag">${tagChips}</div>` : ""}
    ${activeTagPill}

    <p class="result-count" id="result-count" aria-live="polite"></p>
    <div id="results"></div>
  `;

  const results = view.querySelector("#results");
  const counter = view.querySelector("#result-count");
  const input = view.querySelector("#search-input");
  const clearBtn = view.querySelector("[data-clear-query]");

  function paint() {
    const found = nodes.filter(matches);
    counter.textContent = `${found.length} ${found.length === 1 ? "match" : "matches"}${
      query ? ` for “${query}”` : ""
    }${tag ? ` in #${tag}` : ""}`;
    results.innerHTML = found.length
      ? nodeList(found)
      : emptyState({
          title: "Nothing matches that",
          body: "Try a wider word, a single #tag, or clear the filters. Capture is always one tap away.",
          actionLabel: "Clear filters",
          href: "#/search",
        });
  }

  input.addEventListener("input", () => {
    query = input.value;
    clearBtn.hidden = !query;
    paint();
  });

  view.querySelector("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input.value.trim();
    location.hash = searchHref({ q: value, type, tag });
  });

  clearBtn?.addEventListener("click", () => {
    input.value = "";
    query = "";
    clearBtn.hidden = true;
    input.focus();
    paint();
  });

  view.querySelector("[data-clear-tag]")?.addEventListener("click", () => {
    location.hash = searchHref({ q: query, type });
  });

  paint();
  const wide = window.matchMedia("(min-width: 900px)").matches;
  if (wide && !route.query.get("q") && !tag && type === "all") input.focus({ preventScroll: true });
}
