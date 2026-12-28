import { all } from "../store.js";
import { tagCounts, TYPE_LABEL } from "../parser.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

export function renderTags(view) {
  const entries = tagCounts(all());

  view.innerHTML = `
    <div class="section-head" style="margin-bottom: var(--s4)">
      <h1 class="page-title">Global tags</h1>
      <span class="count">${entries.length} tags</span>
    </div>
    <p class="lede" style="margin-bottom: var(--s5)">
      One tag system across every type. Tap a tag to pull matching thoughts, research, tasks, films, books and playlists together.
    </p>
    ${
      entries.length
        ? `<div class="tags-grid">${entries
            .map(
              (entry) => `<a class="tag-card" href="#/search?tag=${encodeURIComponent(entry.tag)}">
                <span>
                  <span class="tag-name">#${esc(entry.tag)}</span>
                  <span class="tag-types" style="display:block">${entry.types
                    .map((t) => esc(TYPE_LABEL[t] ?? t))
                    .join(" · ")}</span>
                </span>
                <span class="tag-count">${entry.count}</span>
              </a>`,
            )
            .join("")}</div>`
        : emptyState({
            title: "No tags yet",
            body: "Write #mindset or #thriller anywhere in a node — the tag joins the global index the moment you save.",
            actionLabel: "Capture a thought",
            actionAttr: "data-open-capture",
          })
    }
  `;
}
