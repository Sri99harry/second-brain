import { all, stats } from "../store.js";
import { TYPES, TYPE_LABEL } from "../parser.js";
import { AGENT_STATUS_TEXT } from "../agent.js";
import { emptyState, nodeList } from "../rows.js";
import { esc } from "../util.js";

function typeChips(active, counts) {
  const items = [{ key: "all", label: "All", count: counts.nodes }];
  for (const type of TYPES) {
    const count = counts.byType[type] ?? 0;
    if (count === 0 && active !== type) continue;
    items.push({ key: type, label: TYPE_LABEL[type], count });
  }
  return `<div class="chips" role="group" aria-label="Filter by type">${items
    .map((item) => {
      const href = item.key === "all" ? "#/home" : `#/home?type=${item.key}`;
      const isActive = active === item.key;
      return `<a class="chip${isActive ? " is-active" : ""}" href="${href}"${
        isActive ? ' aria-current="true"' : ""
      }>${esc(item.label)}<span class="n">${item.count}</span></a>`;
    })
    .join("")}</div>`;
}

export function renderHome(view) {
  const nodes = all();
  const counts = stats();
  const typeFilter = new URLSearchParams(location.hash.split("?")[1] ?? "").get("type") || "all";
  const backlinkCount = (node) =>
    nodes.filter(
      (other) =>
        other.id !== node.id &&
        other.links.some(
          (link) => link.id === node.id || (link.id === null && link.title.toLowerCase() === node.title.toLowerCase()),
        ),
    ).length;

  const filtered =
    typeFilter === "all" ? nodes.slice(0, 12) : nodes.filter((node) => node.type === typeFilter).slice(0, 24);

  const isEmpty = nodes.length === 0;

  view.innerHTML = `
    <section class="hero">
      <span class="eyebrow">Second Brain / Day Three</span>
      <h1>Capture the mess. Keep the thread.</h1>
      <p class="lede">A mobile-first command center for quick capture, unified search, shared #tags, and backlinks — with the Brain Agent bar ready for your next messy dump.</p>
      <div class="hero-actions">
        <button class="btn btn-primary" type="button" data-open-capture>Capture a thought</button>
        <span class="hero-note">Everything stays on this device · export anytime</span>
      </div>
    </section>

    <form class="agent" id="agent-form" aria-label="Brain Agent">
      <div class="agent-inner">
        <span class="agent-mark" aria-hidden="true">✦</span>
        <label class="sr-only" for="agent-input">Tell your Brain Agent</label>
        <input
          class="agent-input"
          id="agent-input"
          name="dump"
          autocomplete="off"
          placeholder="Tell your Brain Agent…"
        />
      </div>
      <button class="agent-send" type="submit" aria-label="Send to Brain Agent">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h13"/><path d="m12 6 6 6-6 6"/></svg>
      </button>
      <p class="agent-hint" id="agent-hint"><span class="dot" aria-hidden="true"></span>${esc(AGENT_STATUS_TEXT)}</p>
    </form>

    <form class="search-bar" id="quick-search" role="search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
      <label class="sr-only" for="quick-search-input">Search everything</label>
      <input id="quick-search-input" name="q" type="search" placeholder="Search everything — title, text or #tag" autocomplete="off" />
    </form>

    <section class="stats" aria-label="Brain at a glance">
      <div class="stat"><span class="stat-value" data-stat="nodes">${counts.nodes}</span><span class="stat-label">Nodes</span></div>
      <div class="stat"><span class="stat-value" data-stat="links">${counts.links}</span><span class="stat-label">Links</span></div>
      <div class="stat"><span class="stat-value" data-stat="tags">${counts.tags}</span><span class="stat-label">Tags</span></div>
      <div class="stat"><span class="stat-value" data-stat="types">${
        Object.values(counts.byType).filter((n) => n > 0).length
      }</span><span class="stat-label">Types in use</span></div>
    </section>

    <section aria-labelledby="recent-heading">
      <div class="section-head">
        <h2 id="recent-heading">${typeFilter === "all" ? "The thread" : `${TYPE_LABEL[typeFilter] ?? "Nodes"}`}</h2>
        <span class="count">${filtered.length} of ${nodes.length}</span>
      </div>
      ${typeChips(typeFilter, counts)}
      ${
        isEmpty
          ? emptyState({
              title: "Nothing captured yet",
              body: "Your brain is empty on purpose. Start with one messy line — a thought, a film, a task, anything. Tags and links are parsed as you write.",
              actionLabel: "Capture the first node",
              actionAttr: "data-open-capture",
            })
          : filtered.length
            ? nodeList(filtered, backlinkCount)
            : emptyState({
                title: `No ${TYPE_LABEL[typeFilter] ?? "nodes"} yet`,
                body: "Nothing of this type in the brain. Capture one, or switch the filter back to everything.",
                actionLabel: "Show everything",
                href: "#/home",
              })
      }
    </section>
  `;

  const agentForm = view.querySelector("#agent-form");
  agentForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = view.querySelector("#agent-input");
    input.value = "";
    window.dispatchEvent(new CustomEvent("sb:agent-blocked"));
  });

  const searchForm = view.querySelector("#quick-search");
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = view.querySelector("#quick-search-input").value.trim();
    location.hash = value ? `#/search?q=${encodeURIComponent(value)}` : "#/search";
  });
}
