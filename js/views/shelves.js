import { all } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { MEDIA_CATALOG } from "../catalog.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

// Playlists are the only thing left on the old Shelves route: films and series
// live at #/cinema and books at #/books. `#/shelves?kind=playlist` and
// `#/playlists` both land here, so older links (and the shareable query) keep
// working without a redirect loop.

const ENTRY = MEDIA_CATALOG.playlist;

function card(node) {
  const meta = node.meta ?? {};
  const art = meta.thumb || "";
  return `<a class="shelf-card" href="#/node/${esc(node.id)}">
      ${
        art
          ? `<span class="shelf-art"><img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
          : `<span class="shelf-art is-blank" data-type="${esc(node.type)}"><span class="shelf-mark" aria-hidden="true">${TYPE_MARK[node.type]}</span></span>`
      }
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(meta.provider || ENTRY.label)}</span>
        <span class="shelf-meta">${
          node.tags.length ? `<span class="shelf-tag">#${esc(node.tags[0])}</span>` : ""
        }</span>
      </span>
    </a>`;
}

export function renderShelves(view) {
  const playlists = all()
    .filter((node) => node.type === "playlist")
    .sort((a, b) => b.updatedAt - a.updatedAt);

  view.innerHTML = `
    <div class="shelf-head">
      <div class="section-head">
        <h1 class="page-title">Playlists</h1>
        <span class="count">${playlists.length} ${playlists.length === 1 ? "playlist" : "playlists"}</span>
      </div>
      <button class="btn btn-primary" type="button" data-open-media data-open-media-group="link">+ Add a playlist</button>
    </div>
    <p class="lede">YouTube and Spotify links, embedded as players on the node. Films and series are in Cinema, books are in Books.</p>

    ${
      playlists.length
        ? `<div class="shelf-grid" id="shelf-grid">${playlists.map(card).join("")}</div>`
        : `<div id="shelf-grid">${emptyState({
            title: ENTRY.emptyTitle,
            body: ENTRY.emptyBody,
            actionLabel: "+ Add a playlist",
            actionAttr: `data-open-media data-open-media-group="link"`,
          })}</div>`
    }
  `;

  view.querySelectorAll(".shelf-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".shelf-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}
